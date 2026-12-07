// forma 3D viewer: Z-up millimetre world, CAD-style shading + edges, print bed, issue overlays and part picking.
import { useEffect, useMemo, useRef, useState, type JSX, type RefObject } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { ContactShadows, Edges, GizmoHelper, GizmoViewport, OrbitControls } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { Issue, Revision, Severity, Vec3, ViewSelection } from '../../api/types';
import type { ViewPreset } from '../../store/workbench';
import { parseMockGlbUrl } from '../../three/bracketGeometry';
import { useMedia } from '../../hooks/useMedia';
import {
  EDGE_COLOR,
  MODEL_COLOR,
  VIEW_DIRS,
  buildMockModel,
  disposeModel,
  fitDistance,
  getMockModel,
  loadModel,
  meshMatchesPart,
  mergeDims,
  partLabel,
  type Model,
} from './loadModel';
import './viewer.css';

export interface ViewerProps {
  revision: Revision | null;
  overrideDims?: Record<string, number>;
  issues: Issue[];
  showIssues: boolean;
  focusIssue: Issue | null;
  view: ViewPreset;
  selection: ViewSelection | null;
  onSelect(sel: ViewSelection | null): void;
  buildVolume?: Vec3;
  className?: string;
}

const SEVERITY_COLOR: Record<Severity, string> = { error: '#D92D20', warning: '#F79009', info: '#0A6DD9' };
const SEVERITY_RANK: Record<Severity, number> = { error: 3, warning: 2, info: 1 };
const ACCENT = '#0A6DD9';
const DEFAULT_BED: Vec3 = [220, 220, 250];
const FOV = 35;
const CLICK_SLOP_PX = 5;
const HOLE_SLOP_MM = 1.5;

const round1 = (v: number) => Math.round(v * 10) / 10;
const fmtMm = (v: number) => String(round1(v));

function mix(a: string, b: string, k: number): string {
  return '#' + new THREE.Color(a).lerp(new THREE.Color(b), k).getHexString();
}

// ---------------------------------------------------------------------------------------------

