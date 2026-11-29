import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isListedThreadLineage,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";

export type CanvasAgentState =
  | "working"
  | "connecting"
  | "waiting"
  | "approval"
  | "input"
  | "failed"
  | "done"
  | "stopped"
  | "idle";

/** How a node relates to the agent that drives it. */
export type CanvasNodeKind = "orchestrator" | "delegate" | "subagent" | "workflow" | "remote";

export type CanvasThreadShell = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "projectId"
  | "title"
  | "providerInstanceId"
  | "modelSelection"
  | "lineage"
  | "delegatedFrom"
  | "latestRun"
  | "runtime"
  | "blockedOnThreadWait"
  | "latestUserMessageAt"
  | "latestUserAuthoredMessageAt"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingBackgroundTasks"
  | "createdAt"
  | "updatedAt"
  | "archivedAt"
  | "settledOverride"
  | "deletedAt"
> & { readonly source: Pick<OrchestrationV2ThreadShell, "creationSource"> };

export type CanvasSubagentRecord = Pick<
  OrchestrationV2Subagent,
  | "id"
  | "origin"
  | "driver"
  | "providerInstanceId"
  | "childThreadId"
  | "remoteChild"
  | "prompt"
  | "title"
  | "model"
  | "executedModel"
  | "status"
  | "progress"
  | "workflow"
  | "result"
  | "startedAt"
  | "updatedAt"
>;

export interface CanvasNode {
  readonly key: string;
  readonly parentKey: string | null;
  readonly kind: CanvasNodeKind;
  readonly environmentId: EnvironmentId;
  /** Null for work that has no thread of its own, such as a workflow member without a transcript. */
  readonly threadRef: ScopedThreadRef | null;
  readonly title: string;
  readonly state: CanvasAgentState;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly driver: ProviderDriverKind | null;
  readonly model: string | null;
  readonly task: string | null;
  readonly result: string | null;
  readonly progress: string | null;
  /** Changes when any user-role message reaches the thread, including one from its parent agent. */
  readonly messageMark: string | null;
  /** Changes only when the user sends the thread a message. */
  readonly commandMark: string | null;
  readonly order: string;
  readonly updatedAt: string;
}

export interface CanvasGraph {
  readonly nodes: ReadonlyMap<string, CanvasNode>;
  readonly children: ReadonlyMap<string, ReadonlyArray<string>>;
  /** Roots on the canvas, in a stable order that does not follow activity. */
  readonly roots: ReadonlyArray<string>;
  /** Every root in play, most recently commanded first. */
  readonly roster: ReadonlyArray<string>;
}

const LIVE_STATES: ReadonlySet<CanvasAgentState> = new Set([
  "working",
  "connecting",
  "waiting",
  "approval",
  "input",
]);
const ACTIVE_STATES: ReadonlySet<CanvasAgentState> = new Set(["working", "connecting"]);

export function isLiveCanvasState(state: CanvasAgentState): boolean {
  return LIVE_STATES.has(state);
}

function canvasShellState(
  shell: Pick<
    CanvasThreadShell,
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "runtime"
    | "blockedOnThreadWait"
    | "pendingBackgroundTasks"
    | "latestRun"
  >,
): CanvasAgentState {
  if (shell.hasPendingApprovals) return "approval";
  if (shell.hasPendingUserInput) return "input";
  const status = shell.runtime?.status;
  if (status === "running") return shell.blockedOnThreadWait === true ? "waiting" : "working";
  if (status === "waiting") return "working";
  if (status === "preparing" || status === "starting" || status === "queued") return "connecting";
  if (backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks)) return "waiting";
  switch (shell.latestRun?.status) {
    case "failed":
      return "failed";
    case "completed":
      return "done";
    case "interrupted":
    case "cancelled":
      return "stopped";
    default:
      return "idle";
  }
}

function recordState(status: CanvasSubagentRecord["status"]): CanvasAgentState {
  switch (status) {
    case "running":
      return "working";
    case "pending":
      return "connecting";
    case "waiting":
      return "waiting";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "stopped";
    case "idle":
      return "idle";
  }
}

