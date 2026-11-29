import type { ProviderDriverKind } from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { BotIcon, ChevronDownIcon, ChevronUpIcon, GlobeIcon, WorkflowIcon } from "lucide-react";
import type { CSSProperties } from "react";

import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "~/providerInstances";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { Button } from "../ui/button";
import { canvasDomId } from "./canvasSignals";
import {
  isLiveCanvasState,
  summarizeDescendants,
  type CanvasAgentState,
  type CanvasGraph,
  type CanvasLayout,
  type CanvasNode,
} from "./orchestrationGraph.logic";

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

function AgentNode({
  nodeKey,
  scene,
}: {
  readonly nodeKey: string;
  readonly scene: CanvasSceneModel;
}) {
  const gt = useGT();
  const m = useMessages();
  const node = scene.graph.nodes.get(nodeKey)!;
  const placement = scene.layout.nodes.get(nodeKey)!;
  const domId = canvasDomId(nodeKey);
  const focused = nodeKey === scene.focusKey;
  const isRoot = node.parentKey === null;
  const hasChildren = (scene.graph.children.get(nodeKey)?.length ?? 0) > 0;
  const hidden = placement.collapsed ? summarizeDescendants(scene.graph, nodeKey) : null;
  const { modelLabel } = canvasNodeProvider(node, scene.entries);
  const stateLabel = m(CANVAS_STATE_LABELS[node.state]);
  const active = node.state === "working" || node.state === "connecting";
  const needsUser = node.state === "approval" || node.state === "input";

  return (
    <div
      data-canvas-node={domId}
      data-kind={node.kind}
      data-state={node.state}
      data-focus={focused}
      data-selected={nodeKey === scene.selectedKey}
    >
      <button
        type="button"
        data-canvas-glyph={domId}
        data-canvas-interactive
        className="flex items-center justify-center text-foreground"
        aria-pressed={nodeKey === scene.selectedKey}
        aria-label={gt("{title}, {status}", { title: node.title, status: stateLabel })}
        onClick={() => scene.onSelect(nodeKey)}
        onDoubleClick={isRoot && !focused ? () => scene.onFocus(nodeKey) : undefined}
      >
        {focused ? <span data-canvas-voice-halo aria-hidden /> : null}
        <CanvasNodeIdentity node={node} entries={scene.entries} large={focused} />
        {node.kind === "remote" ? (
          <GlobeIcon
            aria-hidden
            className="absolute -bottom-0.5 -left-0.5 size-3.5 rounded-full bg-background text-muted-foreground"
          />
        ) : null}
        {active ? (
          <span
            aria-hidden
            className="absolute top-0 right-0 size-2 rounded-full bg-info motion-safe:animate-status-pulse"
          />
        ) : needsUser ? (
          <span aria-hidden className="absolute top-0 right-0 size-2 rounded-full bg-warning" />
        ) : null}
      </button>
      {hasChildren ? (
        <span data-canvas-fold>
          <Button
            data-canvas-interactive
            size="micro"
            variant="outline"
            aria-expanded={!placement.collapsed}
            aria-label={
              placement.collapsed
                ? gt("Expand the agents under {title}", { title: node.title })
                : gt("Collapse the agents under {title}", { title: node.title })
            }
            onClick={() => scene.onToggleFold(nodeKey, !placement.collapsed)}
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
      ) : null}
      <div data-canvas-label data-above={placement.labelAbove}>
        <div className="mx-auto flex w-fit max-w-full flex-col items-center rounded-md px-1.5 py-0.5 text-center">
          <span
            className={cn(
              "max-w-full truncate font-medium text-foreground",
              focused ? "text-sm" : "text-xs",
            )}
          >
            {node.title}
          </span>
          <span className="flex max-w-full items-center gap-1 text-2xs text-muted-foreground">
            {modelLabel ? <span className="truncate">{modelLabel}</span> : null}
            {modelLabel ? <span aria-hidden>·</span> : null}
            <span
              className={cn(
                "shrink-0",
                isLiveCanvasState(node.state) || node.state === "failed" || node.state === "done"
                  ? CANVAS_STATE_TEXT_CLASS[node.state]
                  : undefined,
              )}
            >
              {stateLabel}
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}

/** One node with its hierarchy nested inside, so a child keeps to its parent as either moves. */
export function CanvasBranch({
  nodeKey,
  scene,
}: {
  readonly nodeKey: string;
  readonly scene: CanvasSceneModel;
}) {
  const placement = scene.layout.nodes.get(nodeKey);
  const node = scene.graph.nodes.get(nodeKey);
  if (!placement || !node) return null;
  const children = placement.collapsed ? [] : (scene.graph.children.get(nodeKey) ?? []);
  const body = (
    <>
      {children.map((child) => (
        <CanvasBranch key={child} nodeKey={child} scene={scene} />
      ))}
      <AgentNode nodeKey={nodeKey} scene={scene} />
    </>
  );
  if (placement.spoke === null) {
    return (
      <div
        data-canvas-tree
        style={{ "--x": `${placement.x}px`, "--y": `${placement.y}px` } as CSSProperties}
      >
        {body}
      </div>
    );
  }
  return (
    <div
      data-canvas-branch={canvasDomId(nodeKey)}
      data-live={node.state === "working" || node.state === "connecting"}
      data-attention={node.state === "approval" || node.state === "input"}
      style={
        {
          "--angle": `${placement.spoke.angle}deg`,
          "--radius": `${placement.spoke.length}px`,
        } as CSSProperties
      }
    >
      <div data-canvas-spoke aria-hidden />
      <div data-canvas-anchor>{body}</div>
    </div>
  );
}
