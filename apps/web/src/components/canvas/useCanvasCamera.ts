import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { observeResize } from "~/lib/observeResize";

import type { CanvasBounds } from "./orchestrationGraph.logic";

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 1.75;
const GRID = 32;
/** How far the grid layer reaches past each edge; it must exceed the largest cell (GRID * MAX_ZOOM). */
const GRID_BLEED = 64;
const GLIDE_MS = 480;
/** Room the docked command bar and the header take from a fitted view. */
const FIT_PADDING = { x: 64, top: 48, bottom: 196 };
const DRAG_SLOP = 4;
const OVERVIEW_MIN_ZOOM = 0.62;
const CENTER_MIN_ZOOM = 0.85;

export interface CanvasFrame {
  readonly all: CanvasBounds;
  readonly focus: CanvasBounds;
  readonly expanded?: CanvasBounds | null;
}

interface Camera {
  readonly x: number;
  readonly y: number;
  readonly k: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const wrap = (value: number, size: number) => ((value % size) + size) % size;

export function resolveCanvasFit(target: CanvasFrame, viewport: { width: number; height: number }) {
  const availableWidth = Math.max(120, viewport.width - FIT_PADDING.x * 2);
  const availableHeight = Math.max(120, viewport.height - FIT_PADDING.top - FIT_PADDING.bottom);
  const fitScale = (bounds: CanvasBounds) =>
    Math.min(
      availableWidth / (bounds.maxX - bounds.minX),
      availableHeight / (bounds.maxY - bounds.minY),
    );
  const overviewFits = fitScale(target.all) >= OVERVIEW_MIN_ZOOM;
  let bounds = overviewFits ? target.all : target.focus;
  if (!overviewFits && target.expanded) {
    const context = {
      minX: Math.min(target.focus.minX, target.expanded.minX),
      minY: Math.min(target.focus.minY, target.expanded.minY),
      maxX: Math.max(target.focus.maxX, target.expanded.maxX),
      maxY: Math.max(target.focus.maxY, target.expanded.maxY),
    };
    bounds = fitScale(context) >= OVERVIEW_MIN_ZOOM ? context : target.expanded;
  }
  const k = clamp(fitScale(bounds), MIN_ZOOM, 1);
  return {
    k,
    x: viewport.width / 2 - ((bounds.minX + bounds.maxX) / 2) * k,
    y: FIT_PADDING.top + availableHeight / 2 - ((bounds.minY + bounds.maxY) / 2) * k,
  };
}

/** The camera's zoom in whole percent, for a readout that renders without the page. */
export interface CanvasZoomStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => number;
}

function createZoomStore() {
  let percent = 100;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => percent,
    set: (next: number) => {
      if (next === percent) return;
      percent = next;
      for (const listener of listeners) listener();
    },
  };
}