function shellKey(shell: Pick<CanvasThreadShell, "environmentId" | "id">): string {
  return threadKey({ environmentId: shell.environmentId, threadId: shell.id });
}

function recencyOf(shell: CanvasThreadShell): string {
  return shell.latestUserAuthoredMessageAt ?? shell.latestUserMessageAt ?? shell.createdAt;
}

function promptTitle(prompt: string): string {
  const line = prompt.trim().split("\n", 1)[0] ?? "";
  return line.length > 72 ? `${line.slice(0, 71).trimEnd()}…` : line;
}

interface ShellIndex {
  readonly byKey: ReadonlyMap<string, CanvasThreadShell>;
  readonly childrenOf: ReadonlyMap<string, ReadonlyArray<CanvasThreadShell>>;
  readonly parentOf: (shell: CanvasThreadShell) => string | null;
}

function indexShells(shells: ReadonlyArray<CanvasThreadShell>): ShellIndex {
  const byKey = new Map<string, CanvasThreadShell>();
  for (const shell of shells) {
    if (shell.deletedAt !== null || shell.lineage.sideChat === true) continue;
    byKey.set(shellKey(shell), shell);
  }
  const parentOf = (shell: CanvasThreadShell): string | null => {
    if (shell.delegatedFrom) {
      const remoteParent = threadKey(shell.delegatedFrom);
      if (byKey.has(remoteParent)) return remoteParent;
    }
    if (
      shell.lineage.relationshipToParent === "subagent" &&
      shell.lineage.parentThreadId !== null
    ) {
      return threadKey({
        environmentId: shell.environmentId,
        threadId: shell.lineage.parentThreadId,
      });
    }
    return null;
  };
  const childrenOf = new Map<string, CanvasThreadShell[]>();
  for (const shell of byKey.values()) {
    const parent = parentOf(shell);
    if (parent === null) continue;
    const siblings = childrenOf.get(parent);
    if (siblings) siblings.push(shell);
    else childrenOf.set(parent, [shell]);
  }
  return { byKey, childrenOf, parentOf };
}

function shellNode(
  shell: CanvasThreadShell,
  parentKey: string | null,
  kind: CanvasNodeKind,
): CanvasNode {
  return {
    key: shellKey(shell),
    parentKey,
    kind,
    environmentId: shell.environmentId,
    threadRef: { environmentId: shell.environmentId, threadId: shell.id },
    title: shell.title,
    state: canvasShellState(shell),
    providerInstanceId: shell.runtime?.providerInstanceId ?? shell.modelSelection.instanceId,
    driver: null,
    model: shell.modelSelection.model,
    task: null,
    result: null,
    progress: null,
    messageMark: shell.latestUserMessageAt,
    commandMark: shell.latestUserAuthoredMessageAt ?? null,
    order: shell.createdAt,
    updatedAt: shell.updatedAt,
  };
}

function childKind(shell: CanvasThreadShell): CanvasNodeKind {
  if (shell.delegatedFrom) return "remote";
  return shell.source.creationSource === "provider" ? "subagent" : "delegate";
}

function collectHierarchy(
  index: ShellIndex,
  root: CanvasThreadShell,
  nodes: Map<string, CanvasNode>,
) {
  const visited = new Set<string>([shellKey(root)]);
  const walk = (parent: CanvasThreadShell) => {
    for (const child of index.childrenOf.get(shellKey(parent)) ?? []) {
      const key = shellKey(child);
      if (visited.has(key)) continue;
      visited.add(key);
      nodes.set(key, shellNode(child, shellKey(parent), childKind(child)));
      walk(child);
    }
  };
  walk(root);
}

function isProjectRoot(index: ShellIndex, shell: CanvasThreadShell, project: ScopedProjectRef) {
  return (
    shell.environmentId === project.environmentId &&
    shell.projectId === project.projectId &&
    shell.archivedAt === null &&
    isListedThreadLineage(shell.lineage) &&
    index.parentOf(shell) === null
  );
}

