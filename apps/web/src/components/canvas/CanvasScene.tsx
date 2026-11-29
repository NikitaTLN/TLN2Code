import { minuteTick, toServerClock } from "@t3tools/client-runtime/clock";
import type { EnvironmentId, ProviderDriverKind } from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  GlobeIcon,
  HistoryIcon,
  SquareIcon,
  TriangleAlertIcon,
  WorkflowIcon,
} from "lucide-react";
import {
  createContext,
  use,
  useEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";

import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { useThreadShell } from "~/state/entities";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { canvasDomId, stepWorkMeter } from "./canvasSignals";
import {
  canvasSpoke,
  isLiveCanvasState,
  summarizeDescendants,
  type CanvasAgentState,
  type CanvasGraph,
  type CanvasLayout,
  type CanvasLayoutNode,
  type CanvasNode,
  type CanvasPoint,
} from "./orchestrationGraph.logic";
import {
  useCanvasZoomPercent,
  type CanvasZoomStore,
  type useCanvasCamera,
} from "./useCanvasCamera";
import { useCanvasNodeDrag, type CanvasNodeDrag } from "./useCanvasNodeDrag";

export const CANVAS_STATE_LABELS: Record<CanvasAgentState, string> = {
  working: msg("Working"),
  connecting: msg("Connecting"),
  waiting: msg("Waiting"),
  approval: msg("Needs approval"),
  input: msg("Needs input"),
  failed: msg("Failed"),
  done: msg("Done", { $context: "status of an agent that finished its work" }),
  stopped: msg("Stopped"),
  idle: msg("Idle", { $context: "status of an agent that is not working" }),
};

export const CANVAS_STATE_TEXT_CLASS: Record<CanvasAgentState, string> = {
  working: "text-info-foreground",
  connecting: "text-info-foreground",
  waiting: "text-muted-foreground",
  approval: "text-warning-foreground",
  input: "text-warning-foreground",
  failed: "text-error-foreground",
  done: "text-success-foreground",
  stopped: "text-muted-foreground",
  idle: "text-muted-foreground",
};

export type CanvasProviderEntries = ReadonlyMap<string, ReadonlyMap<string, ProviderInstanceEntry>>;

export function canvasNodeProvider(node: CanvasNode, entries: CanvasProviderEntries) {
  const entry =
    node.providerInstanceId === null
      ? undefined
      : entries.get(node.environmentId)?.get(node.providerInstanceId);
  const driverKind: ProviderDriverKind | null = entry?.driverKind ?? node.driver;
  const model = entry?.models.find((candidate) => candidate.slug === node.model);
  return {
    entry,
    driverKind,
    modelLabel: model ? getTriggerDisplayModelName(model, driverKind) : node.model,
  };
}

export function CanvasNodeIdentity({
  node,
  entries,
  large = false,
}: {
  readonly node: CanvasNode;
  readonly entries: CanvasProviderEntries;
  readonly large?: boolean;
}) {
  const { entry, driverKind } = canvasNodeProvider(node, entries);
  const iconClassName = large ? "size-7" : "size-5";
  if (node.kind === "earlier") return <HistoryIcon aria-hidden className="size-4" />;
  if (node.kind === "workflow") return <WorkflowIcon aria-hidden className={iconClassName} />;
  if (driverKind === null) return <BotIcon aria-hidden className={iconClassName} />;
  return (
    <ProviderInstanceIcon
      driverKind={driverKind}
      displayName={entry?.displayName ?? driverKind}
      accentColor={entry?.accentColor}
      acpRegistryAgentId={entry?.acpRegistryAgentId}
      acpRegistryIconUrl={entry?.acpRegistryIconUrl}
      showBadge={false}
      iconClassName={iconClassName}
      indicatorBackground="var(--canvas-surface)"
    />
  );
}

/** What the focused orchestrator shows while the user dictates to it. */
export interface CanvasVoiceCue {
  readonly recording: boolean;
  readonly preview: string | null;
}

/**
 * Provide it around the scene. Only the focused node's halo and caption read it, so a new
 * partial transcript renders those two and not the canvas.
 */
export const CanvasVoiceContext = createContext<CanvasVoiceCue | null>(null);

export interface CanvasSceneModel {
  readonly graph: CanvasGraph;
  readonly layout: CanvasLayout;
  readonly focusKey: string | null;
  readonly selectedKey: string | null;
  readonly entries: CanvasProviderEntries;
  readonly onSelect: (key: string) => void;
  readonly onFocus: (key: string) => void;
  readonly onToggleFold: (key: string, collapsed: boolean) => void;
}

export function CanvasZoomReadout({ zoom }: { readonly zoom: CanvasZoomStore }) {
  const gt = useGT();
  const percent = useCanvasZoomPercent(zoom);
  return (
    <span className="w-10 text-center text-xs text-muted-foreground tabular-nums">
      {gt("{percent}%", { percent })}
    </span>
  );
}

const METER_SEGMENTS = Array.from({ length: 12 }, (_, index) => index);

function isActiveState(state: CanvasAgentState): boolean {
  return state === "working" || state === "connecting";
}

function firstLine(text: string | null | undefined): string | null {
  if (!text) return null;
  for (const line of text.split("\n")) {
    const plain = line.replace(/^[\s#>*\-•]+/, "").trim();
    if (plain.length > 0) return plain;
  }
  return null;
}

function compactDuration(ms: number, m: MessageResolver): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return m(msg("<1m", { $context: "elapsed time under a minute" }));
  if (minutes < 60) return m(msg("{minutes}m", { minutes, $context: "elapsed time, minutes" }));
  return m(
    msg("{hours}h {minutes}m", {
      hours: Math.floor(minutes / 60),
      minutes: String(minutes % 60).padStart(2, "0"),
      $context: "elapsed time, hours and minutes",
    }),
  );
}

/** Writes the time since `since` into the element on the shared minute tick, without rendering. */
function elapsedSince(since: string, environmentId: EnvironmentId, m: MessageResolver) {
  const start = Date.parse(since);
  return (element: HTMLElement | null) => {
    if (!element || !Number.isFinite(start)) return;
    const write = () => {
      const text = compactDuration(toServerClock(environmentId, Date.now()) - start, m);
      if (element.textContent !== text) element.textContent = text;
    };
    write();
    return minuteTick.subscribe(write);
  };
}

function NodeTime({ node }: { readonly node: CanvasNode }) {
  const m = useMessages();
  if (isActiveState(node.state) && node.startedAt !== null) {
    return (
      <>
        <span aria-hidden>·</span>
        <span
          className="shrink-0 tabular-nums"
          ref={elapsedSince(node.startedAt, node.environmentId, m)}
        />
      </>
    );
  }
  if (node.state !== "done" || node.startedAt === null || node.completedAt === null) return null;
  const duration = Date.parse(node.completedAt) - Date.parse(node.startedAt);
  if (!Number.isFinite(duration)) return null;
  return (
    <>
      <span aria-hidden>·</span>
      <span className="shrink-0 tabular-nums">{compactDuration(duration, m)}</span>
    </>
  );
}

function nowLine(node: CanvasNode, spoken: string | null, m: MessageResolver): string | null {
  switch (node.state) {
    case "working":
    case "connecting":
    case "waiting":
      return firstLine(node.progress) ?? spoken;
    case "done":
      return firstLine(node.result) ?? spoken;
    case "failed":
      return firstLine(node.error) ?? firstLine(node.result);
    case "approval":
      return m(msg("Waiting for your approval"));
    case "input":
      return m(msg("Asked a question"));
    case "stopped":
    case "idle":
      return null;
  }
}

/**
 * The rows that follow the agent as it works. This is the only place the canvas reads a live
 * (streaming) shell, so a streamed step renders one label instead of the whole canvas.
 */
function NodeLiveRows({
  node,
  modelLabel,
  meterRef,
}: {
  readonly node: CanvasNode;
  readonly modelLabel: string | null;
  readonly meterRef: RefObject<HTMLSpanElement | null>;
}) {
  const m = useMessages();
  const shell = useThreadShell(node.threadRef);
  const active = isActiveState(node.state);
  const itemCount = shell?.itemCount ?? null;
  const seenItems = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lights the work meter as a one-shot DOM animation for each real step the agent takes
  useEffect(() => {
    const previous = seenItems.current;
    seenItems.current = itemCount;
    if (!active || previous === null || itemCount === null || itemCount <= previous) return;
    stepWorkMeter(meterRef.current);
  }, [active, itemCount, meterRef]);

  const latest = shell?.source.latestVisibleMessage ?? null;
  const spoken = latest?.role === "assistant" ? firstLine(latest.text) : null;
  const now = nowLine(node, spoken, m);
  const tinted = isLiveCanvasState(node.state) || node.state === "failed" || node.state === "done";
  return (
    <>
      <span className="flex max-w-full items-center gap-1 text-2xs text-muted-foreground">
        {modelLabel ? <span className="truncate">{modelLabel}</span> : null}
        {modelLabel ? <span aria-hidden>·</span> : null}
        <span className={cn("shrink-0", tinted ? CANVAS_STATE_TEXT_CLASS[node.state] : undefined)}>
          {m(CANVAS_STATE_LABELS[node.state])}
        </span>
        <NodeTime node={node} />
      </span>
      {now !== null ? (
        <span className="max-w-full truncate text-2xs text-foreground/72">{now}</span>
      ) : null}
    </>
  );
}

function StateBadge({ state }: { readonly state: CanvasAgentState }) {
  const Icon =
    state === "done"
      ? CheckIcon
      : state === "failed"
        ? TriangleAlertIcon
        : state === "stopped"
          ? SquareIcon
          : null;
  if (Icon === null) return null;
  return (
    <span data-canvas-badge aria-hidden>
      <Icon className={cn("size-2.5", state === "stopped" && "fill-current")} strokeWidth={3} />
    </span>
  );
}

function VoiceHalo() {
  const voice = use(CanvasVoiceContext);
  return (
    <span
      data-canvas-voice-halo
      data-voice={voice?.recording ? "recording" : undefined}
      aria-hidden
    />
  );
}

function VoiceCaption() {
  const voice = use(CanvasVoiceContext);
  if (!voice?.recording || !voice.preview) return null;
  return (
    <span className="line-clamp-3 max-w-full pt-0.5 text-xs text-info-foreground italic">
      {voice.preview}
    </span>
  );
}

const LABEL_ALIGN: Record<CanvasLayoutNode["label"], string> = {
  below: "mx-auto items-center text-center",
  above: "mx-auto items-center text-center",
  left: "ml-auto items-end text-right",
  right: "mr-auto items-start text-left",
};

function FoldControl({
  nodeKey,
  title,
  collapsed,
  scene,
}: {
  readonly nodeKey: string;
  readonly title: string;
  readonly collapsed: boolean;
  readonly scene: CanvasSceneModel;
}) {
  const gt = useGT();
  const hidden = collapsed ? summarizeDescendants(scene.graph, nodeKey) : null;
  return (
    <span data-canvas-fold data-expanded={!collapsed} className="shrink-0">
      <Button
        data-canvas-interactive
        size={hidden ? "micro" : "icon-micro"}
        variant="ghost-muted"
        aria-expanded={!collapsed}
        aria-label={
          collapsed
            ? gt("Expand the agents under {title}", { title })
            : gt("Collapse the agents under {title}", { title })
        }
        onClick={() => scene.onToggleFold(nodeKey, !collapsed)}
      >
        {hidden ? (
          <>
            <span
              className={cn(
                "tabular-nums",
                hidden.needsAttention
                  ? "text-warning-foreground"
                  : hidden.live
                    ? "text-info-foreground"
                    : undefined,
              )}
            >
              {hidden.count}
            </span>
            <ChevronDownIcon aria-hidden />
          </>
        ) : (
          <ChevronUpIcon aria-hidden />
        )}
      </Button>
    </span>
  );
}

function AgentNode({
  nodeKey,
  scene,
  tilt,
}: {
  readonly nodeKey: string;
  readonly scene: CanvasSceneModel;
  readonly tilt: number | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const meterRef = useRef<HTMLSpanElement>(null);
  const node = scene.graph.nodes.get(nodeKey)!;
  const placement = scene.layout.nodes.get(nodeKey)!;
  const domId = canvasDomId(nodeKey);
  const focused = nodeKey === scene.focusKey;
  const selected = nodeKey === scene.selectedKey;
  const isRoot = node.parentKey === null;
  const hasChildren = (scene.graph.children.get(nodeKey)?.length ?? 0) > 0;
  const { modelLabel } = canvasNodeProvider(node, scene.entries);
  const active = isActiveState(node.state);
  const needsUser = node.state === "approval" || node.state === "input";
  const draggable = node.threadRef !== null;

  return (
    <div
      data-canvas-node={domId}
      data-canvas-drag-key={draggable ? nodeKey : undefined}
      data-canvas-moving={tilt !== null ? "" : undefined}
      data-kind={node.kind}
      data-state={node.state}
      data-focus={focused}
      data-selected={selected}
      style={tilt === null ? undefined : ({ "--drag-tilt": `${tilt}deg` } as CSSProperties)}
    >
      <button
        type="button"
        data-canvas-glyph={domId}
        data-canvas-drag-handle={draggable ? "" : undefined}
        data-canvas-interactive
        className="flex items-center justify-center text-foreground"
        aria-pressed={selected}
        aria-label={gt("{title}, {status}", {
          title: node.title,
          status: m(CANVAS_STATE_LABELS[node.state]),
        })}
        onClick={() => scene.onSelect(nodeKey)}
        onDoubleClick={isRoot && !focused ? () => scene.onFocus(nodeKey) : undefined}
        onDragStart={(event) => event.preventDefault()}
      >
        {focused ? <VoiceHalo /> : null}
        {active ? (
          <span ref={meterRef} data-canvas-meter aria-hidden>
            {METER_SEGMENTS.map((index) => (
              <span key={index} style={{ "--i": index } as CSSProperties} />
            ))}
          </span>
        ) : null}
        <CanvasNodeIdentity node={node} entries={scene.entries} large={focused} />
        {node.kind === "remote" ? (
          <GlobeIcon
            aria-hidden
            className="absolute -bottom-0.5 -left-0.5 size-3.5 rounded-full bg-background text-muted-foreground"
          />
        ) : null}
        {active ? (
          <span aria-hidden className="absolute top-0 right-0 size-2 rounded-full bg-info" />
        ) : needsUser ? (
          <span aria-hidden className="absolute top-0 right-0 size-2 rounded-full bg-warning" />
        ) : null}
        <StateBadge state={node.state} />
      </button>
      <div data-canvas-label data-label={placement.label}>
        <div
          className={cn(
            "flex w-fit max-w-full flex-col rounded-md px-1.5 py-0.5",
            LABEL_ALIGN[placement.label],
          )}
        >
          <span className="flex max-w-full items-start gap-0.5">
            <SharedTooltipTrigger
              label={node.title}
              render={
                <span
                  data-canvas-title
                  data-canvas-drag-handle={draggable ? "" : undefined}
                  className={cn(
                    "line-clamp-2 min-w-0 font-medium wrap-break-word text-foreground",
                    focused ? "text-sm" : "text-xs",
                  )}
                />
              }
            >
              {node.title}
            </SharedTooltipTrigger>
            {hasChildren ? (
              <FoldControl
                nodeKey={nodeKey}
                title={node.title}
                collapsed={placement.collapsed}
                scene={scene}
              />
            ) : null}
          </span>
          <NodeLiveRows node={node} modelLabel={modelLabel} meterRef={meterRef} />
          {focused ? <VoiceCaption /> : null}
        </div>
      </div>
    </div>
  );
}

/** Finished agents from before the root's current request, folded into one node. */
function EarlierWorkNode({
  nodeKey,
  scene,
}: {
  readonly nodeKey: string;
  readonly scene: CanvasSceneModel;
}) {
  const gt = useGT();
  const node = scene.graph.nodes.get(nodeKey)!;
  const placement = scene.layout.nodes.get(nodeKey)!;
  const domId = canvasDomId(nodeKey);
  const count = node.hiddenCount ?? scene.graph.children.get(nodeKey)?.length ?? 0;
  const { collapsed } = placement;
  const toggle = () => scene.onToggleFold(nodeKey, !collapsed);
  return (
    <div
      data-canvas-node={domId}
      data-kind={node.kind}
      data-state={node.state}
      data-focus={false}
      data-selected={false}
    >
      <button
        type="button"
        data-canvas-glyph={domId}
        data-canvas-interactive
        className="flex items-center justify-center"
        aria-expanded={!collapsed}
        aria-label={
          collapsed
            ? gt("Show {count} earlier agents", { count })
            : gt("Hide {count} earlier agents", { count })
        }
        onClick={toggle}
      >
        <HistoryIcon aria-hidden className="size-4" />
      </button>
      <div data-canvas-label data-label={placement.label}>
        <div
          className={cn(
            "flex w-fit max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground",
            LABEL_ALIGN[placement.label],
          )}
        >
          <span className="truncate">{gt("Earlier work · {count}", { count })}</span>
          {collapsed ? (
            <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
          ) : (
            <ChevronUpIcon aria-hidden className="size-3 shrink-0" />
          )}
        </div>
      </div>
    </div>
  );
}

/** One node with its hierarchy nested inside, so a child keeps to its parent as either moves. */
function CanvasBranch({
  nodeKey,
  scene,
  drag,
}: {
  readonly nodeKey: string;
  readonly scene: CanvasSceneModel;
  readonly drag: CanvasNodeDrag | null;
}) {
  const placement = scene.layout.nodes.get(nodeKey);
  const node = scene.graph.nodes.get(nodeKey);
  if (!placement || !node) return null;
  const children = placement.collapsed ? [] : (scene.graph.children.get(nodeKey) ?? []);
  const moved = drag?.key === nodeKey;
  const parentMoved = drag?.key === node.parentKey;
  const point = moved ? drag.point : placement;
  const parent =
    node.parentKey === null
      ? undefined
      : parentMoved
        ? drag.point
        : scene.layout.nodes.get(node.parentKey);
  const spoke =
    (moved || parentMoved) && parent !== undefined ? canvasSpoke(parent, point) : placement.spoke;
  const body = (
    <>
      {children.map((child) => (
        <CanvasBranch key={child} nodeKey={child} scene={scene} drag={drag} />
      ))}
      {node.kind === "earlier" ? (
        <EarlierWorkNode nodeKey={nodeKey} scene={scene} />
      ) : (
        <AgentNode nodeKey={nodeKey} scene={scene} tilt={moved ? drag.tilt : null} />
      )}
    </>
  );
  if (spoke === null) {
    return (
      <div
        data-canvas-tree
        data-canvas-repositioning={moved ? "" : undefined}
        style={{ "--x": `${point.x}px`, "--y": `${point.y}px` } as CSSProperties}
      >
        {body}
      </div>
    );
  }
  return (
    <div
      data-canvas-branch={canvasDomId(nodeKey)}
      data-canvas-repositioning={moved || parentMoved ? "" : undefined}
      data-kind={node.kind}
      data-live={isActiveState(node.state)}
      data-attention={node.state === "approval" || node.state === "input"}
      style={
        {
          "--angle": `${spoke.angle}deg`,
          "--radius": `${spoke.length}px`,
        } as CSSProperties
      }
    >
      <div data-canvas-spoke aria-hidden />
      <div data-canvas-anchor>{body}</div>
    </div>
  );
}

export function CanvasViewport({
  camera: { viewportRef, gridRef, worldRef, ...camera },
  scene,
  onNodeMove,
  children,
}: {
  readonly camera: ReturnType<typeof useCanvasCamera>;
  readonly scene: CanvasSceneModel;
  readonly onNodeMove: (key: string, position: CanvasPoint) => void;
  readonly children?: ReactNode;
}) {
  const { drag, handlers } = useCanvasNodeDrag(camera, scene.layout, onNodeMove);
  return (
    <div
      ref={viewportRef}
      data-canvas-viewport
      data-canvas-node-dragging={drag !== null ? "" : undefined}
      className="size-full"
      {...handlers}
    >
      <div ref={gridRef} data-canvas-grid aria-hidden />
      <div ref={worldRef} data-canvas-world>
        {scene.graph.roots.map((root) => (
          <CanvasBranch key={root} nodeKey={root} scene={scene} drag={drag} />
        ))}
      </div>
      {children}
    </div>
  );
}
