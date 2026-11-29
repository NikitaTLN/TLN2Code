import { threadKey } from "@t3tools/client-runtime/state/entities";
import type {
  EnvironmentThreadShell,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/shell";
import {
  isListedThreadLineage,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ScopedProjectRef,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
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

/** How a node relates to the agent that drives it; `earlier` folds a parent's finished work. */
export type CanvasNodeKind =
  | "orchestrator"
  | "delegate"
  | "subagent"
  | "workflow"
  | "remote"
  | "earlier";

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
  | "completedAt"
  | "updatedAt"
>;

/** The focused root's loaded structure. */
export interface CanvasFocusStructure {
  readonly subagents: ReadonlyArray<CanvasSubagentRecord>;
  readonly messages: ReadonlyArray<{
    readonly id: string;
    readonly role: string;
    readonly senderThreadId?: ThreadId | undefined;
    readonly linkedSender?: ScopedThreadRef | undefined;
  }>;
  readonly visibleTurnItems: ReadonlyArray<{ readonly item: ThreadStructureTurnItem }>;
}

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
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly error: string | null;
  /** Only on an `earlier` stub: how many finished agents it holds. */
  readonly hiddenCount?: number;
}

export interface CanvasMessage {
  readonly id: string;
  readonly type: "report" | "send";
  readonly from: string;
  readonly to: string;
}

export interface CanvasGraph {
  readonly nodes: ReadonlyMap<string, CanvasNode>;
  readonly children: ReadonlyMap<string, ReadonlyArray<string>>;
  /** Roots on the canvas, in a stable order that does not follow activity. */
  readonly roots: ReadonlyArray<string>;
  /** Every root in play, most recently commanded first. */
  readonly roster: ReadonlyArray<string>;
  /**
   * Every root in play, shown or not. A root's state here includes its hierarchy: an approval or
   * question below it, or work below a root that has itself settled.
   */
  readonly rosterNodes: ReadonlyMap<string, CanvasNode>;
  readonly inspectorNodes: ReadonlyMap<string, CanvasNode>;
  /** Recorded messages between the focused root and its children. */
  readonly messages: ReadonlyArray<CanvasMessage>;
  /** The root the canvas centres on: the requested one when it is in play, else the latest. */
  readonly focusKey: string | null;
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

function needsUser(state: CanvasAgentState): boolean {
  return state === "approval" || state === "input";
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

function requestAt(shell: CanvasThreadShell): string | null {
  return shell.latestUserAuthoredMessageAt ?? shell.latestUserMessageAt;
}

function recencyOf(shell: CanvasThreadShell): string {
  return requestAt(shell) ?? shell.createdAt;
}

function promptTitle(prompt: string): string {
  const line = prompt.trim().split("\n", 1)[0] ?? "";
  return line.length > 72 ? `${line.slice(0, 71).trimEnd()}…` : line;
}

function firstLine(text: string | null): string | null {
  if (text === null) return null;
  const line = promptTitle(text);
  return line.length > 0 ? line : null;
}

const isoOrNull = (value: DateTime.Utc | null) =>
  value === null ? null : DateTime.formatIso(value);
const epochIso = (value: number | undefined) =>
  value === undefined ? null : new Date(value).toISOString();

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
    startedAt: shell.latestRun?.startedAt ?? null,
    completedAt: shell.latestRun?.completedAt ?? null,
    error: shell.runtime?.lastError ?? null,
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
    const startedAt = isoOrNull(record.startedAt);
    const completedAt = isoOrNull(record.completedAt);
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
          startedAt: startedAt ?? existing.startedAt,
          completedAt: completedAt ?? existing.completedAt,
          error: existing.error ?? (state === "failed" ? record.result : null),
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
          startedAt,
          completedAt,
          error: state === "failed" ? record.result : null,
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
        startedAt: epochIso(agent.startedAt) ?? known?.startedAt ?? null,
        completedAt: epochIso(agent.completedAt) ?? known?.completedAt ?? null,
        error: known?.error ?? (agent.state === "failed" ? (agent.result ?? null) : null),
      });
    }
  }
}

/** Sorts after every timestamp and index, so the stub is its parent's last child. */
const EARLIER_ORDER = "￿";