function mergeFocusRecords(
  nodes: Map<string, CanvasNode>,
  root: CanvasThreadShell,
  records: ReadonlyArray<CanvasSubagentRecord>,
) {
  const rootKey = shellKey(root);
  const environmentId = root.environmentId;
  for (const record of records) {
    const state = recordState(record.status);
    const childRef: ScopedThreadRef | null =
      record.childThreadId !== null
        ? { environmentId, threadId: record.childThreadId }
        : record.remoteChild
          ? {
              environmentId: record.remoteChild.environmentId,
              threadId: record.remoteChild.threadId,
            }
          : null;
    const key =
      childRef !== null ? threadKey(childRef) : `task\u0000${environmentId}\u0000${record.id}`;
    const existing = nodes.get(key);
    const model = record.executedModel ?? record.model;
    const coordinator: CanvasNode = existing
      ? {
          ...existing,
          parentKey: rootKey,
          kind: record.workflow ? "workflow" : existing.kind,
          // A provider's own subagent thread has no runs, so only its record knows how it ended.
          state: isLiveCanvasState(existing.state) ? existing.state : state,
          driver: record.driver,
          task: record.prompt,
          result: record.result,
          progress: record.progress ?? null,
        }
      : {
          key,
          parentKey: rootKey,
          kind: record.workflow
            ? "workflow"
            : record.remoteChild
              ? "remote"
              : record.origin === "provider_native"
                ? "subagent"
                : "delegate",
          environmentId: childRef?.environmentId ?? environmentId,
          threadRef: childRef,
          title: record.title?.trim() || promptTitle(record.prompt),
          state,
          providerInstanceId: record.providerInstanceId,
          driver: record.driver,
          model,
          task: record.prompt,
          result: record.result,
          progress: record.progress ?? null,
          messageMark: null,
          commandMark: null,
          order: DateTime.formatIso(record.startedAt ?? record.updatedAt),
          updatedAt: DateTime.formatIso(record.updatedAt),
        };
    nodes.set(key, coordinator);
    for (const agent of record.workflow?.agents ?? []) {
      const agentRef: ScopedThreadRef | null =
        agent.childThreadId === undefined ? null : { environmentId, threadId: agent.childThreadId };
      const agentKey = agentRef !== null ? threadKey(agentRef) : `${key}\u0000agent:${agent.index}`;
      const open = agent.state === "queued" || agent.state === "running";
      const agentState: CanvasAgentState =
        open && !isLiveCanvasState(coordinator.state)
          ? coordinator.state
          : agent.state === "queued"
            ? "connecting"
            : agent.state === "running"
              ? "working"
              : agent.state === "completed"
                ? "done"
                : "failed";
      const known = nodes.get(agentKey);
      nodes.set(agentKey, {
        key: agentKey,
        parentKey: key,
        kind: "subagent",
        environmentId,
        threadRef: agentRef,
        title: agent.label,
        state: known?.state ?? agentState,
        providerInstanceId: known?.providerInstanceId ?? record.providerInstanceId,
        driver: record.driver,
        model: agent.model ?? known?.model ?? null,
        task: agent.prompt ?? null,
        result: agent.result ?? null,
        progress: agent.phaseTitle ?? null,
        messageMark: known?.messageMark ?? null,
        commandMark: null,
        order: String(agent.index).padStart(6, "0"),
        updatedAt: known?.updatedAt ?? coordinator.updatedAt,
      });
    }
  }
}

/** Finished agents kept beside each parent; a long thread's older work stays in the thread. */
const CANVAS_MAX_SETTLED_CHILDREN = 8;

