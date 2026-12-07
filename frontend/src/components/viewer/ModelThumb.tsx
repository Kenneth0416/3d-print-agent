// Model thumbnails. A server thumbnail is shown as <img>; otherwise the model is rendered once, offscreen,
// with ONE shared WebGLRenderer for the whole app, and cached as a PNG data URL (url + size).
import { useEffect, useRef, useState, type JSX } from 'react';
import * as THREE from 'three';
import { workbench } from '../../api';
import { EDGE_COLOR, MODEL_COLOR, VIEW_DIRS, fitDistance, loadModel, type Model } from './loadModel';
import './viewer.css';

export interface ModelThumbProps {
  glbUrl?: string;
  thumbUrl?: string;
  width?: number;
  height?: number;
  alt: string;
  className?: string;
}

const DEFAULT_W = 160;
const DEFAULT_H = 120;
const THUMB_FOV = 30;

// ---------- shared offscreen renderer ----------

let shared: { renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; mat: THREE.Material; edgeMat: THREE.Material } | null | undefined;

function getRenderer() {
  if (shared !== undefined) return shared;
  try {
    const canvas = document.createElement('canvas');
    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    const hemi = new THREE.HemisphereLight(0xffffff, 0xb9c2cf, 0.8);
    hemi.position.set(0, 0, 1);
    scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffffff, 1.5);
    key.position.set(160, -220, 320);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.45);
    fill.position.set(-200, 160, 120);
    scene.add(fill);
    const camera = new THREE.PerspectiveCamera(THUMB_FOV, 1, 0.1, 10000);
    camera.up.set(0, 0, 1);
    const mat = new THREE.MeshStandardMaterial({ color: MODEL_COLOR, roughness: 0.6, metalness: 0.05, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    const edgeMat = new THREE.LineBasicMaterial({ color: EDGE_COLOR, transparent: true, opacity: 0.6 });
    canvas.addEventListener('webglcontextlost', () => {
      shared = undefined;
    });
    shared = { renderer, scene, camera, mat, edgeMat };
  } catch {
    shared = null; // no WebGL: thumbs fall back to the cube icon
  }
  return shared;
}

function renderModel(model: Model, w: number, h: number): string | null {
  const r = getRenderer();
  if (!r || model.bbox.isEmpty()) return null;
  const { renderer, scene, camera, mat, edgeMat } = r;
  const root = new THREE.Group();
  for (const m of model.meshes) {
    root.add(new THREE.Mesh(m.geometry, mat));
    const edges = m.userData.edges as THREE.BufferGeometry | null;
    if (edges) root.add(new THREE.LineSegments(edges, edgeMat));
  }
  scene.add(root);
  const sphere = model.bbox.getBoundingSphere(new THREE.Sphere());
  const dist = fitDistance(sphere.radius, THUMB_FOV, w / h, 1.12);
  camera.aspect = w / h;
  camera.near = Math.max(0.05, dist / 100);
  camera.far = dist * 10;
  camera.position.copy(sphere.center).addScaledVector(VIEW_DIRS.iso, dist);
  camera.lookAt(sphere.center);
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
  try {
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/png');
  } catch {
    return null;
  } finally {
    scene.remove(root);
  }
}

// ---------- caches + serial queue ----------

const pngCache = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();
let queue: Promise<unknown> = Promise.resolve();
const nextFrame = () => new Promise<void>((res) => requestAnimationFrame(() => res()));

function thumbnail(url: string, w: number, h: number): Promise<string | null> {
  const key = `${url}|${w}x${h}`;
  if (pngCache.has(key)) return Promise.resolve(pngCache.get(key)!);
  let p = pending.get(key);
  if (!p) {
    const job = async () => {
      const model = await loadModel(url);
      await nextFrame(); // one render per frame keeps long galleries from janking
      return renderModel(model, w, h);
    };
    p = queue.then(job, job).then(
      (png) => {
        pngCache.set(key, png);
        return png;
      },
      () => null,
    );
    p.finally(() => pending.delete(key));
    queue = p;
    pending.set(key, p);
  }
  return p;
}

const imgCache = new Map<string, Promise<string>>();
function authedImage(url: string): Promise<string> {
  if (!/^https?:/i.test(url) && !url.startsWith('/')) return Promise.resolve(url);
  let p = imgCache.get(url);
  if (!p) {
    p = workbench.authedBlobUrl(url);
    p.catch(() => imgCache.delete(url));
    imgCache.set(url, p);
  }
  return p;
}

// ---------- component ----------

type ThumbState = { kind: 'loading' } | { kind: 'img'; src: string } | { kind: 'none' };

export function ModelThumb({ glbUrl, thumbUrl, width, height, alt, className }: ModelThumbProps): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [state, setState] = useState<ThumbState>({ kind: 'loading' });
  const source = thumbUrl ? `t:${thumbUrl}` : glbUrl ? `g:${glbUrl}` : '';

  useEffect(() => {
    const el = ref.current;
    if (!el || visible) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setVisible(true);
        io.disconnect();
      }
    }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!source) {
      setState({ kind: 'none' });
      return;
    }
    if (!visible) return;
    let alive = true;
    const el = ref.current;
    const w = Math.round(width ?? (el?.clientWidth || DEFAULT_W));
    const h = Math.round(height ?? (el?.clientHeight || DEFAULT_H));
    const job = thumbUrl ? authedImage(thumbUrl) : thumbnail(glbUrl!, Math.max(w, 16), Math.max(h, 16));
    setState({ kind: 'loading' });
    job.then(
      (src) => alive && setState(src ? { kind: 'img', src } : { kind: 'none' }),
      () => alive && setState({ kind: 'none' }),
    );
    return () => {
      alive = false;
    };
  }, [source, visible, width, height, thumbUrl, glbUrl]);

  const style = { width: width ?? undefined, height: height ?? undefined };
  return (
    <div ref={ref} className={`vw-thumb${className ? ' ' + className : ''}`} style={style}>
      {state.kind === 'img' ? (
        <img src={state.src} alt={alt} draggable={false} />
      ) : state.kind === 'none' ? (
        <span className="vw-thumb-empty" role="img" aria-label={alt}>
          <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
            <path d="M12 2.8 20 7.2v9.6L12 21.2 4 16.8V7.2L12 2.8Z M4 7.2l8 4.5 8-4.5 M12 11.7v9.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
          </svg>
        </span>
      ) : (
        <span className="vw-thumb-loading" role="img" aria-label={alt} />
      )}
    </div>
  );
}
