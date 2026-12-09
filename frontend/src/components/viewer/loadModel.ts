// Shared model loading for the viewer and thumbnails.
// Every model is normalised to a flat Z-up millimetre group whose direct children are meshes named by part,
// each carrying pre-computed CAD edges (mesh.userData.edges). Loaded models are cached by url.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { workbench } from '../../api';
import { clampDims, type BracketDims } from '../../api/mock/bracket';
import { buildBracket, parseMockGlbUrl, type FeatureInfo } from '../../three/bracketGeometry';

export interface Model {
  /** Z-up mm group; children are meshes (name = part, userData.part = part family, userData.edges = EdgesGeometry). */
  group: THREE.Group;
  meshes: THREE.Mesh[];
  bbox: THREE.Box3;
  features: FeatureInfo[];
  /** False for throwaway models (live slider previews) that the owner must dispose. */
  cached: boolean;
}

const EDGE_THRESHOLD_DEG = 30;
/** Skip edge extraction on very dense meshes: EdgesGeometry is O(n) with a big constant. */
const EDGE_MAX_TRIANGLES = 400_000;
const MOCK_CACHE_SIZE = 40;
const GLB_CACHE_SIZE = 12;

const placeholderMaterial = new THREE.MeshStandardMaterial({ color: 0xc9d3e0 });

export const isMockUrl = (url: string) => parseMockGlbUrl(url) !== null;

/** Turns any object tree into a flat list of baked meshes with edges, and computes bbox. */
function finalise(src: THREE.Object3D, features: FeatureInfo[], cached: boolean): Model {
  src.updateMatrixWorld(true);
  const group = new THREE.Group();
  const meshes: THREE.Mesh[] = [];
  src.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.geometry) return;
    let geo = m.geometry as THREE.BufferGeometry;
    if (!m.matrixWorld.equals(IDENTITY)) {
      geo = geo.clone();
      geo.applyMatrix4(m.matrixWorld);
    }
    if (!geo.attributes.normal) geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    const part = partName(m);
    const mesh = new THREE.Mesh(geo, placeholderMaterial);
    mesh.name = part;
    mesh.userData.part = (m.userData.part as string | undefined) ?? part;
    const tris = (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
    mesh.userData.edges = tris <= EDGE_MAX_TRIANGLES ? new THREE.EdgesGeometry(geo, EDGE_THRESHOLD_DEG) : null;
    meshes.push(mesh);
    group.add(mesh);
  });
  const bbox = new THREE.Box3();
  for (const m of meshes) bbox.union(m.geometry.boundingBox!);
  return { group, meshes, bbox, features, cached };
}

const IDENTITY = new THREE.Matrix4();

/** GLB node names are part names. Multi-primitive meshes become a Group of `<name>_<i>` meshes in GLTFLoader. */
function partName(m: THREE.Object3D): string {
  if (m.name) {
    const p = m.parent;
    if (p && p.name && !(p as THREE.Mesh).isMesh && m.name.startsWith(p.name + '_') && /_\d+$/.test(m.name) && p.children.every((c) => (c as THREE.Mesh).isMesh)) return p.name;
    return m.name;
  }
  return m.parent?.name || 'part';
}

export function disposeModel(model: Model) {
  for (const m of model.meshes) {
    m.geometry.dispose();
    (m.userData.edges as THREE.BufferGeometry | null)?.dispose();
  }
}

// ---------- mock bracket ----------

export function mergeDims(base: BracketDims, override?: Record<string, number>): BracketDims {
  if (!override) return base;
  const out: BracketDims = { ...base };
  let changed = false;
  for (const k of Object.keys(base) as Array<keyof BracketDims>) {
    const v = override[k];
    if (typeof v === 'number' && Number.isFinite(v) && v !== base[k]) {
      out[k] = v;
      changed = true;
    }
  }
  return changed ? clampDims(out) : base;
}

/** Builds a mock bracket model (uncached: caller disposes). */
export function buildMockModel(dims: BracketDims, cached = false): Model {
  const src = buildBracket(dims, placeholderMaterial);
  const features = (src.userData.features as FeatureInfo[] | undefined) ?? [];
  const model = finalise(src, features, cached);
  return model;
}

// ---------- cache ----------

