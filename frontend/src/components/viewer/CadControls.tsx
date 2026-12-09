// Mouse / touch / keyboard input for CadNav, following AutoCAD conventions:
//   wheel              zoom at the cursor (forward = in)
//   middle drag        pan
//   Shift + middle     orbit (constrained, Z up)
//   double middle      zoom extents
//   left drag          orbit (as 3DORBIT / dragging the ViewCube; trackpads have no middle button)
//   right / Shift+left pan
//   F or Home          zoom extents (while the pointer is over the viewport)
// Touch: one finger orbits, two fingers pinch-zoom about their midpoint and pan together, double tap = extents.
// Orbit pivots around the selection when there is one, otherwise around the view target.
import { useEffect, type RefObject } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import type { CadNav } from './cadNav';

const ROTATE_PER_PX = 0.0075;
const TOUCH_ROTATE_PER_PX = 0.009;
const DOUBLE_MS = 350;
const DOUBLE_SLOP_PX = 12;
const TAP_SLOP_PX = 8;

type Mode = 'orbit' | 'pan';

export interface CadControlsProps {
  nav: CadNav;
  /** Meshes the wheel zoom should aim at (zooming towards the surface under the cursor). */
  pickRoot: RefObject<THREE.Object3D | null>;
  /** Orbit pivot override (the selected point), read when a drag starts. */
  getPivot(): THREE.Vector3 | null;
  ortho: boolean;
}