/**
 * Moves each parent's settled children last updated before the root's current request under one
 * collapsed stub. Live work and anything touched since the request stay where they are.
 */
function foldEarlierWork(nodes: Map<string, CanvasNode>, rootKey: string, cutoff: string | null) {
  if (cutoff === null) return;
  const childrenOf = new Map<string, CanvasNode[]>();
  for (const node of nodes.values()) {
    if (node.parentKey === null) continue;
    const siblings = childrenOf.get(node.parentKey);
    if (siblings) siblings.push(node);
    else childrenOf.set(node.parentKey, [node]);
  }
  const branches = new Map<string, { readonly live: boolean; readonly latest: string }>();
  const branchOf = (node: CanvasNode): { readonly live: boolean; readonly latest: string } => {
    const known = branches.get(node.key);
    if (known) return known;
    branches.set(node.key, { live: false, latest: node.updatedAt });
    let live = isLiveCanvasState(node.state);
    let latest = node.updatedAt;
    for (const child of childrenOf.get(node.key) ?? []) {
      const branch = branchOf(child);
      live ||= branch.live;
      if (branch.latest > latest) latest = branch.latest;
    }
    const result = { live, latest };
    branches.set(node.key, result);
    return result;
  };
  const visit = (parent: CanvasNode) => {
    const hidden: CanvasNode[] = [];
    for (const child of childrenOf.get(parent.key) ?? []) {
      const branch = branchOf(child);
      if (!branch.live && branch.latest < cutoff) hidden.push(child);
      else visit(child);
    }
    if (hidden.length === 0) return;
    const stubKey = `earlier\u0000${parent.key}`;
    let latest = hidden[0]!.updatedAt;
    for (const child of hidden) {
      nodes.set(child.key, { ...child, parentKey: stubKey });
      if (child.updatedAt > latest) latest = child.updatedAt;
    }
    nodes.set(stubKey, {
      key: stubKey,
      parentKey: parent.key,
      kind: "earlier",
      environmentId: parent.environmentId,
      threadRef: null,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- fallback; the scene labels this kind itself
      title: "Earlier work",
      state: "idle",
      providerInstanceId: null,
      driver: null,
      model: null,
      task: null,
      result: null,
      progress: null,
      messageMark: null,
      commandMark: null,
      order: EARLIER_ORDER,
      updatedAt: latest,
      startedAt: null,
      completedAt: null,
      error: null,
      hiddenCount: hidden.length,
    });
  };
  const root = nodes.get(rootKey);
  if (root) visit(root);
}

const T3_THREAD_SEND = "t3_thread_send";

function sentThreadKey(input: unknown, localEnvironment: EnvironmentId): string | null {
  if (typeof input !== "object" || input === null) return null;
  const record = input as Readonly<Record<string, unknown>>;
  // Historical Cursor items keep the MCP args envelope.
  const args =
    typeof record.toolName === "string" && typeof record.args === "object" && record.args !== null
      ? (record.args as Readonly<Record<string, unknown>>)
      : record;
  if (typeof args.threadId !== "string") return null;
  const environment = args.environmentId ?? localEnvironment;
  return typeof environment === "string" ? `${environment}\u0000${args.threadId}` : null;
}

