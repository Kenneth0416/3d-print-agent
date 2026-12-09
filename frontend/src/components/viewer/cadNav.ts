// AutoCAD-style camera navigation for a Z-up millimetre world.
//
// The view is a target point, an azimuth (theta, around +Z), an elevation (phi, from the XY plane) and a
// distance. Both a perspective and an orthographic camera are kept in sync with it, so switching projection
// keeps what is on screen: the orthographic frustum shows exactly what the perspective one shows at the
// target plane. Orbit is constrained (Z stays up, as AutoCAD's 3DORBIT) and can pivot around any point;
// zoom scales the view about a point so that point stays under the cursor.
import * as THREE from 'three';

export const PHI_MAX = Math.PI / 2 - 1e-4;
/** Azimuth of the front view: the camera sits on -Y and looks towards +Y. Also used for top / bottom views. */
export const FRONT_THETA = -Math.PI / 2;

export interface ViewState {
  target: THREE.Vector3;
  theta: number;
  phi: number;
  dist: number;
}

export interface Basis {
  /** Unit vector from the target towards the camera. */
  dir: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
}

const Z = new THREE.Vector3(0, 0, 1);

export function dirFromAngles(theta: number, phi: number, out = new THREE.Vector3()): THREE.Vector3 {
  const c = Math.cos(phi);
  return out.set(c * Math.cos(theta), c * Math.sin(theta), Math.sin(phi));
}

export function basis(theta: number, phi: number): Basis {
  const dir = dirFromAngles(theta, phi);
  const right = new THREE.Vector3(-Math.sin(theta), Math.cos(theta), 0);
  const up = new THREE.Vector3().crossVectors(right, dir.clone().negate());
  return { dir, right, up };
}

/** Azimuth / elevation of a viewing direction; straight up / down views get the front azimuth (+Y up on screen). */
export function anglesFromDir(d: THREE.Vector3): { theta: number; phi: number } {
  const v = d.clone().normalize();
  const phi = THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(v.z, -1, 1)), -PHI_MAX, PHI_MAX);
  const flat = Math.hypot(v.x, v.y);
  const theta = flat < 1e-6 ? FRONT_THETA : Math.atan2(v.y, v.x);
  return { theta, phi };
}

/** Shortest signed angle from a to b. */
export function angleDelta(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Distance that frames `box` from the direction (theta, phi): the box's projected corners fit inside the view
 * with `margin`. Orthographic framing ignores depth; perspective accounts for corners closer to the camera.
 */
export function fitDistance(box: THREE.Box3, theta: number, phi: number, fovDeg: number, aspect: number, ortho: boolean, margin = 1.25): number {
  const { dir, right, up } = basis(theta, phi);
  const c = box.getCenter(new THREE.Vector3());
  const tanV = Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2);
  const tanH = tanV * Math.max(aspect, 0.05);
  let d = 0;
  const p = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    p.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(c);
    const need = Math.max((Math.abs(p.dot(right)) * margin) / tanH, (Math.abs(p.dot(up)) * margin) / tanV);
    d = Math.max(d, need + (ortho ? 0 : p.dot(dir)));
  }
  return Math.max(d, 5);
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

interface Anim {
  t0: number;
  dur: number;
  from: ViewState;
  to: ViewState;
}

export class CadNav {
  readonly target = new THREE.Vector3();
  theta = -Math.PI / 3;
  phi = Math.PI / 6;
  dist = 300;
  ortho = false;
  readonly fov: number;
  minDist = 0.5;
  maxDist = 6000;
  /** Rough size of everything in the scene (bed + model), used for clipping planes. */
  sceneRadius = 300;
  width = 1;
  height = 1;

  readonly persp: THREE.PerspectiveCamera;
  readonly orthoCam: THREE.OrthographicCamera;
  /** Box that "zoom extents" frames; null frames the bed area. */
  extents: THREE.Box3 | null = null;
  reducedMotion = false;
  /** Where the target may be; null = anywhere. */
  bounds: THREE.Box3 | null = null;
  /** Set by direct manipulation; cleared by automatic framing. While false, resizes re-frame the view. */
  userMoved = false;
  private anim: Anim | null = null;
  private listeners = new Set<() => void>();

