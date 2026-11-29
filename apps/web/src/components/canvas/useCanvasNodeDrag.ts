import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import type { CanvasLayout, CanvasPoint } from "./orchestrationGraph.logic";
import type { useCanvasCamera } from "./useCanvasCamera";

const DRAG_SLOP = 4;

export interface CanvasNodeDrag {
  readonly key: string;
  readonly point: CanvasPoint;
  readonly tilt: number;
}

interface Press {
  readonly pointerId: number;
  readonly key: string;
  readonly start: CanvasPoint;
  readonly offset: CanvasPoint;
  last: CanvasPoint | null;
}

type ViewportPointerEvent = ReactPointerEvent<HTMLDivElement>;

export function useCanvasNodeDrag(
  camera: Pick<
    ReturnType<typeof useCanvasCamera>,
    "screenTransform" | "beginNodeDrag" | "endNodeDrag" | "viewportHandlers"
  >,
  layout: CanvasLayout,
  onMove: (key: string, position: CanvasPoint) => void,
) {
  const press = useRef<Press | null>(null);
  const [drag, setDrag] = useState<CanvasNodeDrag | null>(null);

  const positionAt = (screen: CanvasPoint, offset: CanvasPoint): CanvasPoint => {
    const { x, y, k } = camera.screenTransform();
    return { x: (screen.x - x) / k - offset.x, y: (screen.y - y) / k - offset.y };
  };

  function onPointerDown(event: ViewportPointerEvent) {
    if (press.current !== null) return;
    const handle = (event.target as Element).closest("[data-canvas-drag-handle]");
    const node = handle?.closest("[data-canvas-node]");
    const key = node?.getAttribute("data-canvas-drag-key");
    if (!node || key == null) {
      camera.viewportHandlers.onPointerDown(event);
      return;
    }
    if (event.button !== 0 || !event.isPrimary) return;
    const start = { x: event.clientX, y: event.clientY };
    const { x, y } = node.getBoundingClientRect();
    const { k } = camera.screenTransform();
    press.current = {
      pointerId: event.pointerId,
      key,
      start,
      offset: { x: (start.x - x) / k, y: (start.y - y) / k },
      last: null,
    };
  }

  function onPointerMove(event: ViewportPointerEvent) {
    const active = press.current;
    if (active === null) {
      camera.viewportHandlers.onPointerMove(event);
      return;
    }
    if (active.pointerId !== event.pointerId) return;
    const screen = { x: event.clientX, y: event.clientY };
    if (active.last === null) {
      if (Math.hypot(screen.x - active.start.x, screen.y - active.start.y) < DRAG_SLOP) return;
      if (!layout.nodes.has(active.key) || !camera.beginNodeDrag()) {
        press.current = null;
        return;
      }
      // Capturing on the viewport routes the release click away from the card's button.
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const last = active.last ?? active.start;
    active.last = screen;
    const lean = (screen.x - last.x) * 0.36 + (screen.y - last.y) * 0.13;
    setDrag({
      key: active.key,
      point: positionAt(screen, active.offset),
      tilt: Math.max(-3.5, Math.min(3.5, lean)),
    });
  }

  function finish(event: ViewportPointerEvent, cancelled: boolean) {
    const active = press.current;
    if (active === null || active.pointerId !== event.pointerId) return false;
    press.current = null;
    if (active.last === null) return true;
    camera.endNodeDrag();
    if (!cancelled && layout.nodes.has(active.key)) {
      onMove(active.key, positionAt({ x: event.clientX, y: event.clientY }, active.offset));
    }
    setDrag(null);
    return true;
  }

  return {
    drag,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (event: ViewportPointerEvent) => {
        if (!finish(event, false)) camera.viewportHandlers.onPointerUp(event);
      },
      onPointerCancel: (event: ViewportPointerEvent) => {
        if (!finish(event, true)) camera.viewportHandlers.onPointerCancel(event);
      },
      onLostPointerCapture: (event: ViewportPointerEvent) => {
        if (event.target !== event.currentTarget) return;
        if (!finish(event, true)) camera.viewportHandlers.onLostPointerCapture(event);
      },
      onPointerLeave: (event: ViewportPointerEvent) => {
        if (press.current?.last === null) finish(event, true);
      },
    },
  };
}