export function CadControls({ nav, pickRoot, getPivot, ortho }: CadControlsProps) {
  const gl = useThree((s) => s.gl);
  const size = useThree((s) => s.size);
  const set = useThree((s) => s.set);
  const invalidate = useThree((s) => s.invalidate);

  // Re-render whenever the view changes (frameloop is "demand").
  useEffect(() => nav.onChange(() => invalidate()), [nav, invalidate]);

  useEffect(() => {
    nav.setSize(size.width, size.height);
  }, [nav, size.width, size.height]);

  useEffect(() => {
    nav.setOrtho(ortho);
    set({ camera: nav.camera });
    invalidate();
  }, [nav, ortho, set, invalidate]);

  useFrame(() => {
    if (nav.step()) invalidate();
  });

  useEffect(() => {
    const el = gl.domElement;
    const rc = new THREE.Raycaster();

    const ndc = (clientX: number, clientY: number) => {
      const r = el.getBoundingClientRect();
      return { x: ((clientX - r.left) / r.width) * 2 - 1, y: -((clientY - r.top) / r.height) * 2 + 1 };
    };
    /** Point to zoom about: the model surface under the cursor, else the target plane. */
    const zoomPoint = (clientX: number, clientY: number) => {
      const p = ndc(clientX, clientY);
      const root = pickRoot.current;
      if (root) {
        nav.ray(p.x, p.y, rc);
        const hit = rc.intersectObject(root, true).find((h) => (h.object as THREE.Mesh).isMesh);
        if (hit) return hit.point.clone();
      }
      return nav.pointOnTargetPlane(p.x, p.y);
    };

    // ---- mouse / pen -------------------------------------------------------------------------
    let drag: { id: number; mode: Mode; x: number; y: number; pivot: THREE.Vector3 | undefined } | null = null;
    let lastMiddle = { t: 0, x: 0, y: 0 };

    const setCursor = (c: string) => {
      el.style.cursor = c;
    };

    // ---- touch -------------------------------------------------------------------------------
    const touches = new Map<number, { x: number; y: number; x0: number; y0: number }>();
    let touchPivot: THREE.Vector3 | undefined;
    let pinch: { mx: number; my: number; d: number } | null = null;
    let lastTap = { t: 0, x: 0, y: 0 };
    let tapCandidate = false;

    const pinchState = () => {
      const [a, b] = [...touches.values()];
      return { mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
    };

    const onPointerDown = (e: PointerEvent) => {
      nav.stop();
      if (e.pointerType === 'touch') {
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY });
        el.setPointerCapture?.(e.pointerId);
        if (touches.size === 1) {
          touchPivot = getPivot() ?? undefined;
          tapCandidate = true;
        } else {
          tapCandidate = false;
          if (touches.size === 2) pinch = pinchState();
        }
        return;
      }
      if (drag) return;
      let mode: Mode | null = null;
      if (e.button === 1) {
        e.preventDefault(); // no autoscroll
        const now = performance.now();
        if (now - lastMiddle.t < DOUBLE_MS && Math.hypot(e.clientX - lastMiddle.x, e.clientY - lastMiddle.y) < DOUBLE_SLOP_PX) {
          lastMiddle = { t: 0, x: 0, y: 0 };
          nav.zoomExtents();
          invalidate();
          return;
        }
        lastMiddle = { t: now, x: e.clientX, y: e.clientY };
        mode = e.shiftKey ? 'orbit' : 'pan';
      } else if (e.button === 0) mode = e.shiftKey || e.ctrlKey || e.metaKey ? 'pan' : 'orbit';
      else if (e.button === 2) mode = 'pan';
      if (!mode) return;
      drag = { id: e.pointerId, mode, x: e.clientX, y: e.clientY, pivot: mode === 'orbit' ? (getPivot() ?? undefined) : undefined };
      el.setPointerCapture?.(e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        const t = touches.get(e.pointerId);
        if (!t) return;
        const dx = e.clientX - t.x;
        const dy = e.clientY - t.y;
        t.x = e.clientX;
        t.y = e.clientY;
        if (Math.hypot(t.x - t.x0, t.y - t.y0) > TAP_SLOP_PX) tapCandidate = false;
        if (touches.size === 1) {
          nav.orbit(-dx * TOUCH_ROTATE_PER_PX, dy * TOUCH_ROTATE_PER_PX, touchPivot);
        } else if (touches.size === 2 && pinch) {
          const p = pinchState();
          if (pinch.d > 0 && p.d > 0) nav.zoomAt(pinch.d / p.d, zoomPoint(p.mx, p.my));
          nav.pan(p.mx - pinch.mx, p.my - pinch.my);
          pinch = p;
        }
        return;
      }
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!dx && !dy) return;
      drag.x = e.clientX;
      drag.y = e.clientY;
      setCursor(drag.mode === 'pan' ? 'grabbing' : 'move');
      if (drag.mode === 'pan') nav.pan(dx, dy);
      else nav.orbit(-dx * ROTATE_PER_PX, dy * ROTATE_PER_PX, drag.pivot);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        if (!touches.has(e.pointerId)) return;
        touches.delete(e.pointerId);
        if (e.type === 'pointerup' && tapCandidate && touches.size === 0) {
          const now = performance.now();
          if (now - lastTap.t < DOUBLE_MS && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < DOUBLE_SLOP_PX * 2) {
            lastTap = { t: 0, x: 0, y: 0 };
            nav.zoomExtents();
            invalidate();
          } else lastTap = { t: now, x: e.clientX, y: e.clientY };
        }
        // Going from two fingers to one: continue orbiting from here without a jump.
        pinch = touches.size === 2 ? pinchState() : null;
        if (touches.size === 1) touchPivot = getPivot() ?? undefined;
        return;
      }
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      setCursor('');
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      nav.stop();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      // Trackpad pinch arrives as ctrl+wheel with small deltas.
      const k = e.ctrlKey ? 0.01 : 0.0015;
      const delta = THREE.MathUtils.clamp(e.deltaY * unit, -400, 400);
      nav.zoomAt(Math.exp(delta * k), zoomPoint(e.clientX, e.clientY));
    };

    const onContextMenu = (e: Event) => e.preventDefault();
    // Some browsers paste / open links on middle click.
    const onAux = (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault();
    };

    let hovered = false;
    const onEnter = () => (hovered = true);
    const onLeave = () => (hovered = false);
    const onKey = (e: KeyboardEvent) => {
      if (!hovered || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.key === 'f' || e.key === 'F' || e.key === 'Home') {
        e.preventDefault();
        nav.zoomExtents();
        invalidate();
      }
    };

    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', onPointerUp);
    el.addEventListener('lostpointercapture', onPointerUp);
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('contextmenu', onContextMenu);
    el.addEventListener('auxclick', onAux);
    el.addEventListener('pointerenter', onEnter);
    el.addEventListener('pointerleave', onLeave);
    window.addEventListener('keydown', onKey);
    return () => {
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerup', onPointerUp);
      el.removeEventListener('pointercancel', onPointerUp);
      el.removeEventListener('lostpointercapture', onPointerUp);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('contextmenu', onContextMenu);
      el.removeEventListener('auxclick', onAux);
      el.removeEventListener('pointerenter', onEnter);
      el.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('keydown', onKey);
    };
  }, [gl, nav, pickRoot, getPivot, invalidate]);

  return null;
}