class Lru<V> {
  private map = new Map<string, V>();
  private size: number;
  private onEvict: (v: V) => void;
  constructor(size: number, onEvict: (v: V) => void) {
    this.size = size;
    this.onEvict = onEvict;
  }
  get(k: string): V | undefined {
    const v = this.map.get(k);
    if (v !== undefined) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  set(k: string, v: V) {
    this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.size) {
      const [oldK, oldV] = this.map.entries().next().value as [string, V];
      this.map.delete(oldK);
      this.onEvict(oldV);
    }
  }
  delete(k: string) {
    this.map.delete(k);
  }
}

// Evicted geometry is only freed on the GPU; three re-uploads it if a view still draws it.
const mockCache = new Lru<Model>(MOCK_CACHE_SIZE, disposeModel);
const glbCache = new Lru<Promise<Model>>(GLB_CACHE_SIZE, (p) => void p.then(disposeModel, () => undefined));

/** Synchronous for mock urls (cached); null for anything else. */
export function getMockModel(url: string): Model | null {
  const dims = parseMockGlbUrl(url);
  if (!dims) return null;
  let m = mockCache.get(url);
  if (!m) {
    m = buildMockModel(dims, true);
    mockCache.set(url, m);
  }
  return m;
}

const needsAuth = (url: string) => /^https?:/i.test(url) || url.startsWith('/');

async function fetchGlb(url: string): Promise<Model> {
  const objectUrl = needsAuth(url) ? await workbench.authedBlobUrl(url) : url;
  try {
    const gltf = await new GLTFLoader().loadAsync(objectUrl);
    // Backend GLBs are standard glTF (metres, Y-up, docs/api.md): rotate +90° about X to make
    // them Z-up and scale metres → millimetres, the viewer's world unit.
    const wrap = new THREE.Group();
    wrap.rotation.x = Math.PI / 2;
    wrap.scale.setScalar(1000);
    wrap.add(gltf.scene);
    const model = finalise(wrap, [], true);
    // Free the loader's originals (baked copies were made when a transform was applied).
    const kept = new Set(model.meshes.map((m) => m.geometry));
    gltf.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (!kept.has(m.geometry)) m.geometry.dispose();
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
        mat.dispose();
      }
    });
    return model;
  } finally {
    if (objectUrl !== url && objectUrl.startsWith('blob:')) URL.revokeObjectURL(objectUrl);
  }
}

/** Loads (and caches) any model url: mock urls resolve immediately, GLBs are fetched with auth. */
export function loadModel(url: string): Promise<Model> {
  const mock = getMockModel(url);
  if (mock) return Promise.resolve(mock);
  let p = glbCache.get(url);
  if (!p) {
    p = fetchGlb(url);
    glbCache.set(url, p);
    p.catch(() => glbCache.delete(url));
  }
  return p;
}

// ---------- shared look ----------

export const MODEL_COLOR = '#c9d3e0';
export const EDGE_COLOR = '#55657a';

/** Chinese label for a part name (base → 底板 …). */
export function partLabel(part: string): string {
  if (part === 'base') return '底板';
  if (part === 'wall') return '立板';
  if (part === 'rib' || /^rib[_-]?\d+$/.test(part)) return '加强筋';
  return part;
}

export function meshMatchesPart(mesh: THREE.Object3D, part: string | undefined): boolean {
  return !!part && (mesh.name === part || mesh.userData.part === part);
}

/** Unit direction from target to camera for each view preset (Z-up). */
export const VIEW_DIRS = {
  // AutoCAD SE Isometric: azimuth -45°, elevation 35.26° (arctan 1/√2).
  iso: new THREE.Vector3(1, -1, 1).normalize(),
  front: new THREE.Vector3(0, -1, 0),
  right: new THREE.Vector3(1, 0, 0),
  top: new THREE.Vector3(0, -0.0015, 1).normalize(),
} as const;

/** Camera distance that makes a sphere of `radius` fill the view with a little margin. */
export function fitDistance(radius: number, fovDeg: number, aspect: number, margin = 1.25): number {
  const vFov = THREE.MathUtils.degToRad(fovDeg);
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
  const fov = Math.min(vFov, hFov);
  return (Math.max(radius, 1) * margin) / Math.sin(fov / 2);
}
