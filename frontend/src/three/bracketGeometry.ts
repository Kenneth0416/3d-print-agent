// Builds the mock L-bracket as a three.js group (Z-up millimetres, like forma).
// Used by the viewer for `mock:bracket?…` revisions and by the mock adapter for STL/GLB export.
import * as THREE from 'three';
import { layout, ribs, type BracketDims } from '../api/mock/bracket';

export const MOCK_GLB_PREFIX = 'mock:bracket?';

export function mockGlbUrl(m: BracketDims): string {
  return MOCK_GLB_PREFIX + encodeURIComponent(JSON.stringify(m));
}

export function parseMockGlbUrl(url: string): BracketDims | null {
  if (!url.startsWith(MOCK_GLB_PREFIX)) return null;
  try {
    return JSON.parse(decodeURIComponent(url.slice(MOCK_GLB_PREFIX.length))) as BracketDims;
  } catch {
    return null;
  }
}

export interface FeatureInfo {
  /** e.g. "孔 #2" */
  label: string;
  part: string;
  center: [number, number, number];
  radius: number;
}

/** Returns a group whose children are named by part ("base", "wall", "rib_0" …), Z-up, mm. */
export function buildBracket(m: BracketDims, material?: THREE.Material): THREE.Group {
  const mat = material ?? new THREE.MeshStandardMaterial({ color: 0xc9d3e0 });
  const group = new THREE.Group();
  const lay = layout(m);

  // Base plate with holes: extrude a rectangle with circular hole paths along +Z.
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(m.L, 0);
  shape.lineTo(m.L, m.W);
  shape.lineTo(0, m.W);
  shape.lineTo(0, 0);
  const features: FeatureInfo[] = [];
  lay.holes.forEach((h, i) => {
    const r = m.D / 2;
    if (h.x - r <= 0 || h.x + r >= m.L || h.y - r <= 0 || h.y + r >= m.W) return;
    const hole = new THREE.Path();
    hole.absarc(h.x, h.y, r, 0, Math.PI * 2, true);
    shape.holes.push(hole);
    features.push({ label: `孔 #${i + 1}`, part: 'base', center: [h.x, h.y, m.T / 2], radius: r });
  });
  const baseGeo = new THREE.ExtrudeGeometry(shape, { depth: m.T, bevelEnabled: false, curveSegments: 24 });
  const base = new THREE.Mesh(baseGeo, mat);
  base.name = 'base';
  base.userData.part = 'base';
  group.add(base);

  if (m.H > 0) {
    const wallGeo = new THREE.BoxGeometry(m.L, m.T, m.H);
    wallGeo.translate(m.L / 2, m.W - m.T / 2, m.T + m.H / 2);
    const wall = new THREE.Mesh(wallGeo, mat);
    wall.name = 'wall';
    wall.userData.part = 'wall';
    group.add(wall);

    // Gussets (triangular ribs) in the inner corner.
    const g = Math.min(m.H, m.W - m.T) * 0.6;
    const t = Math.max(m.T * 0.6, 2);
    ribs(m).forEach((x, i) => {
      const tri = new THREE.Shape();
      tri.moveTo(0, 0);
      tri.lineTo(g, 0);
      tri.lineTo(0, g);
      tri.lineTo(0, 0);
      // Shape lives in (Y', Z') = (distance from wall towards -Y, height). Extrude along X.
      const geo = new THREE.ExtrudeGeometry(tri, { depth: t, bevelEnabled: false });
      // Extrusion axis is +Z; rotate so it becomes +X, then map shape X→-Y, shape Y→+Z.
      geo.rotateY(Math.PI / 2); // shape (x,y,z) → (z, y, -x)
      geo.rotateX(Math.PI / 2); // (x, y, z) → (x, -z, y)
      // After both rotations: shapeX → +Y... flip to point away from wall.
      geo.scale(1, -1, 1);
      geo.translate(x - t / 2, m.W - m.T, m.T);
      const rib = new THREE.Mesh(geo, mat);
      rib.name = `rib_${i}`;
      rib.userData.part = 'rib';
      group.add(rib);
    });
  }

  group.userData.features = features;
  group.userData.bbox = { min: [0, 0, 0], max: [m.L, m.W, m.T + m.H] };
  return group;
}