export function Viewer(props: ViewerProps): JSX.Element {
  const { revision, overrideDims, issues, showIssues, focusIssue, view, selection, onSelect, buildVolume, className } = props;
  const url = revision && revision.rev !== 0 ? revision.glb_url || '' : '';
  const isMock = !!url && parseMockGlbUrl(url) !== null;
  const reducedMotion = useMedia('(prefers-reduced-motion: reduce)');

  // Mock geometry: built synchronously (cached by url); slider overrides build a throwaway preview.
  const baseMock = useMemo(() => (isMock ? getMockModel(url) : null), [isMock, url]);
  const overrideKey = overrideDims && Object.keys(overrideDims).length ? JSON.stringify(overrideDims) : '';
  const preview = useMemo(() => {
    if (!isMock || !overrideKey) return null;
    const dims = parseMockGlbUrl(url)!;
    const merged = mergeDims(dims, JSON.parse(overrideKey) as Record<string, number>);
    return merged === dims ? null : buildMockModel(merged);
  }, [isMock, url, overrideKey]);
  useEffect(() => () => {
    if (preview) disposeModel(preview);
  }, [preview]);

  // Real GLBs: fetched with auth and cached; keep showing the previous model while the next loads.
  const [glb, setGlb] = useState<{ url: string; model: Model | null; error: boolean }>({ url: '', model: null, error: false });
  useEffect(() => {
    if (!url || isMock) return;
    let alive = true;
    loadModel(url).then(
      (model) => alive && setGlb({ url, model, error: false }),
      () => alive && setGlb((s) => ({ url, model: s.model, error: true })),
    );
    return () => {
      alive = false;
    };
  }, [url, isMock]);

  const loading = !!url && !isMock && glb.url !== url;
  const error = !!url && !isMock && glb.url === url && glb.error;
  const fitModel: Model | null = !url ? null : isMock ? baseMock : glb.model;
  const model: Model | null = preview ?? fitModel;

  const labelLayer = useRef<HTMLDivElement>(null);
  const issuesOn = showIssues && !!url;
  const pins = useMemo(() => (issuesOn ? issuePins(issues, focusIssue) : []), [issuesOn, issues, focusIssue]);
  const pinsKey = pins.map((p) => `${p.issue.id}:${p.focus}:${p.pos.join(',')}`).join('|');

  const [hoverRaw, setHover] = useState(false);
  const hover = hoverRaw && !!model;

  const bb = revision && url ? revision.stats?.bbox_mm : undefined;
  const aria = bb ? `模型 ${fmtMm(bb[0])}×${fmtMm(bb[1])}×${fmtMm(bb[2])} mm` : url ? '模型' : '空模型';

  return (
    <div className={`vw-root${hover ? ' vw-hover' : ''}${className ? ' ' + className : ''}`} role="img" aria-label={aria}>
      <Canvas
        className="vw-canvas"
        frameloop="demand"
        dpr={[1, 2]}
        gl={{ antialias: true, alpha: true }}
        camera={{ fov: FOV, near: 0.5, far: 20000, up: [0, 0, 1], position: [200, -250, 190] }}
        onPointerMissed={(e) => {
          if (e.type === 'click') onSelect(null);
        }}
      >
        <Scene
          model={model}
          fitModel={fitModel}
          issues={issues}
          showIssues={issuesOn}
          focusIssue={focusIssue}
          view={view}
          selection={selection}
          onSelect={onSelect}
          buildVolume={buildVolume ?? DEFAULT_BED}
          reducedMotion={reducedMotion}
          setHover={setHover}
        />
        <LabelProjector layer={labelLayer} pinsKey={pinsKey} />
      </Canvas>
      <div className="vw-labels" ref={labelLayer} aria-hidden="true">
        {pins.map((p) => (
          <div
            key={p.issue.id}
            className={`vw-pin vw-pin-${p.issue.severity}${p.focus ? ' is-focus' : ''}`}
            data-x={p.pos[0]}
            data-y={p.pos[1]}
            data-z={p.pos[2]}
            style={{ visibility: 'hidden' }}
          >
            <span className="vw-pin-ring" />
            {p.label && <span className="vw-pin-label">{p.issue.title}</span>}
          </div>
        ))}
      </div>
      {!url && (
        <div className="vw-empty">
          <span>还没有模型 · 在对话里描述你要做的零件</span>
        </div>
      )}
      {loading && (
        <div className="vw-loading" role="status" aria-label="模型加载中">
          <span className="vw-spinner" />
        </div>
      )}
      {error && (
        <div className="vw-error" role="alert">
          模型加载失败
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

interface SceneProps {
  model: Model | null;
  fitModel: Model | null;
  issues: Issue[];
  showIssues: boolean;
  focusIssue: Issue | null;
  view: ViewPreset;
  selection: ViewSelection | null;
  onSelect(sel: ViewSelection | null): void;
  buildVolume: Vec3;
  reducedMotion: boolean;
  setHover(v: boolean): void;
}

function Scene({ model, fitModel, issues, showIssues, focusIssue, view, selection, onSelect, buildVolume, reducedMotion, setHover }: SceneProps) {
  const fitBox = fitModel && !fitModel.bbox.isEmpty() ? fitModel.bbox : null;
  const scaleBox = model && !model.bbox.isEmpty() ? model.bbox : fitBox;
  const radius = useMemo(() => (scaleBox ? scaleBox.getBoundingSphere(new THREE.Sphere()).radius : 60), [scaleBox]);
  const bedCenter = useMemo<[number, number]>(() => {
    if (!fitBox) return [0, 0];
    const c = fitBox.getCenter(new THREE.Vector3());
    return [c.x, c.y];
  }, [fitBox]);

  const focusBox = useMemo(() => (focusIssue && showIssues ? issueBox(focusIssue, model, radius) : null), [focusIssue, showIssues, model, radius]);

  return (
    <>
      <ambientLight intensity={0.55} />
      <hemisphereLight args={['#ffffff', '#b9c2cf', 0.75]} position={[0, 0, 1]} />
      <directionalLight position={[160, -220, 320]} intensity={1.5} />
      <directionalLight position={[-200, 160, 120]} intensity={0.45} />

      <Bed size={buildVolume} center={bedCenter} />
      {scaleBox && <Shadow box={scaleBox} />}

      {model && (
        <ModelMeshes
          model={model}
          issues={issues}
          showIssues={showIssues}
          focusIssue={focusIssue}
          selection={selection}
          onSelect={onSelect}
          setHover={setHover}
        />
      )}
      {showIssues && <IssueOverlays issues={issues} focusIssue={focusIssue} radius={radius} />}
      {selection && <SelectionMarker selection={selection} model={model} radius={radius} />}

      <OrbitControls makeDefault enableDamping dampingFactor={0.12} rotateSpeed={0.8} zoomSpeed={0.9} />
      <CameraRig fitBox={fitBox} bedSize={buildVolume} view={view} focusBox={focusBox} reducedMotion={reducedMotion} />

      <GizmoHelper alignment="bottom-right" margin={[48, 48]}>
        <GizmoViewport axisColors={['#e5484d', '#2f9e5b', '#0a6dd9']} labelColor="#ffffff" axisHeadScale={0.85} />
      </GizmoHelper>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Model

function ModelMeshes({
  model,
  issues,
  showIssues,
  focusIssue,
  selection,
  onSelect,
  setHover,
}: Pick<SceneProps, 'issues' | 'showIssues' | 'focusIssue' | 'selection' | 'onSelect' | 'setHover'> & { model: Model }) {
  // Issues that only name a part are shown by tinting that part.
  const partIssues = useMemo(() => (showIssues ? issues.filter((i) => i.part && !i.bbox_mm && !i.location_mm) : []), [issues, showIssues]);

  const colors = useMemo(
    () =>
      model.meshes.map((mesh) => {
        if (selection && meshMatchesPart(mesh, selection.part)) return { color: mix(MODEL_COLOR, ACCENT, 0.5), emissive: '#000000' };
        if (showIssues && focusIssue && meshMatchesPart(mesh, focusIssue.part)) {
          const c = SEVERITY_COLOR[focusIssue.severity];
          return { color: mix(MODEL_COLOR, c, 0.45), emissive: mix('#000000', c, 0.1) };
        }
        let worst: Severity | null = null;
        for (const i of partIssues) if (meshMatchesPart(mesh, i.part) && (!worst || SEVERITY_RANK[i.severity] > SEVERITY_RANK[worst])) worst = i.severity;
        if (worst) return { color: mix(MODEL_COLOR, SEVERITY_COLOR[worst], 0.38), emissive: '#000000' };
        return { color: MODEL_COLOR, emissive: '#000000' };
      }),
    [model, selection, showIssues, focusIssue, partIssues],
  );

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.delta > CLICK_SLOP_PX) return;
    const mesh = e.object;
    const p = e.point;
    const point_mm = { x: round1(p.x), y: round1(p.y), z: round1(p.z) };
    let best: { label: string; part: string; d: number } | null = null;
    for (const f of model.features) {
      if (!meshMatchesPart(mesh, f.part)) continue;
      const d = Math.hypot(p.x - f.center[0], p.y - f.center[1]);
      const inZ = p.z >= -HOLE_SLOP_MM && p.z <= f.center[2] * 2 + HOLE_SLOP_MM;
      if (inZ && d < f.radius + HOLE_SLOP_MM && (!best || d < best.d)) best = { label: f.label, part: f.part, d };
    }
    if (best) onSelect({ part: best.part, label: best.label, point_mm });
    else onSelect({ part: mesh.name, label: partLabel(mesh.name), point_mm });
  };

  return (
    <group>
      {model.meshes.map((mesh, i) => (
        <group key={mesh.uuid}>
          <mesh
            geometry={mesh.geometry}
            name={mesh.name}
            userData={mesh.userData}
            onClick={onClick}
            onPointerOver={(e) => {
              e.stopPropagation();
              setHover(true);
            }}
            onPointerOut={() => setHover(false)}
          >
            <meshStandardMaterial
              color={colors[i].color}
              emissive={colors[i].emissive}
              roughness={0.6}
              metalness={0.05}
              polygonOffset
              polygonOffsetFactor={1}
              polygonOffsetUnits={1}
            />
          </mesh>
          {mesh.userData.edges && (
            <lineSegments geometry={mesh.userData.edges as THREE.BufferGeometry} raycast={noRaycast}>
              <lineBasicMaterial color={EDGE_COLOR} transparent opacity={0.55} />
            </lineSegments>
          )}
        </group>
      ))}
    </group>
  );
}

const noRaycast = () => null;

// ---------------------------------------------------------------------------------------------
// Bed

function Bed({ size, center }: { size: Vec3; center: [number, number] }) {
  const w = size[0] > 0 ? size[0] : DEFAULT_BED[0];
  const d = size[1] > 0 ? size[1] : DEFAULT_BED[1];
  const geos = useMemo(() => {
    const minor: number[] = [];
    const major: number[] = [];
    const hw = w / 2;
    const hd = d / 2;
    for (let x = 10; x < hw; x += 10) {
      for (const s of [-1, 1]) (x % 50 === 0 ? major : minor).push(s * x, -hd, 0, s * x, hd, 0);
    }
    major.push(0, -hd, 0, 0, hd, 0, -hw, 0, 0, hw, 0, 0);
    for (let y = 10; y < hd; y += 10) {
      for (const s of [-1, 1]) (y % 50 === 0 ? major : minor).push(-hw, s * y, 0, hw, s * y, 0);
    }
    const outline = [-hw, -hd, 0, hw, -hd, 0, hw, -hd, 0, hw, hd, 0, hw, hd, 0, -hw, hd, 0, -hw, hd, 0, -hw, -hd, 0];
    const mk = (a: number[]) => new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(a, 3));
    return { minor: mk(minor), major: mk(major), outline: mk(outline) };
  }, [w, d]);
  useEffect(
    () => () => {
      geos.minor.dispose();
      geos.major.dispose();
      geos.outline.dispose();
    },
    [geos],
  );

  return (
    <group position={[center[0], center[1], 0]}>
      <mesh position={[0, 0, -0.05]} renderOrder={-1}>
        <planeGeometry args={[w, d]} />
        <meshBasicMaterial color="#ffffff" transparent opacity={0.6} depthWrite={false} />
      </mesh>
      <lineSegments geometry={geos.minor}>
        <lineBasicMaterial color="#e3e6ea" transparent opacity={0.9} depthWrite={false} />
      </lineSegments>
      <lineSegments geometry={geos.major}>
        <lineBasicMaterial color="#cfd5dc" depthWrite={false} />
      </lineSegments>
      <lineSegments geometry={geos.outline}>
        <lineBasicMaterial color="#9aa5b3" depthWrite={false} />
      </lineSegments>
    </group>
  );
}

function Shadow({ box }: { box: THREE.Box3 }) {
  const c = box.getCenter(new THREE.Vector3());
  const s = box.getSize(new THREE.Vector3());
  const span = Math.max(s.x, s.y, 10) * 1.6;
  // drei's ContactShadows is Y-up; rotate its frame so its local +Y is our +Z.
  return (
    <group rotation={[Math.PI / 2, 0, 0]}>
      <ContactShadows position={[c.x, 0.02, -c.y]} scale={span} far={Math.max(s.z, 10) * 1.2} opacity={0.32} blur={2.4} resolution={512} color="#3b4656" />
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// Issues & selection

function issueBox(issue: Issue, model: Model | null, radius: number): THREE.Box3 | null {
  if (issue.bbox_mm) return new THREE.Box3(new THREE.Vector3(...issue.bbox_mm.min), new THREE.Vector3(...issue.bbox_mm.max));
  if (issue.location_mm) {
    const r = Math.max(4, radius * 0.12);
    const { x, y, z } = issue.location_mm;
    return new THREE.Box3(new THREE.Vector3(x - r, y - r, z - r), new THREE.Vector3(x + r, y + r, z + r));
  }
  if (issue.part && model) {
    const b = new THREE.Box3();
    for (const m of model.meshes) if (meshMatchesPart(m, issue.part)) b.union(m.geometry.boundingBox!);
    return b.isEmpty() ? null : b;
  }
  return null;
}

function IssueOverlays({ issues, focusIssue, radius }: { issues: Issue[]; focusIssue: Issue | null; radius: number }) {
  const list = focusIssue && !issues.some((i) => i.id === focusIssue.id) ? [...issues, focusIssue] : issues;
  const markerR = THREE.MathUtils.clamp(radius * 0.022, 0.8, 4);
  return (
    <group>
      {list.map((issue) => {
        const focus = focusIssue?.id === issue.id;
        const color = SEVERITY_COLOR[issue.severity];
        const dim = !!focusIssue && !focus;
        const nodes: JSX.Element[] = [];
        if (issue.bbox_mm) {
          const { min, max } = issue.bbox_mm;
          const pad = 0.3;
          const size: Vec3 = [max[0] - min[0] + pad * 2, max[1] - min[1] + pad * 2, max[2] - min[2] + pad * 2];
          const pos: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
          nodes.push(
            <mesh key="box" position={pos} renderOrder={2}>
              <boxGeometry args={size} />
              <meshBasicMaterial color={color} transparent opacity={focus ? 0.26 : dim ? 0.06 : 0.14} depthWrite={false} />
              <Edges color={color} transparent opacity={focus ? 1 : dim ? 0.35 : 0.75} />
            </mesh>,
          );
        }
        if (issue.location_mm) {
          const { x, y, z } = issue.location_mm;
          nodes.push(
            <mesh key="pin" position={[x, y, z]} renderOrder={3}>
              <sphereGeometry args={[focus ? markerR * 1.35 : markerR, 20, 14]} />
              <meshBasicMaterial color={color} transparent opacity={dim ? 0.45 : 1} depthTest={false} />
            </mesh>,
          );
        }
        return nodes.length ? <group key={issue.id}>{nodes}</group> : null;
      })}
    </group>
  );
}

interface Pin {
  issue: Issue;
  pos: Vec3;
  focus: boolean;
  label: boolean;
}

/** DOM pins: every issue with a location; the focused bbox-only issue gets one on top of its box. */
function issuePins(issues: Issue[], focusIssue: Issue | null): Pin[] {
  const list = focusIssue && !issues.some((i) => i.id === focusIssue.id) ? [...issues, focusIssue] : issues;
  const showAllLabels = list.filter((i) => i.location_mm).length <= 6;
  const out: Pin[] = [];
  for (const issue of list) {
    const focus = focusIssue?.id === issue.id;
    if (issue.location_mm) {
      const { x, y, z } = issue.location_mm;
      out.push({ issue, pos: [x, y, z], focus, label: focus || (showAllLabels && !focusIssue) });
    } else if (focus && issue.bbox_mm) {
      const { min, max } = issue.bbox_mm;
      out.push({ issue, pos: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, max[2]], focus, label: true });
    }
  }
  return out;
}

/** Positions the DOM pins of `layer` (data-x/y/z in mm) every rendered frame. */
function LabelProjector({ layer, pinsKey }: { layer: RefObject<HTMLDivElement | null>; pinsKey: string }) {
  const invalidate = useThree((s) => s.invalidate);
  const v = useMemo(() => new THREE.Vector3(), []);
  useEffect(() => invalidate(), [pinsKey, invalidate]);
  useFrame(({ camera, size }) => {
    const el = layer.current;
    if (!el) return;
    for (const child of Array.from(el.children) as HTMLElement[]) {
      v.set(Number(child.dataset.x), Number(child.dataset.y), Number(child.dataset.z)).project(camera);
      const visible = v.z > -1 && v.z < 1 && Math.abs(v.x) < 1.2 && Math.abs(v.y) < 1.2;
      child.style.transform = `translate(${((v.x + 1) / 2) * size.width}px, ${((1 - v.y) / 2) * size.height}px)`;
      child.style.visibility = visible ? 'visible' : 'hidden';
    }
  });
  return null;
}

function SelectionMarker({ selection, model, radius }: { selection: ViewSelection; model: Model | null; radius: number }) {
  const hole = model?.features.find((f) => f.label === selection.label);
  const p = selection.point_mm;
  const r = THREE.MathUtils.clamp(radius * 0.016, 0.6, 3);
  return (
    <group>
      {hole && (
        <mesh position={[hole.center[0], hole.center[1], hole.center[2] * 2 + 0.05]} renderOrder={3}>
          <torusGeometry args={[hole.radius + 0.6, Math.max(0.3, r * 0.4), 10, 48]} />
          <meshBasicMaterial color={ACCENT} />
        </mesh>
      )}
      {p && (
        <mesh position={[p.x, p.y, p.z]} renderOrder={4}>
          <sphereGeometry args={[r, 16, 12]} />
          <meshBasicMaterial color={ACCENT} depthTest={false} transparent />
        </mesh>
      )}
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// Camera

interface Anim {
  t0: number;
  dur: number;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  fromDir: THREE.Vector3;
  rot: THREE.Quaternion;
  fromDist: number;
  toDist: number;
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function CameraRig({
  fitBox,
  bedSize,
  view,
  focusBox,
  reducedMotion,
}: {
  fitBox: THREE.Box3 | null;
  bedSize: Vec3;
  view: ViewPreset;
  focusBox: THREE.Box3 | null;
  reducedMotion: boolean;
}) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  const size = useThree((s) => s.size);
  const invalidate = useThree((s) => s.invalidate);
  const anim = useRef<Anim | null>(null);
  const fit = useRef<{ center: THREE.Vector3; size: THREE.Vector3; radius: number; dist: number } | null>(null);
  const viewRef = useRef(view);
  const aspect = size.width / Math.max(size.height, 1);
  const aspectRef = useRef(aspect);
  useEffect(() => {
    aspectRef.current = aspect;
  }, [aspect]);

  const setClipping = (dist: number, radius: number) => {
    camera.near = Math.max(0.05, Math.min(dist * 0.01, radius * 0.1));
    camera.far = dist * 20 + Math.max(bedSize[0], bedSize[1]) * 4;
    camera.updateProjectionMatrix();
    if (controls) controls.maxDistance = Math.max(dist * 8, 1500);
  };

  const goTo = (target: THREE.Vector3, dir: THREE.Vector3, dist: number, instant: boolean) => {
    if (!controls) return;
    const offset = camera.position.clone().sub(controls.target);
    const fromDist = offset.length() || dist;
    const fromDir = offset.normalize();
    if (instant || reducedMotion || fromDir.lengthSq() === 0) {
      anim.current = null;
      controls.target.copy(target);
      camera.position.copy(target).addScaledVector(dir, dist);
      controls.update();
      invalidate();
      return;
    }
    anim.current = {
      t0: performance.now(),
      dur: 520,
      fromTarget: controls.target.clone(),
      toTarget: target.clone(),
      fromDir,
      rot: new THREE.Quaternion().setFromUnitVectors(fromDir, dir.clone().normalize()),
      fromDist,
      toDist: dist,
    };
    invalidate();
  };

  // Stop any animation as soon as the user grabs the controls.
  useEffect(() => {
    if (!controls) return;
    const stop = () => (anim.current = null);
    controls.addEventListener('start', stop);
    return () => controls.removeEventListener('start', stop);
  }, [controls]);

  // Fit on first load and whenever the model's bbox changes a lot.
  useEffect(() => {
    if (!controls) return;
    const box = fitBox ?? new THREE.Box3(new THREE.Vector3(-bedSize[0] / 3, -bedSize[1] / 3, 0), new THREE.Vector3(bedSize[0] / 3, bedSize[1] / 3, 20));
    const center = box.getCenter(new THREE.Vector3());
    const bsize = box.getSize(new THREE.Vector3());
    const radius = box.getBoundingSphere(new THREE.Sphere()).radius;
    const prev = fit.current;
    if (prev) {
      const ratio = (a: number, b: number) => Math.max(a, 1) / Math.max(b, 1);
      const sizeChange = Math.max(...[0, 1, 2].map((k) => {
        const r = ratio(bsize.getComponent(k), prev.size.getComponent(k));
        return Math.max(r, 1 / r);
      }));
      const moved = center.distanceTo(prev.center) / Math.max(prev.radius, 1);
      if (sizeChange < 1.5 && moved < 0.35) return;
    }
    const dist = fitDistance(radius, FOV, aspectRef.current);
    fit.current = { center, size: bsize, radius, dist };
    setClipping(dist, radius);
    goTo(center, VIEW_DIRS[viewRef.current], dist, !prev);
  }, [fitBox, controls]);

  // Focused issue: frame it, keeping the current viewing direction; back to the model fit when cleared.
  const hadFocus = useRef(false);
  useEffect(() => {
    if (!controls) return;
    const dir = camera.position.clone().sub(controls.target).normalize();
    if (focusBox && !focusBox.isEmpty()) {
      hadFocus.current = true;
      const center = focusBox.getCenter(new THREE.Vector3());
      const r = Math.max(focusBox.getBoundingSphere(new THREE.Sphere()).radius, 6);
      goTo(center, dir, fitDistance(r, FOV, aspectRef.current, 1.6), false);
    } else if (hadFocus.current && fit.current) {
      hadFocus.current = false;
      goTo(fit.current.center, dir, fit.current.dist, false);
    }
  }, [focusBox, controls]);

  // View presets: animate to the preset direction at the fit distance (declared after the focus effect so it wins).
  useEffect(() => {
    if (viewRef.current === view) return;
    viewRef.current = view;
    const f = fit.current;
    if (!f || !controls) return;
    goTo(f.center, VIEW_DIRS[view], f.dist, false);
  }, [view]);

  useFrame(() => {
    const a = anim.current;
    if (!a || !controls) return;
    const t = Math.min(1, (performance.now() - a.t0) / a.dur);
    const k = easeInOut(t);
    const q = new THREE.Quaternion().slerp(a.rot, k);
    const dir = a.fromDir.clone().applyQuaternion(q);
    const dist = THREE.MathUtils.lerp(a.fromDist, a.toDist, k);
    controls.target.lerpVectors(a.fromTarget, a.toTarget, k);
    camera.position.copy(controls.target).addScaledVector(dir, dist);
    controls.update();
    if (t < 1) invalidate();
    else anim.current = null;
  });

  return null;
}