/** Messages the focused root's projection records between it and one of its children. */
function deriveCanvasMessages(
  focus: CanvasFocusStructure,
  nodes: ReadonlyMap<string, CanvasNode>,
  root: CanvasNode,
): ReadonlyArray<CanvasMessage> {
  const rootKey = root.key;
  const stubKey = `earlier\u0000${rootKey}`;
  const childByThread = new Map<string, string>();
  for (const node of nodes.values()) {
    if (node.threadRef === null) continue;
    if (node.parentKey !== rootKey && node.parentKey !== stubKey) continue;
    childByThread.set(threadKey(node.threadRef), node.key);
  }
  if (childByThread.size === 0) return [];
  const messages: CanvasMessage[] = [];
  for (const message of focus.messages) {
    if (message.role !== "user") continue;
    const sender =
      message.linkedSender ??
      (message.senderThreadId === undefined
        ? null
        : { environmentId: root.environmentId, threadId: message.senderThreadId });
    if (sender === null) continue;
    const child = childByThread.get(threadKey(sender));
    if (child !== undefined) {
      messages.push({ id: `report:${message.id}`, type: "report", from: child, to: rootKey });
    }
  }
  for (const { item } of focus.visibleTurnItems) {
    if (item.type !== "dynamic_tool") continue;
    if (item.status !== "completed") continue;
    if (resolveT3McpToolId(item.toolName) !== T3_THREAD_SEND) continue;
    if (compactDynamicToolOutput(item.output)?.isError) continue;
    const target = sentThreadKey(item.input, root.environmentId);
    const child = target === null ? undefined : childByThread.get(target);
    if (child !== undefined) {
      messages.push({ id: `send:${item.id}`, type: "send", from: rootKey, to: child });
    }
  }
  return messages;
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

/** A root as the roster shows it: an approval below it, or work below a settled root, counts. */
function rosterNode(root: CanvasNode, hierarchy: ReadonlyMap<string, CanvasNode>): CanvasNode {
  if (needsUser(root.state)) return root;
  let state: CanvasAgentState = root.state;
  for (const node of hierarchy.values()) {
    if (node.state === "approval") return { ...root, state: "approval" };
    if (node.state === "input") state = "input";
    else if (state !== "input" && !isLiveCanvasState(state) && isLiveCanvasState(node.state)) {
      state = "waiting";
    }
  }
  return state === root.state ? root : { ...root, state };
}

export function buildCanvasGraph(input: {
  readonly shells: ReadonlyArray<CanvasThreadShell>;
  readonly project: ScopedProjectRef;
  readonly selectedKey?: string | null;
  readonly focusKey: string | null;
  /** The focused root's loaded structure, or null until it loads. */
  readonly focus: CanvasFocusStructure | null;
}): CanvasGraph {
  const index = indexShells(input.shells);
  const nodes = new Map<string, CanvasNode>();
  const rosterNodes = new Map<string, CanvasNode>();
  const inPlay: Array<{ shell: CanvasThreadShell; live: boolean }> = [];

  for (const shell of index.byKey.values()) {
    if (!isProjectRoot(index, shell, input.project)) continue;
    const root = shellNode(shell, null, "orchestrator");
    const hierarchy = new Map<string, CanvasNode>();
    collectHierarchy(index, shell, hierarchy);
    const summary = rosterNode(root, hierarchy);
    const live = isLiveCanvasState(summary.state);
    if (shell.settledOverride === "settled" && !live && root.key !== input.focusKey) {
      const selected =
        input.selectedKey === root.key
          ? root
          : input.selectedKey
            ? hierarchy.get(input.selectedKey)
            : undefined;
      if (selected) nodes.set(selected.key, selected);
      continue;
    }
    inPlay.push({ shell, live });
    rosterNodes.set(root.key, summary);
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
    .filter(({ shell, live }) => live && shellKey(shell) !== focusKey)
    .slice(0, CANVAS_MAX_SATELLITES);
  const shown = new Map(satellites.map(({ shell }) => [shellKey(shell), shell] as const));
  const focusShell = focusKey === null ? undefined : index.byKey.get(focusKey);
  if (focusKey !== null && focusShell) shown.set(focusKey, focusShell);

  // The structure belongs to the requested root; a fallback focus must not borrow it.
  const focus = focusKey === input.focusKey ? input.focus : null;
  if (focusShell && focus !== null) mergeFocusRecords(nodes, focusShell, focus.subagents);
  for (const [key, shell] of shown) foldEarlierWork(nodes, key, requestAt(shell));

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

  const root = focusKey === null ? undefined : reachable.get(focusKey);
  const messages = root && focus !== null ? deriveCanvasMessages(focus, reachable, root) : [];

  return {
    nodes: reachable,
    inspectorNodes: nodes,
    children,
    roots,
    roster,
    rosterNodes,
    messages,
    focusKey,
  };
}

/**
 * The shells one project's canvas can show: its own threads, plus tasks delegated from them to
 * linked environments (and anything those delegate onward).
 */
export function filterCanvasShells<Shell extends CanvasThreadShell>(
  shells: ReadonlyArray<Shell>,
  project: ScopedProjectRef,
): ReadonlyArray<Shell> {
  const kept = new Set<string>();
  const result: Shell[] = [];
  let remote: Shell[] = [];
  for (const shell of shells) {
    if (shell.environmentId === project.environmentId && shell.projectId === project.projectId) {
      kept.add(shellKey(shell));
      result.push(shell);
    } else if (shell.delegatedFrom) {
      remote.push(shell);
    }
  }
  let grew = true;
  while (grew && remote.length > 0) {
    grew = false;
    const waiting: Shell[] = [];
    for (const shell of remote) {
      if (kept.has(threadKey(shell.delegatedFrom!))) {
        kept.add(shellKey(shell));
        result.push(shell);
        grew = true;
      } else {
        waiting.push(shell);
      }
    }
    remote = waiting;
  }
  return result;
}

/**
 * Everything waiting on the user, in roster order and then tree order. A root that needs the user
 * but is not on the canvas stands for its own hierarchy.
 */
export function canvasAttentionTargets(graph: CanvasGraph): ReadonlyArray<string> {
  const targets: string[] = [];
  const walk = (key: string) => {
    const node = graph.nodes.get(key);
    if (node && needsUser(node.state)) targets.push(key);
    for (const child of graph.children.get(key) ?? []) walk(child);
  };
  for (const key of groupCanvasRoster(graph).needsYou) {
    const before = targets.length;
    if (graph.nodes.has(key)) walk(key);
    if (targets.length === before) targets.push(key);
  }
  return targets;
}

/** Roster keys, most recently commanded first within each group. */
export function groupCanvasRoster(graph: CanvasGraph): {
  readonly needsYou: ReadonlyArray<string>;
  readonly running: ReadonlyArray<string>;
  readonly recent: ReadonlyArray<string>;
} {
  const needsYou: string[] = [];
  const running: string[] = [];
  const recent: string[] = [];
  for (const key of graph.roster) {
    const node = graph.rosterNodes.get(key);
    if (!node) continue;
    if (needsUser(node.state)) needsYou.push(key);
    else if (isLiveCanvasState(node.state)) running.push(key);
    else recent.push(key);
  }
  return { needsYou, running, recent };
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
    needsAttention ||= needsUser(node.state);
    stack.push(...(graph.children.get(current) ?? []));
  }
  return { count, live, needsAttention };
}

/**
 * Roots other than the focused one and earlier-work stubs start collapsed; `overrides` holds what
 * the user toggled.
 */
export function resolveCollapsedKeys(
  graph: CanvasGraph,
  focusKey: string | null,
  overrides: ReadonlyMap<string, boolean>,
): ReadonlySet<string> {
  const collapsed = new Set<string>();
  for (const [key, node] of graph.nodes) {
    if ((graph.children.get(key)?.length ?? 0) === 0) continue;
    const foldedByDefault =
      node.kind === "earlier" || (node.parentKey === null && key !== focusKey);
    if (overrides.get(key) ?? foldedByDefault) collapsed.add(key);
  }
  return collapsed;
}

const TAU = Math.PI * 2;
const DEGREE = Math.PI / 180;
/** Arc length one leaf needs so neighbouring labels never touch. */
const FOOTPRINT = 164;
const MIN_RADIUS = 200;
const RING_GAP = 176;
const SPREAD = 1.3;
const TREE_GAP = 140;
const LONE_EXTENT = 110;
/**
 * Children fan out below their root and never close the circle, so the root's label sits above it
 * in the gap. 230 degrees keeps the outermost spokes under the focused root's widest label.
 */
const FAN_CENTER = Math.PI / 2;
const FAN_ARC = 230 * DEGREE;
/** A fan's angular unit only changes when the leaves it needs cross one of these. */
const CAPACITY_TIERS = [6, 10, 16, 24, 36, 54] as const;

function capacityFor(need: number): number {
  for (const tier of CAPACITY_TIERS) if (need <= tier) return tier;
  let tier: number = CAPACITY_TIERS[5];
  while (tier < need) tier = Math.ceil(tier * 1.5);
  return tier;
}

/** Glyph and label sizes the scene's CSS draws; label placement and bounds depend on them. */
export const CANVAS_LABEL_GEOMETRY = {
  gap: 10,
  width: 156,
  height: 64,
  focusWidth: 208,
  focusHeight: 72,
  /** Half the glyph plus the orchestrator's outer ring (CSS `--halo`), where the label gap starts. */
  glyphRadius: {
    focus: 53,
    orchestrator: 38,
    delegate: 25,
    remote: 25,
    workflow: 25,
    subagent: 23,
    earlier: 17,
  },
} as const;

export type CanvasLabelSide = "below" | "above" | "left" | "right";

export type CanvasPoint = { readonly x: number; readonly y: number };

export interface CanvasLayoutNode {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly depth: number;
  /** Polar offset from the parent node, in degrees and pixels; null for a root. */
  readonly spoke: { readonly angle: number; readonly length: number } | null;
  readonly collapsed: boolean;
  /** Which side of the glyph the label sits on, clear of every spoke. */
  readonly label: CanvasLabelSide;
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
  readonly expandedBounds: CanvasBounds | null;
}

/** The box a node's label covers on one side, in world coordinates. */
export function canvasLabelRect(
  point: { readonly x: number; readonly y: number },
  side: CanvasLabelSide,
  size: { readonly radius: number; readonly width: number; readonly height: number },
): CanvasBounds {
  const offset = size.radius + CANVAS_LABEL_GEOMETRY.gap;
  switch (side) {
    case "below":
      return {
        minX: point.x - size.width / 2,
        maxX: point.x + size.width / 2,
        minY: point.y + offset,
        maxY: point.y + offset + size.height,
      };
    case "above":
      return {
        minX: point.x - size.width / 2,
        maxX: point.x + size.width / 2,
        minY: point.y - offset - size.height,
        maxY: point.y - offset,
      };
    case "right":
      return {
        minX: point.x + offset,
        maxX: point.x + offset + size.width,
        minY: point.y - size.height / 2,
        maxY: point.y + size.height / 2,
      };
    case "left":
      return {
        minX: point.x - offset - size.width,
        maxX: point.x - offset,
        minY: point.y - size.height / 2,
        maxY: point.y + size.height / 2,
      };
  }
}

/** Liang-Barsky clip: whether the segment from `a` to `b` crosses the box. */
export function segmentCrossesRect(a: CanvasPoint, b: CanvasPoint, rect: CanvasBounds): boolean {
  let start = 0;
  let end = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const edges: ReadonlyArray<readonly [number, number]> = [
    [-dx, a.x - rect.minX],
    [dx, rect.maxX - a.x],
    [-dy, a.y - rect.minY],
    [dy, rect.maxY - a.y],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > end) return false;
      if (t > start) start = t;
    } else {
      if (t < start) return false;
      if (t < end) end = t;
    }
  }
  return true;
}

