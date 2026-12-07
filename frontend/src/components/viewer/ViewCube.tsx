// AutoCAD-style ViewCube: a CSS 3D cube that mirrors the camera orientation. Each face is a 3×3 grid, so its
// centre picks the face view, its sides the edge views and its corners the corner (isometric) views — 26
// standard views in all. Dragging the cube orbits. Below it: home, zoom extents and the projection toggle.
import { useEffect, useRef, type JSX } from 'react';
import * as THREE from 'three';
import { anglesFromDir, type CadNav } from './cadNav';
import { VIEW_DIRS } from './loadModel';

interface Face {
  label: string;
  name: string;
  n: [number, number, number];
  u: [number, number, number];
  v: [number, number, number];
}

// World is Z-up and the front view looks from -Y. u × v = n for every face, so labels read correctly.
const FACES: Face[] = [
  { label: '前', name: '前视', n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { label: '后', name: '后视', n: [0, 1, 0], u: [-1, 0, 0], v: [0, 0, 1] },
  { label: '右', name: '右视', n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] },
  { label: '左', name: '左视', n: [-1, 0, 0], u: [0, -1, 0], v: [0, 0, 1] },
  { label: '上', name: '俯视', n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { label: '下', name: '仰视', n: [0, 0, -1], u: [1, 0, 0], v: [0, -1, 0] },
];

const CELLS: Array<[number, number]> = [];
for (const j of [1, 0, -1]) for (const i of [-1, 0, 1]) CELLS.push([i, j]);

const vec = (a: [number, number, number]) => new THREE.Vector3(...a);

/** The 26 standard directions: 6 faces, 12 edges, 8 corners (true isometric). */
const STANDARD_DIRS: THREE.Vector3[] = [];
for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) if (x || y || z) STANDARD_DIRS.push(new THREE.Vector3(x, y, z).normalize());
const SNAP_DEG = 10;

/** AutoCAD's "Snap to closest view": after dragging the cube, settle on a standard view if one is close. */
function snapToClosestView(nav: CadNav): void {
  const { dir } = nav.basis();
  let best: THREE.Vector3 | null = null;
  let bestAngle = THREE.MathUtils.degToRad(SNAP_DEG);
  for (const s of STANDARD_DIRS) {
    const a = s.angleTo(dir);
    if (a < bestAngle) {
      bestAngle = a;
      best = s;
    }
  }
  if (best) nav.animateTo(anglesFromDir(best), nav.reducedMotion ? 0 : 200);
}

function faceMatrix(f: Face): string {
  // CSS local (x right, y down, z out) → world, then pushed out along the face normal by half the cube size.
  const [u, v, n] = [f.u, f.v, f.n];
  return `matrix3d(${u[0]},${u[1]},${u[2]},0,${-v[0]},${-v[1]},${-v[2]},0,${n[0]},${n[1]},${n[2]},0,0,0,0,1) translateZ(var(--vc-half))`;
}

function cellDir(f: Face, i: number, j: number): THREE.Vector3 {
  return vec(f.n).addScaledVector(vec(f.u), i).addScaledVector(vec(f.v), j).normalize();
}

function cellTitle(f: Face, i: number, j: number): string {
  if (!i && !j) return f.name;
  // Name the cell by every face it touches, e.g. "前 · 右 · 上".
  const d = cellDir(f, i, j);
  const parts: string[] = [];
  for (const g of FACES) if (vec(g.n).dot(d) > 0.3) parts.push(g.label);
  return parts.join(' · ');
}

export interface ViewCubeProps {
  nav: CadNav;
  ortho: boolean;
  onToggleOrtho(): void;
  getPivot(): THREE.Vector3 | null;
}

export function ViewCube({ nav, ortho, onToggleOrtho, getPivot }: ViewCubeProps): JSX.Element {
  const cube = useRef<HTMLDivElement>(null);

  // Follow the camera without re-rendering React.
  useEffect(() => {
    const update = () => {
      const el = cube.current;
      if (!el) return;
      const { dir, right, up } = nav.basis();
      // World → CSS screen: rows are camera right, screen down (−up), towards viewer (dir).
      el.style.transform = `matrix3d(${right.x},${-up.x},${dir.x},0,${right.y},${-up.y},${dir.y},0,${right.z},${-up.z},${dir.z},0,0,0,0,1)`;
    };
    update();
    return nav.onChange(update);
  }, [nav]);

  // Drag the cube to orbit; a click without movement picks a view.
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean; pivot: THREE.Vector3 | undefined } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    nav.stop();
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, pivot: getPivot() ?? undefined };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (!d.moved) (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    d.moved = true;
    d.x = e.clientX;
    d.y = e.clientY;
    nav.orbit(-dx * 0.012, dy * 0.012, d.pivot);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    if (d && d.id === e.pointerId && d.moved) {
      snapToClosestView(nav);
      // Swallow the click that follows a drag.
      const stop = (ev: Event) => ev.stopPropagation();
      window.addEventListener('click', stop, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
    }
    drag.current = null;
  };

  return (
    <div className="vw-cube-wrap">
      <div
        className="vw-cube-stage"
        role="group"
        aria-label="视图方块：点击面、边或角切换标准视图，拖动可旋转"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div className="vw-cube" ref={cube}>
          {FACES.map((f) => (
            <div key={f.label} className="vw-cube-face" style={{ transform: faceMatrix(f) }}>
              {CELLS.map(([i, j]) => (
                <button
                  key={`${i},${j}`}
                  type="button"
                  className={`vw-cube-cell${!i && !j ? ' is-face' : !i || !j ? ' is-edge' : ' is-corner'}`}
                  title={cellTitle(f, i, j)}
                  aria-label={cellTitle(f, i, j)}
                  tabIndex={!i && !j ? 0 : -1}
                  onClick={() => nav.viewFrom(cellDir(f, i, j))}
                >
                  {!i && !j ? f.label : null}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
      <div className="vw-cube-tools">
        <button type="button" className="vw-cube-tool" title="主视图" aria-label="主视图" onClick={() => nav.viewFrom(VIEW_DIRS.iso)}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
            <path d="M2.5 7.5 8 3l5.5 4.5M4 6.5V13h3V9.5h2V13h3V6.5" />
          </svg>
        </button>
        <button type="button" className="vw-cube-tool" title="缩放至全部（F / 双击中键）" aria-label="缩放至全部" onClick={() => nav.zoomExtents()}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
          </svg>
        </button>
        <button
          type="button"
          className={`vw-cube-tool vw-cube-proj${ortho ? ' is-on' : ''}`}
          aria-pressed={ortho}
          title={ortho ? '正交投影（点击切换为透视）' : '透视投影（点击切换为正交）'}
          onClick={onToggleOrtho}
        >
          {ortho ? '正交' : '透视'}
        </button>
      </div>
    </div>
  );
}