export function useCanvasZoomPercent(store: CanvasZoomStore): number {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

interface Pinch {
  readonly ids: readonly [number, number];
  readonly distance: number;
  readonly midX: number;
  readonly midY: number;
  readonly origin: Camera;
}

/**
 * Pan and zoom for the canvas. The camera lives outside React state: a drag writes one transform
 * per pointer event and renders nothing. The grid is its own layer, moved by transform, and the
 * zoom readout subscribes to `zoom`, so the page never renders for the camera.
 */
export function useCanvasCamera(options: { readonly onBackgroundClick: () => void }) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const camera = useRef<Camera>({ x: 0, y: 0, k: 1 });
  const following = useRef(true);
  const movingNode = useRef(false);
  const fitted = useRef<CanvasFrame | null>(null);
  const glideTimer = useRef<number | null>(null);
  const drag = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origin: Camera;
    moved: boolean;
  } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<Pinch | null>(null);
  const gridCell = useRef<number | null>(null);
  const [zoom] = useState(createZoomStore);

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
    const grid = gridRef.current;
    if (grid) {
      const cell = GRID * next.k * (next.k < 0.55 ? 2 : 1);
      // Only a zoom repaints the dots; a pan moves the layer by less than one cell.
      if (gridCell.current !== cell) {
        gridCell.current = cell;
        grid.style.backgroundSize = `${cell}px ${cell}px`;
      }
      const offsetX = wrap(next.x + GRID_BLEED, cell);
      const offsetY = wrap(next.y + GRID_BLEED, cell);
      grid.style.transform = `translate3d(${offsetX}px, ${offsetY}px, 0)`;
    }
    zoom.set(Math.round(next.k * 100));
  };

  /** Fits the overview when legible, then prioritizes the explicitly expanded branch. */
  const fit = (target: CanvasFrame, glide: boolean) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    fitted.current = target;
    following.current = true;
    apply(resolveCanvasFit(target, viewport.getBoundingClientRect()), glide);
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
    if (movingNode.current) return;
    if (event.ctrlKey || event.metaKey) {
      zoomAt(Math.exp(-event.deltaY * 0.0048), event.clientX, event.clientY);
      return;
    }
    following.current = false;
    const current = camera.current;
    apply({ ...current, x: current.x - event.deltaX, y: current.y - event.deltaY });
  });
  const onResize = useEffectEvent(() => {
    // A glide already under way (the inspector opening) keeps gliding to the resized fit.
    if (following.current && fitted.current !== null) {
      fit(fitted.current, glideTimer.current !== null);
    }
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

  const pinchFrom = (ids: readonly [number, number], origin: Camera): Pinch | null => {
    const a = pointers.current.get(ids[0]);
    const b = pointers.current.get(ids[1]);
    if (!a || !b) return null;
    return {
      ids,
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
      origin,
    };
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || pointers.current.size >= 2) return;
    if ((event.target as Element).closest("[data-canvas-interactive]")) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    event.currentTarget.setPointerCapture(event.pointerId);
    const first = drag.current;
    if (first === null) {
      drag.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        origin: camera.current,
        moved: false,
      };
      return;
    }
    // A second finger turns the drag into a pinch; lifting either ends it without a click.
    first.moved = true;
    following.current = false;
    pinch.current = pinchFrom([first.pointerId, event.pointerId], camera.current);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const pinching = pinch.current;
    if (pinching !== null) {
      const now = pinchFrom(pinching.ids, pinching.origin);
      const viewport = viewportRef.current;
      if (now === null || !viewport) return;
      const rect = viewport.getBoundingClientRect();
      const { origin } = pinching;
      const k = clamp(origin.k * (now.distance / pinching.distance), MIN_ZOOM, MAX_ZOOM);
      const worldX = (pinching.midX - rect.left - origin.x) / origin.k;
      const worldY = (pinching.midY - rect.top - origin.y) / origin.k;
      apply({ k, x: now.midX - rect.left - worldX * k, y: now.midY - rect.top - worldY * k });
      return;
    }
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
    if (!pointers.current.delete(event.pointerId)) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (pinch.current !== null) {
      pinch.current = null;
      // The finger left on the glass stays inert until it lifts, so the view does not jump.
      drag.current = null;
      delete event.currentTarget.dataset.dragging;
      return;
    }
    const active = drag.current;
    if (active === null || active.pointerId !== event.pointerId) return;
    drag.current = null;
    delete event.currentTarget.dataset.dragging;
    if (!active.moved && !cancelled) options.onBackgroundClick();
  };

  const displayedCamera = () => {
    const world = worldRef.current;
    if (!world || glideTimer.current === null) return camera.current;
    const transform = new DOMMatrixReadOnly(getComputedStyle(world).transform);
    return { x: transform.e, y: transform.f, k: transform.a };
  };

  return {
    viewportRef,
    worldRef,
    /** Render `<div ref={gridRef} data-canvas-grid aria-hidden />` first inside the viewport. */
    gridRef,
    /** Read it with `useCanvasZoomPercent`, or render `CanvasZoomReadout` from CanvasScene. */
    zoom,
    screenTransform: () => {
      const rect = viewportRef.current?.getBoundingClientRect();
      const { x, y, k } = displayedCamera();
      return { x: x + (rect?.left ?? 0), y: y + (rect?.top ?? 0), k };
    },
    beginNodeDrag: () => {
      if (pointers.current.size > 0) return false;
      following.current = false;
      movingNode.current = true;
      if (glideTimer.current !== null) apply(displayedCamera());
      return true;
    },
    endNodeDrag: () => {
      movingNode.current = false;
    },
    /** Fits the scene unless the user has moved the camera since the last fit; `force` fits anyway. */
    frame: (target: CanvasFrame, mode: { readonly force: boolean; readonly glide: boolean }) => {
      if (!movingNode.current && (mode.force || following.current)) fit(target, mode.glide);
    },
    zoomBy: (factor: number) => {
      if (!movingNode.current) zoomAt(factor, undefined, undefined, true);
    },
    /** Glides a world point to the middle of the free area, zooming in to a legible scale. */
    centerOn: (point: { readonly x: number; readonly y: number }) => {
      const viewport = viewportRef.current;
      if (!viewport || movingNode.current) return;
      const rect = viewport.getBoundingClientRect();
      const k = clamp(Math.max(camera.current.k, CENTER_MIN_ZOOM), MIN_ZOOM, MAX_ZOOM);
      const availableHeight = Math.max(120, rect.height - FIT_PADDING.top - FIT_PADDING.bottom);
      following.current = false;
      apply(
        {
          k,
          x: rect.width / 2 - point.x * k,
          y: FIT_PADDING.top + availableHeight / 2 - point.y * k,
        },
        true,
      );
    },
    viewportHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => endDrag(event, false),
      onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => endDrag(event, true),
      onLostPointerCapture: (event: ReactPointerEvent<HTMLDivElement>) => endDrag(event, true),
    },
  };
}