function rectsOverlap(a: CanvasBounds, b: CanvasBounds): boolean {
  return a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
}

/** How far a subtree reaches toward decreasing and increasing angle, in leaf widths. */
interface FanExtent {
  readonly minus: number;
  readonly plus: number;
}

interface TreeLayout {
  readonly points: Map<string, { x: number; y: number; depth: number }>;
  readonly extent: number;
}

/**
 * Places children center-out in creation order: the first on the parent's axis, then alternating
 * sides, each outside the ones before. An append never moves a sibling, and a growing subtree only
 * pushes the siblings outside it on its own side. An earlier-work stub stays outermost on the
 * plus side.
 */
function arrangeFan(
  kids: ReadonlyArray<string>,
  extentOf: (key: string) => FanExtent,
  isStub: (key: string) => boolean,
): { readonly offsets: ReadonlyMap<string, number>; readonly extent: FanExtent } {
  const offsets = new Map<string, number>();
  let minus = 0;
  let plus = 0;
  let placed = 0;
  const regular = kids.filter((key) => !isStub(key));
  const stubs = kids.filter(isStub);
  for (const key of regular) {
    const extent = extentOf(key);
    if (placed === 0) {
      offsets.set(key, 0);
      minus = extent.minus;
      plus = extent.plus;
    } else if (placed % 2 === 1) {
      const offset = -(minus + extent.plus);
      offsets.set(key, offset);
      minus = -offset + extent.minus;
    } else {
      const offset = plus + extent.minus;
      offsets.set(key, offset);
      plus = offset + extent.plus;
    }
    placed += 1;
  }
  for (const key of stubs) {
    const extent = extentOf(key);
    if (placed === 0) {
      offsets.set(key, 0);
      minus = extent.minus;
      plus = extent.plus;
    } else {
      const offset = plus + extent.minus;
      offsets.set(key, offset);
      plus = offset + extent.plus;
    }
    placed += 1;
  }
  return { offsets, extent: { minus: Math.max(0.5, minus), plus: Math.max(0.5, plus) } };
}