/** Keeps every live branch and each parent's most recently finished agents, and drops the rest. */
function pruneSettledWork(nodes: Map<string, CanvasNode>) {
  const childrenOf = new Map<string, CanvasNode[]>();
  for (const node of nodes.values()) {
    if (node.parentKey === null) continue;
    const siblings = childrenOf.get(node.parentKey);
    if (siblings) siblings.push(node);
    else childrenOf.set(node.parentKey, [node]);
  }
  const liveBranch = new Map<string, boolean>();
  const isLiveBranch = (node: CanvasNode): boolean => {
    const known = liveBranch.get(node.key);
    if (known !== undefined) return known;
    liveBranch.set(node.key, false);
    const live =
      isLiveCanvasState(node.state) || (childrenOf.get(node.key) ?? []).some(isLiveBranch);
    liveBranch.set(node.key, live);
    return live;
  };
  const drop = (node: CanvasNode) => {
    if (!nodes.delete(node.key)) return;
    for (const child of childrenOf.get(node.key) ?? []) drop(child);
  };
  for (const siblings of childrenOf.values()) {
    const settled = siblings
      .filter((node) => !isLiveBranch(node))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.key.localeCompare(b.key));
    for (const node of settled.slice(CANVAS_MAX_SETTLED_CHILDREN)) drop(node);
  }
}

/**
 * The project the user last sent a request in. Agent activity does not move it, so the canvas
 * never switches projects under someone watching it.
 */
export function selectDefaultCanvasProject<
  Project extends { readonly environmentId: EnvironmentId; readonly id: string },
>(projects: ReadonlyArray<Project>, shells: ReadonlyArray<CanvasThreadShell>): Project | null {
  let latest: { readonly project: Project; readonly at: string } | null = null;
  for (const shell of shells) {
    const at = shell.latestUserAuthoredMessageAt ?? shell.latestUserMessageAt;
    if (at === null || shell.archivedAt !== null || !isListedThreadLineage(shell.lineage)) continue;
    if (latest !== null && at <= latest.at) continue;
    const project = projects.find(
      (candidate) =>
        candidate.environmentId === shell.environmentId && candidate.id === shell.projectId,
    );
    if (project) latest = { project, at };
  }
  return latest?.project ?? projects[0] ?? null;
}

const CANVAS_MAX_SATELLITES = 8;

export function buildCanvasGraph(input: {
  readonly shells: ReadonlyArray<CanvasThreadShell>;
  readonly project: ScopedProjectRef;
  readonly focusKey: string | null;
  /** Subagent records of the focused root's thread detail, once it has loaded. */
  readonly focusRecords: ReadonlyArray<CanvasSubagentRecord> | null;
}): CanvasGraph {
  const index = indexShells(input.shells);
  const nodes = new Map<string, CanvasNode>();
  const inPlay: Array<{ shell: CanvasThreadShell; live: boolean }> = [];

  for (const shell of index.byKey.values()) {
    if (!isProjectRoot(index, shell, input.project)) continue;
    const root = shellNode(shell, null, "orchestrator");
    const hierarchy = new Map<string, CanvasNode>();
    collectHierarchy(index, shell, hierarchy);
    const live =
      isLiveCanvasState(root.state) ||
      [...hierarchy.values()].some((node) => isLiveCanvasState(node.state));
    if (shell.settledOverride === "settled" && !live && root.key !== input.focusKey) continue;
    inPlay.push({ shell, live });
    nodes.set(root.key, root);
    for (const [key, node] of hierarchy) nodes.set(key, node);
  }

  const byRecency = [...inPlay].sort(
    (a, b) =>
      recencyOf(b.shell).localeCompare(recencyOf(a.shell)) ||
      shellKey(a.shell).localeCompare(shellKey(b.shell)),
  );
  const roster = byRecency.map(({ shell }) => shellKey(shell));
  const focusKey =
    input.focusKey !== null && roster.includes(input.focusKey)
      ? input.focusKey
      : (roster[0] ?? null);

  const satellites = byRecency
    .filter(({ shell }) => shellKey(shell) !== focusKey)
    .sort((a, b) => Number(b.live) - Number(a.live))
    .slice(0, CANVAS_MAX_SATELLITES);
  const shown = new Set(satellites.map(({ shell }) => shellKey(shell)));
  if (focusKey !== null) shown.add(focusKey);

  const focusShell = focusKey === null ? undefined : index.byKey.get(focusKey);
  if (focusShell && input.focusRecords !== null) {
    mergeFocusRecords(nodes, focusShell, input.focusRecords);
  }

  pruneSettledWork(nodes);

  const reachable = new Map<string, CanvasNode>();
  const children = new Map<string, string[]>();
  const pending = [...nodes.values()].sort(
    (a, b) => a.order.localeCompare(b.order) || a.key.localeCompare(b.key),
  );
  const rootOf = (node: CanvasNode): string | null => {
    let current = node;
    for (let depth = 0; depth < 32; depth += 1) {
      if (current.parentKey === null) return current.key;
      const parent = nodes.get(current.parentKey);
      if (!parent) return null;
      current = parent;
    }
    return null;
  };
  for (const node of pending) {
    const root = rootOf(node);
    if (root === null || !shown.has(root)) continue;
    reachable.set(node.key, node);
    if (node.parentKey === null) continue;
    const siblings = children.get(node.parentKey);
    if (siblings) siblings.push(node.key);
    else children.set(node.parentKey, [node.key]);
  }

  const roots = inPlay
    .filter(({ shell }) => shown.has(shellKey(shell)))
    .sort(
      (a, b) =>
        a.shell.createdAt.localeCompare(b.shell.createdAt) ||
        shellKey(a.shell).localeCompare(shellKey(b.shell)),
    )
    .map(({ shell }) => shellKey(shell));

  return { nodes: reachable, children, roots, roster };
}

