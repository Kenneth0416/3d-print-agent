import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CadNav, FRONT_THETA, PHI_MAX, anglesFromDir, basis, fitDistance } from '../components/viewer/cadNav';

function nav(ortho = false) {
  const n = new CadNav(35);
  n.setSize(800, 600);
  n.setOrtho(ortho);
  n.set({ target: new THREE.Vector3(10, 20, 5), theta: -1, phi: 0.4, dist: 200 });
  return n;
}

/** Screen position (pixels) of a world point in the active camera. */
function screen(n: CadNav, p: THREE.Vector3) {
  const v = p.clone().project(n.camera);
  return { x: ((v.x + 1) / 2) * n.width, y: ((1 - v.y) / 2) * n.height };
}

function expectSameScreen(a: { x: number; y: number }, b: { x: number; y: number }) {
  expect(a.x).toBeCloseTo(b.x, 3);
  expect(a.y).toBeCloseTo(b.y, 3);
}

describe('CadNav basis', () => {
  it('front view looks along +Y with X right and Z up', () => {
    const b = basis(FRONT_THETA, 0);
    expect(b.dir.y).toBeCloseTo(-1);
    expect(b.right.x).toBeCloseTo(1);
    expect(b.up.z).toBeCloseTo(1);
  });

  it('top and bottom views keep +Y / -Y up on screen', () => {
    const top = anglesFromDir(new THREE.Vector3(0, 0, 1));
    expect(top.theta).toBeCloseTo(FRONT_THETA);
    expect(top.phi).toBeCloseTo(PHI_MAX);
    expect(basis(top.theta, top.phi).up.y).toBeGreaterThan(0.99);
    const bottom = anglesFromDir(new THREE.Vector3(0, 0, -1));
    expect(basis(bottom.theta, bottom.phi).up.y).toBeLessThan(-0.99);
  });
});

describe.each([false, true])('CadNav (ortho=%s)', (ortho) => {
  it('pan moves the target-plane point under the cursor with the cursor', () => {
    const n = nav(ortho);
    const p = n.target.clone().addScaledVector(n.basis().right, 15);
    const before = screen(n, p);
    n.pan(37, -21);
    const after = screen(n, p);
    expect(after.x - before.x).toBeCloseTo(37, 3);
    expect(after.y - before.y).toBeCloseTo(-21, 3);
  });

  it('zoomAt keeps the zoom point fixed on screen and scales the distance', () => {
    const n = nav(ortho);
    const about = new THREE.Vector3(30, 5, 12);
    const before = screen(n, about);
    n.zoomAt(0.5, about);
    expect(n.dist).toBeCloseTo(100);
    expectSameScreen(screen(n, about), before);
  });

  it('orbit around a pivot keeps the pivot fixed on screen', () => {
    const n = nav(ortho);
    const pivot = new THREE.Vector3(-20, 40, 18);
    const before = screen(n, pivot);
    n.orbit(0.7, -0.3, pivot);
    expectSameScreen(screen(n, pivot), before);
    expect(n.dist).toBeCloseTo(200);
  });

  it('orbit never flips over the poles', () => {
    const n = nav(ortho);
    n.orbit(0, 10);
    expect(n.phi).toBeCloseTo(PHI_MAX);
    n.orbit(0, -20);
    expect(n.phi).toBeCloseTo(-PHI_MAX);
  });

  it('fitDistance puts every box corner inside the view', () => {
    const n = nav(ortho);
    const box = new THREE.Box3(new THREE.Vector3(-40, -10, 0), new THREE.Vector3(80, 30, 55));
    n.set(n.framing(box));
    for (let i = 0; i < 8; i++) {
      const c = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
      const v = c.project(n.camera);
      expect(Math.abs(v.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(v.y)).toBeLessThanOrEqual(1);
    }
  });
});

describe('projection switch', () => {
  it('ortho shows the same target-plane extent as perspective', () => {
    const n = nav(false);
    const p = n.target.clone().addScaledVector(n.basis().right, 25).addScaledVector(n.basis().up, -12);
    const persp = screen(n, p);
    n.setOrtho(true);
    expectSameScreen(screen(n, p), persp);
  });

  it('fitDistance is tighter for flat parts than a bounding sphere', () => {
    const box = new THREE.Box3(new THREE.Vector3(-60, -60, 0), new THREE.Vector3(60, 60, 4));
    const top = anglesFromDir(new THREE.Vector3(0, 0, 1));
    const d = fitDistance(box, top.theta, top.phi, 35, 1, false);
    const sphere = (box.getBoundingSphere(new THREE.Sphere()).radius * 1.15) / Math.sin(THREE.MathUtils.degToRad(35) / 2);
    expect(d).toBeLessThan(sphere);
  });
});

describe('orthographic picking', () => {
  it('rays start in front of every surface, even when the framing distance is inside the part', () => {
    const n = new CadNav(35);
    n.setSize(800, 600);
    n.setOrtho(true);
    const box = new THREE.Box3(new THREE.Vector3(-10, -10, 0), new THREE.Vector3(10, 10, 100));
    const top = anglesFromDir(new THREE.Vector3(0, 0, 1));
    n.set(n.framing(box, top.theta, top.phi));
    expect(n.target.z + n.dist).toBeLessThan(100); // framing distance alone would sit inside the box
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 100));
    mesh.position.set(0, 0, 50);
    mesh.updateMatrixWorld();
    const hit = n.ray(0, 0).intersectObject(mesh)[0];
    expect(hit?.point.z).toBeCloseTo(100);
  });
});

describe('scene limits', () => {
  it('panning cannot push the target out of 1.5× the scene box, and zoom-out stops near the scene', () => {
    const n = new CadNav(35);
    n.setSize(800, 600);
    const model = new THREE.Box3(new THREE.Vector3(-40, -20, 0), new THREE.Vector3(40, 20, 45));
    const scene = new THREE.Box3(new THREE.Vector3(-128, -128, 0), new THREE.Vector3(128, 128, 256)).union(model);
    n.setScene(model, scene, false);
    n.set(n.framing(model));
    for (let i = 0; i < 200; i++) n.pan(500, 0);
    expect(Math.abs(n.target.x)).toBeLessThanOrEqual(128 * 1.5 + 10 + 1e-6);
    n.zoomAt(1e6);
    const sceneR = scene.getBoundingSphere(new THREE.Sphere()).radius;
    expect(n.dist).toBeLessThan(sceneR * 8);
    expect(n.dist).toBeGreaterThan(sceneR * 2);
  });

});

describe('animation', () => {
  it('takes the short way round and lands exactly', () => {
    const n = nav(false);
    n.set({ theta: 3 });
    n.animateTo({ theta: -3, phi: 0.1, dist: 50 }, 100);
    const t0 = performance.now();
    n.step(t0 + 50);
    expect(n.theta).toBeGreaterThan(3); // passes through π, not 0
    n.step(t0 + 1000);
    expect(n.animating).toBe(false);
    expect(Math.cos(n.theta)).toBeCloseTo(Math.cos(-3));
    expect(n.dist).toBeCloseTo(50);
  });
});