function layoutTree(
  graph: CanvasGraph,
  rootKey: string,
  collapsed: ReadonlySet<string>,
): TreeLayout {
  const visibleChildren = (key: string) =>
    collapsed.has(key) ? [] : (graph.children.get(key) ?? []);
  const isStub = (key: string) => graph.nodes.get(key)?.kind === "earlier";
  const fans = new Map<string, ReturnType<typeof arrangeFan>>();
  const leaf: FanExtent = { minus: 0.5, plus: 0.5 };
  const fanOf = (key: string): ReturnType<typeof arrangeFan> => {
    const known = fans.get(key);
    if (known) return known;
    const kids = visibleChildren(key);
    const fan =
      kids.length === 0
        ? { offsets: new Map<string, number>(), extent: leaf }
        : arrangeFan(kids, (kid) => fanOf(kid).extent, isStub);
    fans.set(key, fan);
    return fan;
  };

  const points: TreeLayout["points"] = new Map([[rootKey, { x: 0, y: 0, depth: 0 }]]);
  if (visibleChildren(rootKey).length === 0) return { points, extent: LONE_EXTENT };

  const rootFan = fanOf(rootKey);
  const need = 2 * Math.max(rootFan.extent.minus, rootFan.extent.plus);
  const unit = FAN_ARC / capacityFor(need);
  const firstRing = Math.max(MIN_RADIUS, FOOTPRINT / unit);
  let maxDepth = 1;
  const place = (key: string, depth: number, center: number, parentUnit: number) => {
    const kids = visibleChildren(key);
    if (kids.length === 0) return;
    const radius = firstRing + depth * RING_GAP;
    const childUnit =
      depth === 0 ? parentUnit : Math.min(parentUnit, (SPREAD * FOOTPRINT) / radius);
    const { offsets } = fanOf(key);
    for (const kid of kids) {
      const angle = center + offsets.get(kid)! * childUnit;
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
export function canvasSpoke(from: CanvasPoint, to: CanvasPoint) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const degrees = (Math.atan2(dy, dx) * 180) / Math.PI;
  return { angle: degrees <= -90 ? degrees + 360 : degrees, length: Math.hypot(dx, dy) };
}

const LABEL_SIDES: ReadonlyArray<{
  readonly side: CanvasLabelSide;
  readonly x: number;
  readonly y: number;
}> = [
  { side: "below", x: 0, y: 1 },
  { side: "above", x: 0, y: -1 },
  { side: "right", x: 1, y: 0 },
  { side: "left", x: -1, y: 0 },
];

interface PlacedNode {
  readonly key: string;
  readonly point: CanvasPoint;
  readonly parent: CanvasPoint | null;
  readonly size: { readonly radius: number; readonly width: number; readonly height: number };
}

function glyphRect(node: PlacedNode): CanvasBounds {
  const r = node.size.radius;
  return {
    minX: node.point.x - r,
    maxX: node.point.x + r,
    minY: node.point.y - r,
    maxY: node.point.y + r,
  };
}

/**
 * Picks each label's side: never across a spoke, then clear of other glyphs and labels, then
 * pointing away from the parent (below for a root).
 */
function chooseLabels(placed: ReadonlyArray<PlacedNode>): ReadonlyMap<string, CanvasLabelSide> {
  const spokes = placed.flatMap((node) =>
    node.parent === null ? [] : [{ from: node.parent, to: node.point }],
  );
  const glyphs = placed.map(glyphRect);
  const labels: CanvasBounds[] = [];
  const chosen = new Map<string, CanvasLabelSide>();
  for (const [position, node] of placed.entries()) {
    const outward =
      node.parent === null
        ? { x: 0, y: 1 }
        : { x: node.point.x - node.parent.x, y: node.point.y - node.parent.y };
    const ranked = LABEL_SIDES.map((candidate, order) => ({
      ...candidate,
      order,
      alignment: candidate.x * outward.x + candidate.y * outward.y,
    })).sort((a, b) => b.alignment - a.alignment || a.order - b.order);
    let best: {
      readonly side: CanvasLabelSide;
      readonly rect: CanvasBounds;
      readonly cost: number;
    } | null = null;
    for (const [rank, candidate] of ranked.entries()) {
      const rect = canvasLabelRect(node.point, candidate.side, node.size);
      let cost = rank;
      for (const spoke of spokes) if (segmentCrossesRect(spoke.from, spoke.to, rect)) cost += 1000;
      for (const [other, glyph] of glyphs.entries()) {
        if (other !== position && rectsOverlap(rect, glyph)) cost += 20;
      }
      for (const label of labels) if (rectsOverlap(rect, label)) cost += 10;
      if (best === null || cost < best.cost) best = { side: candidate.side, rect, cost };
      if (cost === rank) break;
    }
    labels.push(best!.rect);
    chosen.set(node.key, best!.side);
  }
  return chosen;
}

function boundsOf(rects: Iterable<CanvasBounds>): CanvasBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const rect of rects) {
    minX = Math.min(minX, rect.minX);
    maxX = Math.max(maxX, rect.maxX);
    minY = Math.min(minY, rect.minY);
    maxY = Math.max(maxY, rect.maxY);
  }
  return Number.isFinite(minX)
    ? { minX, minY, maxX, maxY }
    : { minX: -LONE_EXTENT, minY: -LONE_EXTENT, maxX: LONE_EXTENT, maxY: LONE_EXTENT };
}