export interface CanvasHiddenSummary {
  readonly count: number;
  readonly live: boolean;
  readonly needsAttention: boolean;
}

/** What a collapsed node stands in for. */
export function summarizeDescendants(graph: CanvasGraph, key: string): CanvasHiddenSummary {
  let count = 0;
  let live = false;
  let needsAttention = false;
  const stack = [...(graph.children.get(key) ?? [])];
  while (stack.length > 0) {
    const current = stack.pop()!;
    const node = graph.nodes.get(current);
    if (!node) continue;
    count += 1;
    live ||= ACTIVE_STATES.has(node.state);
    needsAttention ||= node.state === "approval" || node.state === "input";
    stack.push(...(graph.children.get(current) ?? []));
  }
  return { count, live, needsAttention };
}

/** Roots other than the focused one start collapsed; `overrides` holds what the user toggled. */
export function resolveCollapsedKeys(
  graph: CanvasGraph,
  focusKey: string | null,
  overrides: ReadonlyMap<string, boolean>,
): ReadonlySet<string> {
  const collapsed = new Set<string>();
  for (const key of graph.nodes.keys()) {
    if ((graph.children.get(key)?.length ?? 0) === 0) continue;
    const isSatelliteRoot = graph.nodes.get(key)?.parentKey === null && key !== focusKey;
    if (overrides.get(key) ?? isSatelliteRoot) collapsed.add(key);
  }
  return collapsed;
}

const TAU = Math.PI * 2;
/** Arc length one leaf needs so neighbouring labels never touch. */
const FOOTPRINT = 164;
const MIN_RADIUS = 200;
const RING_GAP = 176;
const MAX_UNIT = 1.05;
const SPREAD = 1.3;
const TREE_GAP = 140;
const LONE_EXTENT = 110;
/**
 * Children fan out below their root and never close the circle, so a root's label sits above it
 * in the gap, clear of every spoke.
 */
const FAN_CENTER = Math.PI / 2;
const FAN_ARC = (TAU * 5) / 6;

export interface CanvasLayoutNode {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly depth: number;
  /** Polar offset from the parent node, in degrees and pixels; null for a root. */
  readonly spoke: { readonly angle: number; readonly length: number } | null;
  readonly collapsed: boolean;
  readonly labelAbove: boolean;
}

export interface CanvasBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface CanvasLayout {
  readonly nodes: ReadonlyMap<string, CanvasLayoutNode>;
  readonly bounds: CanvasBounds;
  readonly focusBounds: CanvasBounds;
}

interface TreeLayout {
  readonly points: Map<string, { x: number; y: number; depth: number }>;
  readonly extent: number;
}

