import type { CanvasSignal } from "./orchestrationGraph.logic";

/** Node keys hold a NUL separator, which selectors cannot match, so the DOM carries this form. */
export function canvasDomId(key: string): string {
  return key.replaceAll("\u0000", "|");
}

type SignalTone = "delegate" | "return" | "failed" | "attention" | "command" | "tick";

function motionAllowed(): boolean {
  return (
    document.visibilityState === "visible" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function find(root: HTMLElement, attribute: string, key: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[${attribute}="${CSS.escape(canvasDomId(key))}"]`);
}

function ripple(root: HTMLElement, key: string, tone: SignalTone, delay = 0) {
  const glyph = find(root, "data-canvas-glyph", key);
  if (!glyph) return;
  const ring = document.createElement("span");
  ring.dataset.canvasRipple = tone;
  glyph.append(ring);
  const subtle = tone === "tick";
  const animation = ring.animate(
    [
      { transform: "scale(1)", opacity: subtle ? 0.4 : 0.75 },
      { transform: `scale(${subtle ? 1.42 : 2.1})`, opacity: 0 },
    ],
    { duration: subtle ? 760 : 980, delay, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
  );
  animation.onfinish = animation.oncancel = () => ring.remove();
}

/** Sends one light along the spoke of `childKey`, toward the child or back to its parent. */
function travel(
  root: HTMLElement,
  childKey: string,
  direction: "out" | "back",
  tone: SignalTone,
): number {
  const branch = find(root, "data-canvas-branch", childKey);
  if (!branch) return 0;
  const length = Number.parseFloat(branch.style.getPropertyValue("--radius"));
  if (!Number.isFinite(length) || length <= 0) return 0;
  const near = 34;
  const far = Math.max(near + 20, length - 26);
  const [from, to] = direction === "out" ? [near, far] : [far + 38, near + 38];
  const flip = direction === "out" ? "" : " scaleX(-1)";
  const duration = Math.min(1400, Math.max(620, 380 + length * 1.7));
  const pulse = document.createElement("span");
  pulse.dataset.canvasPulse = tone;
  branch.append(pulse);
  const animation = pulse.animate(
    [
      { transform: `translateX(${from}px)${flip}`, opacity: 0 },
      { opacity: 1, offset: 0.14 },
      { opacity: 1, offset: 0.82 },
      { transform: `translateX(${to}px)${flip}`, opacity: 0 },
    ],
    { duration, easing: "cubic-bezier(0.45, 0, 0.2, 1)" },
  );
  animation.onfinish = animation.oncancel = () => pulse.remove();
  return duration;
}

/**
 * Plays execution events as light. A signal whose node is folded away lands on the nearest
 * visible ancestor as a ripple, so collapsed work still shows that something happened.
 */
export function playCanvasSignals(
  root: HTMLElement,
  signals: ReadonlyArray<CanvasSignal>,
  visibleKey: (key: string) => string | null,
) {
  if (signals.length === 0 || !motionAllowed()) return;
  for (const signal of signals) {
    if (signal.type === "delegate" || signal.type === "return") {
      const child = signal.type === "delegate" ? signal.to : signal.from;
      const parent = signal.type === "delegate" ? signal.from : signal.to;
      const tone: SignalTone =
        signal.type === "delegate" ? "delegate" : signal.failed ? "failed" : "return";
      if (visibleKey(child) !== child) {
        const stand = visibleKey(child);
        if (stand !== null) ripple(root, stand, tone);
        continue;
      }
      const arrival = travel(root, child, signal.type === "delegate" ? "out" : "back", tone);
      ripple(root, signal.type === "delegate" ? child : parent, tone, arrival * 0.86);
      continue;
    }
    const target = visibleKey(signal.key);
    if (target === null) continue;
    if (signal.type === "settle") ripple(root, target, signal.failed ? "failed" : "return");
    else if (signal.type === "activate") ripple(root, target, "delegate");
    else ripple(root, target, signal.type);
  }
}

const TICK_INTERVAL_MS = 1500;

/**
 * Ripples a working node when its agent produced something, at most once per interval. Returns
 * the function to call with each batch of thread update times.
 */
export function createActivityTicker(root: () => HTMLElement | null) {
  const seen = new Map<string, string>();
  const lastTick = new Map<string, number>();
  let primed = false;
  return (updates: Iterable<readonly [key: string, updatedAt: string]>) => {
    const container = root();
    const now = performance.now();
    for (const [key, updatedAt] of updates) {
      const previous = seen.get(key);
      seen.set(key, updatedAt);
      if (!primed || previous === undefined || previous === updatedAt || container === null) {
        continue;
      }
      if (now - (lastTick.get(key) ?? -Infinity) < TICK_INTERVAL_MS || !motionAllowed()) continue;
      const node = find(container, "data-canvas-node", key);
      if (node?.dataset.state !== "working") continue;
      lastTick.set(key, now);
      ripple(container, key, "tick");
    }
    primed = true;
  };
}