  constructor(fov = 35) {
    this.fov = fov;
    this.persp = new THREE.PerspectiveCamera(fov, 1, 0.5, 20000);
    this.orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -10000, 10000);
    for (const c of [this.persp, this.orthoCam]) c.up.copy(Z);
    // R3F leaves "manual" cameras alone on resize; CadNav sizes the frustum itself.
    (this.orthoCam as THREE.OrthographicCamera & { manual?: boolean }).manual = true;
  }

  get camera(): THREE.PerspectiveCamera | THREE.OrthographicCamera {
    return this.ortho ? this.orthoCam : this.persp;
  }

  get state(): ViewState {
    return { target: this.target.clone(), theta: this.theta, phi: this.phi, dist: this.dist };
  }

  get aspect(): number {
    return this.width / Math.max(this.height, 1);
  }

  basis(): Basis {
    return basis(this.theta, this.phi);
  }

  position(out = new THREE.Vector3()): THREE.Vector3 {
    return dirFromAngles(this.theta, this.phi, out).multiplyScalar(this.dist).add(this.target);
  }

  /** World units per screen pixel at the target plane (identical for both projections). */
  unitsPerPixel(): number {
    return (2 * this.dist * Math.tan(THREE.MathUtils.degToRad(this.fov) / 2)) / Math.max(this.height, 1);
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  setSize(w: number, h: number): void {
    this.width = Math.max(1, w);
    this.height = Math.max(1, h);
    this.apply();
  }

  /** Scene bounds: what "zoom extents" frames, and the size used for clipping and the zoom-out limit. */
  /**
   * Scene bounds. `extents` is what "zoom extents" frames (the model); `scene` is model + print bed. Like the
   * slicers, the target may not wander further than 1.5× the scene box (you can't pan the model out of reach)
   * and zooming out stops at about twice the distance that shows the whole scene.
   */
  setScene(extents: THREE.Box3, scene: THREE.Box3, reducedMotion: boolean): void {
    this.extents = extents.clone();
    const sphere = scene.getBoundingSphere(new THREE.Sphere());
    this.sceneRadius = sphere.radius;
    const c = scene.getCenter(new THREE.Vector3());
    const half = scene.getSize(new THREE.Vector3()).multiplyScalar(0.75).addScalar(10);
    this.bounds = new THREE.Box3(c.clone().sub(half), c.clone().add(half));
    this.maxDist = (2 * sphere.radius) / Math.sin(THREE.MathUtils.degToRad(this.fov) / 2);
    this.reducedMotion = reducedMotion;
    this.dist = Math.min(this.dist, this.maxDist);
    this.target.clamp(this.bounds.min, this.bounds.max);
    this.apply();
  }

  setOrtho(on: boolean): void {
    if (this.ortho === on) return;
    this.ortho = on;
    this.apply();
  }

  set(s: Partial<ViewState>): void {
    if (s.target) this.target.copy(s.target);
    if (s.theta !== undefined) this.theta = s.theta;
    if (s.phi !== undefined) this.phi = THREE.MathUtils.clamp(s.phi, -PHI_MAX, PHI_MAX);
    if (s.dist !== undefined) this.dist = THREE.MathUtils.clamp(s.dist, this.minDist, this.maxDist);
    this.apply();
  }

  private clampTarget(): void {
    if (this.bounds) this.target.clamp(this.bounds.min, this.bounds.max);
  }

  /** Writes the view into both cameras and notifies listeners. */
  apply(): void {
    const pos = this.position();
    const aspect = this.aspect;

    const p = this.persp;
    p.position.copy(pos);
    p.lookAt(this.target);
    p.aspect = aspect;
    p.near = Math.max(0.02, this.dist * 0.004);
    p.far = this.dist + this.sceneRadius * 8 + 100;
    p.updateProjectionMatrix();

    const o = this.orthoCam;
    // The orthographic camera sits well outside the scene on the same view line: its frustum (not its
    // distance) sets the magnification, and every visible surface stays in front of the picking rays,
    // which start at the camera plane.
    const depth = this.sceneRadius * 8 + this.target.length() + 100;
    o.position.copy(this.target).addScaledVector(dirFromAngles(this.theta, this.phi), depth);
    o.lookAt(this.target);
    const halfH = this.dist * Math.tan(THREE.MathUtils.degToRad(this.fov) / 2);
    o.zoom = 1;
    o.top = halfH;
    o.bottom = -halfH;
    o.left = -halfH * aspect;
    o.right = halfH * aspect;
    o.near = 0.1;
    o.far = depth * 2;
    o.updateProjectionMatrix();

    for (const c of [p, o]) c.updateMatrixWorld();
    for (const fn of this.listeners) fn();
  }

  // -- direct manipulation ----------------------------------------------------------------------

  /**
   * Constrained orbit: azimuth around world Z and elevation around the camera's horizontal axis, both through
   * `pivot` (default: the target). The pivot keeps its place on screen.
   */
  orbit(dTheta: number, dPhi: number, pivot?: THREE.Vector3): void {
    this.userMoved = true;
    const newPhi = THREE.MathUtils.clamp(this.phi + dPhi, -PHI_MAX, PHI_MAX);
    dPhi = newPhi - this.phi;
    if (pivot) {
      const { right } = this.basis();
      const q = new THREE.Quaternion()
        .setFromAxisAngle(Z, dTheta)
        .multiply(new THREE.Quaternion().setFromAxisAngle(right, -dPhi));
      this.target.sub(pivot).applyQuaternion(q).add(pivot);
      this.clampTarget();
    }
    this.theta += dTheta;
    this.phi = newPhi;
    this.apply();
  }

  /** Moves the view so that what was under the cursor follows it by (dx, dy) screen pixels. */
  pan(dxPx: number, dyPx: number): void {
    this.userMoved = true;
    const { right, up } = this.basis();
    const k = this.unitsPerPixel();
    this.target.addScaledVector(right, -dxPx * k).addScaledVector(up, dyPx * k);
    this.clampTarget();
    this.apply();
  }

  /** Scales the view about `about` (factor < 1 zooms in). `about` stays where it is on screen. */
  zoomAt(factor: number, about?: THREE.Vector3): void {
    this.userMoved = true;
    const d = THREE.MathUtils.clamp(this.dist * factor, this.minDist, this.maxDist);
    const s = d / this.dist;
    if (about) this.target.sub(about).multiplyScalar(s).add(about);
    this.clampTarget();
    this.dist = d;
    this.apply();
  }

  /** Ray through a point given in normalised device coordinates, from the active camera. */
  ray(ndcX: number, ndcY: number, rc = new THREE.Raycaster()): THREE.Raycaster {
    rc.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    return rc;
  }

  /** Where the ray through (ndcX, ndcY) crosses the plane through the target facing the camera. */
  pointOnTargetPlane(ndcX: number, ndcY: number): THREE.Vector3 {
    const r = this.ray(ndcX, ndcY).ray;
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(dirFromAngles(this.theta, this.phi), this.target);
    return r.intersectPlane(plane, new THREE.Vector3()) ?? this.target.clone();
  }

  // -- animated view changes -------------------------------------------------------------------

  get animating(): boolean {
    return !!this.anim;
  }

  stop(): void {
    this.anim = null;
  }

  /** Automatic or requested framing; the view follows resizes again until the user moves it. */
  animateTo(to: Partial<ViewState>, dur = 480): void {
    this.userMoved = false;
    const goal: ViewState = {
      target: to.target?.clone() ?? this.target.clone(),
      theta: to.theta ?? this.theta,
      phi: THREE.MathUtils.clamp(to.phi ?? this.phi, -PHI_MAX, PHI_MAX),
      dist: THREE.MathUtils.clamp(to.dist ?? this.dist, this.minDist, this.maxDist),
    };
    if (dur <= 0) {
      this.anim = null;
      this.set(goal);
      return;
    }
    // Unwind the goal azimuth so the camera takes the short way round.
    goal.theta = this.theta + angleDelta(this.theta, goal.theta);
    this.anim = { t0: performance.now(), dur, from: this.state, to: goal };
    this.apply(); // listeners schedule the frames that drive step()
  }

  /** Advances an animation; returns true while more frames are needed. */
  step(now = performance.now()): boolean {
    const a = this.anim;
    if (!a) return false;
    const t = Math.min(1, (now - a.t0) / a.dur);
    const k = easeInOut(t);
    this.target.lerpVectors(a.from.target, a.to.target, k);
    this.theta = THREE.MathUtils.lerp(a.from.theta, a.to.theta, k);
    this.phi = THREE.MathUtils.lerp(a.from.phi, a.to.phi, k);
    // Zoom geometrically so large distance changes feel even.
    this.dist = a.from.dist * Math.pow(a.to.dist / a.from.dist, k);
    if (t >= 1) this.anim = null;
    this.apply();
    return !!this.anim;
  }

  /** AutoCAD ZOOM E: frame the extents from the current direction. */
  zoomExtents(): void {
    if (this.extents) this.animateTo(this.framing(this.extents), this.reducedMotion ? 0 : 420);
  }

  /** Standard view from a direction (ViewCube face / edge / corner, or a preset), framed to the extents. */
  viewFrom(dir: THREE.Vector3): void {
    const { theta, phi } = anglesFromDir(dir);
    const goal = this.extents ? this.framing(this.extents, theta, phi) : { theta, phi };
    this.animateTo(goal, this.reducedMotion ? 0 : 520);
  }

  /** View that frames `box` from (theta, phi). */
  framing(box: THREE.Box3, theta = this.theta, phi = this.phi, margin?: number): ViewState {
    return {
      target: box.getCenter(new THREE.Vector3()),
      theta,
      phi,
      dist: fitDistance(box, theta, phi, this.fov, this.aspect, this.ortho, margin),
    };
  }
}