function layoutTree(
  graph: CanvasGraph,
  rootKey: string,
  collapsed: ReadonlySet<string>,
): TreeLayout {
  const visibleChildren = (key: string) =>
    collapsed.has(key) ? [] : (graph.children.get(key) ?? []);
  const leafCounts = new Map<string, number>();
  const leaves = (key: string): number => {
    const known = leafCounts.get(key);
    if (known !== undefined) return known;
    const kids = visibleChildren(key);
    const count = kids.length === 0 ? 1 : kids.reduce((sum, kid) => sum + leaves(kid), 0);
    leafCounts.set(key, count);
    return count;
  };

  const points: TreeLayout["points"] = new Map([[rootKey, { x: 0, y: 0, depth: 0 }]]);
  if (visibleChildren(rootKey).length === 0) return { points, extent: LONE_EXTENT };

  const unit = Math.min(MAX_UNIT, FAN_ARC / leaves(rootKey));
  const firstRing = Math.max(MIN_RADIUS, FOOTPRINT / unit);
  let maxDepth = 1;
  const place = (key: string, depth: number, center: number, parentUnit: number) => {
    const kids = visibleChildren(key);
    if (kids.length === 0) return;
    const radius = firstRing + depth * RING_GAP;
    const childUnit =
      depth === 0 ? parentUnit : Math.min(parentUnit, (SPREAD * FOOTPRINT) / radius);
    let cursor = center - (leaves(key) * childUnit) / 2;
    for (const kid of kids) {
      const width = leaves(kid) * childUnit;
      const angle = cursor + width / 2;
      cursor += width;
      points.set(kid, {
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius,
        depth: depth + 1,
      });
      maxDepth = Math.max(maxDepth, depth + 1);
      place(kid, depth + 1, angle, childUnit);
    }
  };
  place(rootKey, 0, FAN_CENTER, unit);
  return { points, extent: firstRing + (maxDepth - 1) * RING_GAP + FOOTPRINT * 0.75 };
}

/** Puts the angle seam above a node, in the fan's gap, so a moving spoke turns the short way. */
function spokeAngle(dx: number, dy: number): number {
  const degrees = (Math.atan2(dy, dx) * 180) / Math.PI;
  return degrees <= -90 ? degrees + 360 : degrees;
}

export const CANVAS_NODE_BOX = { halfWidth: 78, above: 74, below: 78 } as const;

function boundsOf(points: Iterable<{ readonly x: number; readonly y: number }>): CanvasBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x - CANVAS_NODE_BOX.halfWidth);
    maxX = Math.max(maxX, point.x + CANVAS_NODE_BOX.halfWidth);
    minY = Math.min(minY, point.y - CANVAS_NODE_BOX.above);
    maxY = Math.max(maxY, point.y + CANVAS_NODE_BOX.below);
  }
  return Number.isFinite(minX)
    ? { minX, minY, maxX, maxY }
    : { minX: -LONE_EXTENT, minY: -LONE_EXTENT, maxX: LONE_EXTENT, maxY: LONE_EXTENT };
}

/**
 * Places the focused tree at the origin and the other roots on a ring around it. Positions depend
 * only on the shape of the graph, never on status, so a node holds still while its agent works.
 */
