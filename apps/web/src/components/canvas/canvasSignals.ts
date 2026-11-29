import type { CanvasSignal } from "./orchestrationGraph.logic";

/** Node keys hold a NUL separator, which selectors cannot match, so the DOM carries this form. */
export function canvasDomId(key: string): string {
  return key.replaceAll("\u0000", "|");
}

type SignalTone = "spawn" | "return" | "failed" | "attention" | "command" | "message" | "stopped";

const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";
const EASE_TRAVEL = "cubic-bezier(0.45, 0, 0.2, 1)";

function motionAllowed(): boolean {
  return (
    document.visibilityState === "visible" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function find(root: HTMLElement, attribute: string, key: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[${attribute}="${CSS.escape(canvasDomId(key))}"]`);
}

function discardOnEnd(element: HTMLElement, animation: Animation) {
  animation.onfinish = animation.oncancel = () => element.remove();
}

function ripple(root: HTMLElement, key: string, tone: SignalTone, delay = 0) {
  const glyph = find(root, "data-canvas-glyph", key);
  if (!glyph) return;
  const ring = document.createElement("span");
  ring.dataset.canvasRipple = tone;
  glyph.append(ring);
  // A stop is not news: it fades where it stands instead of spreading outward.
  const keyframes =
    tone === "stopped"
      ? [{ opacity: 0.7 }, { opacity: 0 }]
      : [
          { transform: "scale(1)", opacity: 0.75 },
          { transform: "scale(2.1)", opacity: 0 },
        ];
  discardOnEnd(
    ring,
    ring.animate(keyframes, { duration: tone === "stopped" ? 900 : 980, delay, easing: EASE_OUT }),
  );
}

interface Spoke {
  readonly branch: HTMLElement;
  readonly length: number;
  readonly angle: number;
}

function spokeOf(root: HTMLElement, childKey: string): Spoke | null {
  const branch = find(root, "data-canvas-branch", childKey);
  if (!branch) return null;
  const length = Number.parseFloat(branch.style.getPropertyValue("--radius"));
  const angle = Number.parseFloat(branch.style.getPropertyValue("--angle"));
  if (!Number.isFinite(length) || length <= 0 || !Number.isFinite(angle)) return null;
  return { branch, length, angle };
}

/** Grows a new branch out of its parent, spoke first and then the node. Returns the spoke's time. */
function grow({ branch, length, angle }: Spoke): number {
  const spoke = branch.querySelector<HTMLElement>(":scope > [data-canvas-spoke]");
  const anchor = branch.querySelector<HTMLElement>(":scope > [data-canvas-anchor]");
  const spokeMs = Math.min(560, Math.max(280, 200 + length * 1.1));
  spoke?.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], {
    duration: spokeMs,
    easing: "cubic-bezier(0.33, 0, 0.2, 1)",
  });
  const place = `translateX(${length}px) rotate(${-angle}deg)`;
  anchor?.animate(
    [
      { transform: `${place} scale(0.35)`, opacity: 0 },
      { transform: `${place} scale(1)`, opacity: 1 },
    ],
    { duration: 420, delay: spokeMs * 0.75, easing: EASE_OUT, fill: "backwards" },
  );
  return spokeMs;
}

const CHIP_WORDS = 5;
const CHIP_CHARS = 36;

function firstWords(text: string | null): string | null {
  const line = text
    ?.split("\n")
    .map((entry) => entry.replace(/^[\s#>*\-•]+/, "").trim())
    .find((entry) => entry.length > 0);
  if (!line) return null;
  const words = line.split(/\s+/);
  const short = words.slice(0, CHIP_WORDS).join(" ");
  const clipped = short.length > CHIP_CHARS ? short.slice(0, CHIP_CHARS).trimEnd() : short;
  return clipped.length < line.length ? `${clipped}…` : clipped;
}

/**
 * Sends one light along the spoke of a child, out toward it or back to its parent, optionally
 * carrying the first words of its payload. Returns when the light reaches the far node.
 */
function travel(
  { branch, length, angle }: Spoke,
  direction: "out" | "back",
  tone: SignalTone,
  delay: number,
  payload: string | null,
): number {
  const near = 34;
  const far = Math.max(near + 20, length - 26);
  const [head, tail] = direction === "out" ? [near, far] : [far, near];
  // The pulse is a tail behind its head; drawn backwards it is mirrored, so its box shifts by its width.
  const [from, to] = direction === "out" ? [head, tail] : [head + 38, tail + 38];
  const flip = direction === "out" ? "" : " scaleX(-1)";
  const duration = Math.min(1400, Math.max(620, 380 + length * 1.7));
  const pulse = document.createElement("span");
  pulse.dataset.canvasPulse = tone;
  branch.append(pulse);
  discardOnEnd(
    pulse,
    pulse.animate(
      [
        { transform: `translateX(${from}px)${flip}`, opacity: 0 },
        { opacity: 1, offset: 0.14 },
        { opacity: 1, offset: 0.82 },
        { transform: `translateX(${to}px)${flip}`, opacity: 0 },
      ],
      { duration, delay, easing: EASE_TRAVEL },
    ),
  );
  const words = firstWords(payload);
  if (words !== null) {
    const chip = document.createElement("span");
    chip.dataset.canvasChip = tone;
    chip.textContent = words;
    branch.append(chip);
    // Counter-rotated so the words stay level whatever the spoke's angle.
    const at = (x: number) => `translateX(${x}px) rotate(${-angle}deg) translate(-50%, -165%)`;
    discardOnEnd(
      chip,
      chip.animate(
        [
          { transform: at(head), opacity: 0 },
          { opacity: 1, offset: 0.16 },
          { opacity: 1, offset: 0.72 },
          { transform: at(tail), opacity: 0 },
        ],
        { duration, delay, easing: EASE_TRAVEL },
      ),
    );
  }
  return delay + duration * 0.86;
}

/**
 * Plays a light along a child's spoke and lands it on `landing`. A child folded out of view
 * ripples the nearest visible ancestor instead, so collapsed work still shows that it happened.
 */
function along(
  root: HTMLElement,
  visibleKey: (key: string) => string | null,
  child: string,
  direction: "out" | "back",
  tone: SignalTone,
  payload: string | null,
  landing: string,
) {
  const stand = visibleKey(child);
  if (stand !== child) {
    if (stand !== null) ripple(root, stand, tone);
    return;
  }
  const spoke = spokeOf(root, child);
  const target = visibleKey(landing);
  if (spoke === null) {
    if (target !== null) ripple(root, target, tone);
    return;
  }
  const arrival = travel(spoke, direction, tone, 0, payload);
  if (target !== null) ripple(root, target, tone, arrival);
}

/** Plays execution events between two committed graphs as one-shot animations. */
export function playCanvasSignals(
  root: HTMLElement,
  signals: ReadonlyArray<CanvasSignal>,
  visibleKey: (key: string) => string | null,
) {
  if (signals.length === 0 || !motionAllowed()) return;
  for (const signal of signals) {
    switch (signal.type) {
      case "spawn": {
        const stand = visibleKey(signal.to);
        if (stand !== signal.to) {
          if (stand !== null) ripple(root, stand, "spawn");
          break;
        }
        const spoke = spokeOf(root, signal.to);
        if (spoke === null) {
          ripple(root, signal.to, "spawn");
          break;
        }
        const arrival = travel(spoke, "out", "spawn", grow(spoke), signal.task);
        ripple(root, signal.to, "spawn", arrival);
        break;
      }
      case "return":
        along(
          root,
          visibleKey,
          signal.from,
          "back",
          signal.failed ? "failed" : "return",
          signal.result,
          signal.to,
        );
        break;
      case "report":
        along(root, visibleKey, signal.from, "back", "message", null, signal.to);
        break;
      case "send":
        along(root, visibleKey, signal.to, "out", "message", null, signal.to);
        break;
      case "settle": {
        const target = visibleKey(signal.key);
        if (target === null) break;
        const tone: SignalTone =
          signal.tone === "done" ? "return" : signal.tone === "failed" ? "failed" : "stopped";
        ripple(root, target, tone);
        break;
      }
      case "command":
      case "activate":
      case "attention": {
        const target = visibleKey(signal.key);
        if (target === null) break;
        ripple(root, target, signal.type === "attention" ? "attention" : "command");
        break;
      }
    }
  }
}

const METER_MIN_STEP_MS = 250;
/** The opacity an unlit segment rests at; it matches `[data-canvas-meter] > span` in the CSS. */
const METER_REST_OPACITY = 0.18;
const meterSteps = new WeakMap<HTMLElement, { readonly index: number; readonly at: number }>();

/**
 * Lights the next segment of a node's work meter for one real step of its agent. Steps closer
 * than a quarter second share a segment, so a burst of items never queues a backlog of light.
 */
export function stepWorkMeter(meter: HTMLElement | null) {
  if (meter === null || !motionAllowed()) return;
  const segments = meter.children;
  if (segments.length === 0) return;
  const now = performance.now();
  const last = meterSteps.get(meter);
  if (last !== undefined && now - last.at < METER_MIN_STEP_MS) return;
  const index = last === undefined ? 0 : (last.index + 1) % segments.length;
  meterSteps.set(meter, { index, at: now });
  const segment = segments[index];
  if (!(segment instanceof HTMLElement)) return;
  segment.animate([{ opacity: 1 }, { opacity: METER_REST_OPACITY }], {
    duration: 2000,
    easing: "cubic-bezier(0.25, 0.6, 0.3, 1)",
  });
}