/**
 * Places the focused tree at the origin and the other roots on a ring around it. Positions depend
 * on the shape of the graph and the user's placements, so a node holds still while its agent works.
 */
export function layoutCanvasGraph(
  graph: CanvasGraph,
  options: {
    readonly focusKey: string | null;
    readonly collapsed: ReadonlySet<string>;
    readonly expandedKey?: string | null;
    readonly positions?: Readonly<Record<string, CanvasPoint>>;
  },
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

  const placed: PlacedNode[] = [];
  const meta = new Map<string, Omit<CanvasLayoutNode, "label">>();
  for (const [root, tree] of trees) {
    const origin = origins.get(root)!;
    const positionOf = (key: string, point: CanvasPoint) =>
      options.positions?.[key] ?? { x: origin.x + point.x, y: origin.y + point.y };
    for (const [key, point] of tree.points) {
      const node = graph.nodes.get(key)!;
      const { parentKey } = node;
      const parentPoint = parentKey === null ? undefined : tree.points.get(parentKey);
      const parent = parentKey !== null && parentPoint ? positionOf(parentKey, parentPoint) : null;
      const absolute = positionOf(key, point);
      const focused = key === focusKey;
      placed.push({
        key,
        point: absolute,
        parent,
        size: {
          radius: focused
            ? CANVAS_LABEL_GEOMETRY.glyphRadius.focus
            : CANVAS_LABEL_GEOMETRY.glyphRadius[node.kind],
          width: focused ? CANVAS_LABEL_GEOMETRY.focusWidth : CANVAS_LABEL_GEOMETRY.width,
          height: focused ? CANVAS_LABEL_GEOMETRY.focusHeight : CANVAS_LABEL_GEOMETRY.height,
        },
      });
      meta.set(key, {
        key,
        ...absolute,
        depth: point.depth,
        spoke: parent === null ? null : canvasSpoke(parent, absolute),
        collapsed: options.collapsed.has(key),
      });
    }
  }

  const labels = chooseLabels(placed);
  const nodes = new Map<string, CanvasLayoutNode>();
  const all: CanvasBounds[] = [];
  const focus: CanvasBounds[] = [];
  const expanded: CanvasBounds[] = [];
  const expandedKeys =
    options.expandedKey != null && !options.collapsed.has(options.expandedKey)
      ? new Set([options.expandedKey])
      : null;
  const focusTree = focusKey === null ? undefined : trees.get(focusKey);
  // Trees are placed parent-first, so a visible child can inherit its parent's frame membership.
  for (const node of placed) {
    const label = labels.get(node.key)!;
    nodes.set(node.key, { ...meta.get(node.key)!, label });
    const rects = [glyphRect(node), canvasLabelRect(node.point, label, node.size)];
    all.push(...rects);
    if (focusTree?.points.has(node.key)) focus.push(...rects);
    if (expandedKeys !== null) {
      const parentKey = graph.nodes.get(node.key)!.parentKey;
      if (expandedKeys.has(node.key) || (parentKey !== null && expandedKeys.has(parentKey))) {
        expandedKeys.add(node.key);
        expanded.push(...rects);
      }
    }
  }
  return {
    nodes,
    bounds: boundsOf(all),
    focusBounds: boundsOf(focus),
    expandedBounds: expanded.length > 0 ? boundsOf(expanded) : null,
  };
}