export function layoutCanvasGraph(
  graph: CanvasGraph,
  options: { readonly focusKey: string | null; readonly collapsed: ReadonlySet<string> },
): CanvasLayout {
  const focusKey =
    options.focusKey !== null && graph.roots.includes(options.focusKey)
      ? options.focusKey
      : (graph.roots[0] ?? null);
  const trees = new Map(
    graph.roots.map((root) => [root, layoutTree(graph, root, options.collapsed)] as const),
  );
  const satellites = graph.roots.filter((root) => root !== focusKey);
  const origins = new Map<string, { x: number; y: number }>();
  if (focusKey !== null) origins.set(focusKey, { x: 0, y: 0 });

  if (satellites.length > 0) {
    const focusExtent = focusKey === null ? 0 : trees.get(focusKey)!.extent;
    const widths = satellites.map((root) => trees.get(root)!.extent * 2 + TREE_GAP);
    const circumference = widths.reduce((sum, width) => sum + width, 0);
    const largest = Math.max(...satellites.map((root) => trees.get(root)!.extent));
    const distance = Math.max(focusExtent + largest + TREE_GAP, circumference / TAU);
    let cursor = -Math.PI * (widths[0]! / circumference);
    satellites.forEach((root, position) => {
      const share = (widths[position]! / circumference) * TAU;
      const angle = cursor + share / 2;
      cursor += share;
      origins.set(root, { x: Math.cos(angle) * distance, y: Math.sin(angle) * distance });
    });
  }

  const nodes = new Map<string, CanvasLayoutNode>();
  const focusPoints: Array<{ x: number; y: number }> = [];
  for (const [root, tree] of trees) {
    const origin = origins.get(root)!;
    for (const [key, point] of tree.points) {
      const node = graph.nodes.get(key)!;
      const parent = node.parentKey === null ? undefined : tree.points.get(node.parentKey);
      const collapsed = options.collapsed.has(key);
      const absolute = { x: origin.x + point.x, y: origin.y + point.y };
      if (root === focusKey) focusPoints.push(absolute);
      nodes.set(key, {
        key,
        ...absolute,
        depth: point.depth,
        spoke: parent
          ? {
              angle: spokeAngle(point.x - parent.x, point.y - parent.y),
              length: Math.hypot(point.x - parent.x, point.y - parent.y),
            }
          : null,
        collapsed,
        labelAbove: point.depth === 0 && !collapsed && (graph.children.get(key)?.length ?? 0) > 0,
      });
    }
  }
  return { nodes, bounds: boundsOf(nodes.values()), focusBounds: boundsOf(focusPoints) };
}

export type CanvasSignal =
  /** Work or a message travelled from a parent agent to its child. */
  | { readonly type: "delegate"; readonly from: string; readonly to: string }
  /** A child's result travelled back to its parent. */
  | {
      readonly type: "return";
      readonly from: string;
      readonly to: string;
      readonly failed: boolean;
    }
  /** The user's request reached a root. */
  | { readonly type: "command"; readonly key: string }
  | { readonly type: "activate"; readonly key: string }
  | { readonly type: "attention"; readonly key: string }
  | { readonly type: "settle"; readonly key: string; readonly failed: boolean };

/**
 * The execution events between two snapshots of one view. Every animation the canvas plays comes
 * from this list, so a first snapshot (`previous` null) plays nothing.
 */
export function diffCanvasSignals(
  previous: CanvasGraph | null,
  next: CanvasGraph,
): ReadonlyArray<CanvasSignal> {
  if (previous === null) return [];
  const signals: CanvasSignal[] = [];
  for (const node of next.nodes.values()) {
    const before = previous.nodes.get(node.key);
    const parentKey = node.parentKey;
    if (before === undefined) {
      if (parentKey !== null && previous.nodes.has(parentKey) && ACTIVE_STATES.has(node.state)) {
        signals.push({ type: "delegate", from: parentKey, to: node.key });
      }
      continue;
    }
    // A thread's first message is its spawn, which the node's arrival already signalled.
    const messaged =
      node.messageMark !== null &&
      before.messageMark !== null &&
      node.messageMark !== before.messageMark;
    if (parentKey === null) {
      if (node.commandMark !== null && node.commandMark !== before.commandMark) {
        signals.push({ type: "command", key: node.key });
      }
    } else if (messaged && node.commandMark === before.commandMark) {
      signals.push({ type: "delegate", from: parentKey, to: node.key });
    }
    if (node.state === before.state) continue;
    const wasLive = isLiveCanvasState(before.state);
    if (ACTIVE_STATES.has(node.state) && !ACTIVE_STATES.has(before.state)) {
      if (before.state !== "waiting") signals.push({ type: "activate", key: node.key });
    } else if (node.state === "approval" || node.state === "input") {
      signals.push({ type: "attention", key: node.key });
    } else if (node.state === "failed" || (wasLive && !isLiveCanvasState(node.state))) {
      const failed = node.state === "failed";
      signals.push(
        parentKey === null
          ? { type: "settle", key: node.key, failed }
          : { type: "return", from: node.key, to: parentKey, failed },
      );
    }
  }
  return signals;
}
