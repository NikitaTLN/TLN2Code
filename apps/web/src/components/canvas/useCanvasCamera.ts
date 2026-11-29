import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { observeResize } from "~/lib/observeResize";

import type { CanvasBounds } from "./orchestrationGraph.logic";

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 1.75;
const GRID = 32;
const GLIDE_MS = 480;
/** Room the docked command bar and the header take from a fitted view. */
const FIT_PADDING = { x: 64, top: 48, bottom: 196 };
const DRAG_SLOP = 4;
const OVERVIEW_MIN_ZOOM = 0.62;

export interface CanvasFrame {
  readonly all: CanvasBounds;
  readonly focus: CanvasBounds;
}

interface Camera {
  readonly x: number;
  readonly y: number;
  readonly k: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Pan and zoom for the canvas. The camera lives outside React state: a drag writes one transform
 * per pointer event and renders nothing. Only the zoom readout is state.
 */
export function useCanvasCamera(options: { readonly onBackgroundClick: () => void }) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const camera = useRef<Camera>({ x: 0, y: 0, k: 1 });
  const following = useRef(true);
  const fitted = useRef<CanvasFrame | null>(null);
  const glideTimer = useRef<number | null>(null);
  const drag = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origin: Camera;
    moved: boolean;
  } | null>(null);
  const [zoomPercent, setZoomPercent] = useState(100);

  const apply = (next: Camera, glide = false) => {
    const viewport = viewportRef.current;
    const world = worldRef.current;
    camera.current = next;
    if (!viewport || !world) return;
    if (glideTimer.current !== null) window.clearTimeout(glideTimer.current);
    if (glide) {
      viewport.dataset.gliding = "true";
      glideTimer.current = window.setTimeout(() => {
        delete viewport.dataset.gliding;
        glideTimer.current = null;
      }, GLIDE_MS);
    } else {
      delete viewport.dataset.gliding;
      glideTimer.current = null;
    }
    world.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.k})`;
    const cell = GRID * next.k * (next.k < 0.55 ? 2 : 1);
    viewport.style.setProperty("--canvas-grid-size", `${cell}px`);
    viewport.style.setProperty("--canvas-grid-x", `${next.x}px`);
    viewport.style.setProperty("--canvas-grid-y", `${next.y}px`);
    setZoomPercent(Math.round(next.k * 100));
  };

  const fitScale = (bounds: CanvasBounds, rect: DOMRect) =>
    Math.min(
      Math.max(120, rect.width - FIT_PADDING.x * 2) / (bounds.maxX - bounds.minX),
      Math.max(120, rect.height - FIT_PADDING.top - FIT_PADDING.bottom) /
        (bounds.maxY - bounds.minY),
    );

  /** Shows every agent when that stays legible, and the orchestrator's own hierarchy when not. */
  const fit = (target: CanvasFrame, glide: boolean) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    fitted.current = target;
    following.current = true;
    const rect = viewport.getBoundingClientRect();
    const bounds = fitScale(target.all, rect) >= OVERVIEW_MIN_ZOOM ? target.all : target.focus;
    const k = clamp(fitScale(bounds, rect), MIN_ZOOM, 1);
    const availableHeight = Math.max(120, rect.height - FIT_PADDING.top - FIT_PADDING.bottom);
    apply(
      {
        k,
        x: rect.width / 2 - ((bounds.minX + bounds.maxX) / 2) * k,
        y: FIT_PADDING.top + availableHeight / 2 - ((bounds.minY + bounds.maxY) / 2) * k,
      },
      glide,
    );
  };

  const zoomAt = (factor: number, clientX?: number, clientY?: number, glide = false) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const rect = viewport.getBoundingClientRect();
    const px = clientX === undefined ? rect.width / 2 : clientX - rect.left;
    const py = clientY === undefined ? rect.height / 2 : clientY - rect.top;
    const current = camera.current;
    const k = clamp(current.k * factor, MIN_ZOOM, MAX_ZOOM);
    following.current = false;
    apply(
      {
        k,
        x: px - ((px - current.x) / current.k) * k,
        y: py - ((py - current.y) / current.k) * k,
      },
      glide,
    );
  };

  const onWheel = useEffectEvent((event: WheelEvent) => {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      zoomAt(Math.exp(-event.deltaY * 0.0048), event.clientX, event.clientY);
      return;
    }
    following.current = false;
    const current = camera.current;
    apply({ ...current, x: current.x - event.deltaX, y: current.y - event.deltaY });
  });
  const onResize = useEffectEvent(() => {
    if (following.current && fitted.current !== null) fit(fitted.current, false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- wheel needs a non-passive native listener to stop the page from scrolling, and the viewport's size is only known to the DOM
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    viewport.addEventListener("wheel", onWheel, { passive: false });
    const stopObserving = observeResize(viewport, onResize);
    return () => {
      viewport.removeEventListener("wheel", onWheel);
      stopObserving();
      if (glideTimer.current !== null) window.clearTimeout(glideTimer.current);
    };
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current !== null) return;
    if ((event.target as Element).closest("[data-canvas-interactive]")) return;
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: camera.current,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (active === null || active.pointerId !== event.pointerId) return;
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    if (!active.moved && Math.hypot(dx, dy) < DRAG_SLOP) return;
    active.moved = true;
    following.current = false;
    event.currentTarget.dataset.dragging = "true";
    apply({ ...active.origin, x: active.origin.x + dx, y: active.origin.y + dy });
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const active = drag.current;
    if (active === null || active.pointerId !== event.pointerId) return;
    drag.current = null;
    delete event.currentTarget.dataset.dragging;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!active.moved && !cancelled) options.onBackgroundClick();
  };

  return {
    viewportRef,
    worldRef,
    zoomPercent,
    /** Fits the scene unless the user has moved the camera since the last fit; `force` fits anyway. */
    frame: (target: CanvasFrame, mode: { readonly force: boolean; readonly glide: boolean }) => {
      if (mode.force || following.current) fit(target, mode.glide);
    },
    zoomBy: (factor: number) => zoomAt(factor, undefined, undefined, true),
    viewportHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => endDrag(event, false),
      onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => endDrag(event, true),
    },
  };
}