export type CanvasSignal =
  /** A new agent started under its parent; `task` is the first line of what it was given. */
  | {
      readonly type: "spawn";
      readonly from: string;
      readonly to: string;
      readonly task: string | null;
    }
  /** A child finished or failed and its result travelled back to its parent. */
  | {
      readonly type: "return";
      readonly from: string;
      readonly to: string;
      readonly failed: boolean;
      readonly result: string | null;
    }
  /** A child sent the root a recorded message. */
  | { readonly type: "report"; readonly from: string; readonly to: string }
  /** The root sent a child a recorded message. */
  | { readonly type: "send"; readonly from: string; readonly to: string }
  /** The user's request reached a root. */
  | { readonly type: "command"; readonly key: string }
  | { readonly type: "activate"; readonly key: string }
  | { readonly type: "attention"; readonly key: string }
  /** Played in place: a root ended, or any node stopped without a result. */
  | { readonly type: "settle"; readonly key: string; readonly tone: "done" | "failed" | "stopped" };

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
  // A newcomer under a parent that was not there either arrived with a fold, a refocus or a
  // satellite appearing, unless that parent was itself spawned in this snapshot.
  const spawned = new Map<string, boolean>();
  const isSpawn = (node: CanvasNode): boolean => {
    const known = spawned.get(node.key);
    if (known !== undefined) return known;
    spawned.set(node.key, false);
    let result = false;
    if (
      node.parentKey !== null &&
      node.kind !== "earlier" &&
      !previous.nodes.has(node.key) &&
      isLiveCanvasState(node.state)
    ) {
      const parent = next.nodes.get(node.parentKey);
      result = previous.nodes.has(node.parentKey) || (parent !== undefined && isSpawn(parent));
    }
    spawned.set(node.key, result);
    return result;
  };
  for (const node of next.nodes.values()) {
    if (node.kind === "earlier") continue;
    const before = previous.nodes.get(node.key);
    const parentKey = node.parentKey;
    if (before === undefined) {
      if (parentKey !== null && isSpawn(node)) {
        signals.push({
          type: "spawn",
          from: parentKey,
          to: node.key,
          task: firstLine(node.task ?? node.title),
        });
      }
      continue;
    }
    if (
      parentKey === null &&
      node.commandMark !== null &&
      node.commandMark !== before.commandMark
    ) {
      signals.push({ type: "command", key: node.key });
    }
    if (node.state === before.state) continue;
    const wasLive = isLiveCanvasState(before.state);
    if (ACTIVE_STATES.has(node.state) && !ACTIVE_STATES.has(before.state)) {
      if (before.state !== "waiting") signals.push({ type: "activate", key: node.key });
    } else if (needsUser(node.state)) {
      signals.push({ type: "attention", key: node.key });
    } else if (node.state === "failed" || (node.state === "done" && wasLive)) {
      const failed = node.state === "failed";
      signals.push(
        parentKey === null
          ? { type: "settle", key: node.key, tone: failed ? "failed" : "done" }
          : {
              type: "return",
              from: node.key,
              to: parentKey,
              failed,
              result: firstLine(failed ? (node.error ?? node.result) : node.result),
            },
      );
    } else if (wasLive && (node.state === "stopped" || node.state === "idle")) {
      signals.push({ type: "settle", key: node.key, tone: "stopped" });
    }
  }
  const seen = new Set(previous.messages.map((message) => message.id));
  for (const message of next.messages) {
    if (seen.has(message.id)) continue;
    if (!next.nodes.has(message.from) || !next.nodes.has(message.to)) continue;
    signals.push({ type: message.type, from: message.from, to: message.to });
  }
  return signals;
}
