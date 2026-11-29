import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  EnvironmentId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  CANVAS_LABEL_GEOMETRY,
  buildCanvasGraph,
  canvasAttentionTargets,
  canvasLabelRect,
  diffCanvasSignals,
  filterCanvasShells,
  groupCanvasRoster,
  layoutCanvasGraph,
  resolveCollapsedKeys,
  segmentCrossesRect,
  type CanvasFocusStructure,
  type CanvasSubagentRecord,
  type CanvasThreadShell,
} from "./orchestrationGraph.logic";
import { resolveCanvasFit } from "./useCanvasCamera";

const environmentId = EnvironmentId.make("env-local");
const projectId = ProjectId.make("project-1");
const project = { environmentId, projectId };
const instanceId = ProviderInstanceId.make("claudeAgent");
const keyOf = (id: string, environment = environmentId) =>
  threadKey({ environmentId: environment, threadId: ThreadId.make(id) });

type RunStatus = NonNullable<CanvasThreadShell["latestRun"]>["status"];

function shell(
  id: string,
  options: {
    readonly parent?: string;
    readonly status?: RunStatus | "idle";
    readonly createdAt?: string;
    readonly updatedAt?: string;
    readonly commandedAt?: string | null;
    readonly messagedAt?: string | null;
    readonly overrides?: Partial<CanvasThreadShell>;
  } = {},
): CanvasThreadShell {
  const status = options.status ?? "idle";
  const createdAt = options.createdAt ?? "2026-01-01T00:00:00.000Z";
  const threadId = ThreadId.make(id);
  const running = status === "running" || status === "starting";
  return {
    environmentId,
    id: threadId,
    projectId,
    title: id,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "model-x" },
    lineage: {
      parentThreadId: options.parent === undefined ? null : ThreadId.make(options.parent),
      relationshipToParent: options.parent === undefined ? null : "subagent",
      rootThreadId: threadId,
    },
    delegatedFrom: null,
    latestRun:
      status === "idle"
        ? null
        : {
            runId: `run-${id}` as never,
            status,
            requestedAt: createdAt,
            startedAt: createdAt,
            completedAt: running ? null : createdAt,
            assistantMessageId: null,
          },
    runtime:
      status === "idle"
        ? null
        : {
            status,
            activeRunId: null,
            providerInstanceId: instanceId,
            providerName: null,
            lastError: status === "failed" ? "provider crashed" : null,
            updatedAt: createdAt,
          },
    latestUserMessageAt: options.messagedAt ?? options.commandedAt ?? null,
    latestUserAuthoredMessageAt: options.commandedAt ?? null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingBackgroundTasks: [],
    createdAt,
    updatedAt: options.updatedAt ?? createdAt,
    archivedAt: null,
    settledOverride: null,
    deletedAt: null,
    source: { creationSource: options.parent === undefined ? "web" : "mcp" },
    ...options.overrides,
  };
}

function record(
  id: string,
  options: Partial<CanvasSubagentRecord> & { readonly at?: string } = {},
): CanvasSubagentRecord {
  const { at, ...overrides } = options;
  return {
    id: NodeId.make(id),
    origin: "app_owned",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    childThreadId: null,
    prompt: `do ${id}`,
    title: null,
    model: "gpt-x",
    status: "completed",
    result: `${id} result`,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe(at ?? "2026-01-02T00:00:00.000Z"),
    ...overrides,
  };
}

const structure = (options: Partial<CanvasFocusStructure> = {}): CanvasFocusStructure => ({
  subagents: [],
  messages: [],
  visibleTurnItems: [],
  ...options,
});

const graphOf = (
  shells: ReadonlyArray<CanvasThreadShell>,
  focusKey: string | null = null,
  focus: CanvasFocusStructure | null = null,
) => buildCanvasGraph({ shells, project, focusKey, focus });

describe("buildCanvasGraph", () => {
  it("folds work finished before the current request into one stub and keeps the rest", () => {
    const earlier = Array.from({ length: 10 }, (_, index) =>
      shell(`old-${index}`, {
        parent: "lead",
        status: "completed",
        updatedAt: `2026-01-02T00:0${index}:00.000Z`,
      }),
    );
    const graph = graphOf([
      shell("lead", { status: "running", commandedAt: "2026-01-02T01:00:00.000Z" }),
      ...earlier,
      shell("fresh", {
        parent: "lead",
        status: "completed",
        updatedAt: "2026-01-02T02:00:00.000Z",
      }),
      shell("live-child", { parent: "lead", status: "running" }),
      shell("grandchild", { parent: "live-child", status: "running" }),
      shell("settled", { overrides: { settledOverride: "settled" } }),
      shell("archived", { overrides: { archivedAt: "2026-01-01T00:00:00.000Z" } }),
      shell("side", {
        overrides: {
          lineage: {
            parentThreadId: ThreadId.make("lead"),
            relationshipToParent: "fork",
            rootThreadId: ThreadId.make("lead"),
            sideChat: true,
          },
        },
      }),
      shell("elsewhere", { overrides: { projectId: ProjectId.make("project-2") } }),
    ]);

    const stubKey = `earlier\u0000${keyOf("lead")}`;
    expect(graph.roots).toEqual([keyOf("lead")]);
    expect(graph.children.get(keyOf("lead"))).toEqual([
      keyOf("fresh"),
      keyOf("live-child"),
      stubKey,
    ]);
    expect(graph.nodes.get(stubKey)).toMatchObject({ kind: "earlier", hiddenCount: 10 });
    expect(new Set(graph.children.get(stubKey))).toEqual(
      new Set(earlier.map((thread) => keyOf(thread.id))),
    );
    expect(graph.children.get(keyOf("live-child"))).toEqual([keyOf("grandchild")]);
    expect(graph.nodes.get(keyOf("live-child"))).toMatchObject({
      kind: "delegate",
      state: "working",
      parentKey: keyOf("lead"),
    });
    expect(resolveCollapsedKeys(graph, keyOf("lead"), new Map()).has(stubKey)).toBe(true);
  });

  it("attaches a task run in a linked environment to the thread that delegated it", () => {
    const remoteEnvironment = EnvironmentId.make("env-remote");
    const remote = (id: string, from: string, fromEnvironment = environmentId) =>
      shell(id, {
        status: "running",
        overrides: {
          environmentId: remoteEnvironment,
          projectId: ProjectId.make("remote-project"),
          delegatedFrom: {
            environmentId: fromEnvironment,
            threadId: ThreadId.make(from),
            title: from,
          },
        },
      });
    const shells = filterCanvasShells(
      [
        shell("other-lead", { overrides: { projectId: ProjectId.make("project-2") } }),
        remote("other-task", "other-lead"),
        remote("onward-task", "remote-task", remoteEnvironment),
        remote("remote-task", "lead"),
        shell("lead", { status: "running" }),
      ],
      project,
    );
    const sent = keyOf("remote-task", remoteEnvironment);
    const remoteThread = {
      environmentId: remoteEnvironment,
      threadId: ThreadId.make("remote-task"),
    };
    const remoteMessages = graphOf(
      shells,
      keyOf("lead"),
      structure({
        messages: [{ id: "report", role: "user", linkedSender: remoteThread }],
        visibleTurnItems: [
          {
            item: {
              id: "send",
              type: "dynamic_tool",
              status: "completed",
              toolName: "mcp__t3-code__t3_thread_send",
              input: remoteThread,
            } as unknown as OrchestrationV2TurnItem,
          },
        ],
      }),
    );
    expect(remoteMessages.messages).toMatchObject([
      { type: "report", from: sent, to: keyOf("lead") },
      { type: "send", from: keyOf("lead"), to: sent },
    ]);
    const graph = graphOf(shells);

    expect(shells.map((thread) => thread.id)).toEqual(["lead", "remote-task", "onward-task"]);
    expect(graph.children.get(keyOf("lead"))).toEqual([keyOf("remote-task", remoteEnvironment)]);
    expect(graph.nodes.get(keyOf("remote-task", remoteEnvironment))?.kind).toBe("remote");
  });

  it("fills the focused root's hierarchy from its subagent records", () => {
    const lead = shell("lead", { status: "running", commandedAt: "2026-01-02T00:00:00.000Z" });
    const graph = graphOf(
      [
        lead,
        shell("child-thread", { parent: "lead", status: "running" }),
        shell("native-thread", { parent: "lead" }),
      ],
      keyOf("lead"),
      structure({
        subagents: [
          record("task-live", { childThreadId: ThreadId.make("child-thread"), status: "running" }),
          record("task-native", { childThreadId: ThreadId.make("native-thread") }),
          record("task-done", { childThreadId: ThreadId.make("gone-thread") }),
          record("task-failed", { status: "failed", result: "boom\nstack" }),
          record("flow", {
            status: "running",
            workflow: {
              phases: [],
              agents: [
                { index: 0, label: "review", state: "completed" as const, result: "ok" },
                { index: 1, label: "verify", state: "running" as const, startedAt: 0 },
              ],
            },
          }),
        ],
      }),
    );

    const flowKey = [...graph.nodes.values()].find((node) => node.kind === "workflow")!.key;
    expect(graph.children.get(keyOf("lead"))).toHaveLength(5);
    expect(graph.nodes.get(keyOf("native-thread"))?.state).toBe("done");
    expect(graph.nodes.get(keyOf("child-thread"))).toMatchObject({
      state: "working",
      task: "do task-live",
      startedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(graph.nodes.get(keyOf("gone-thread"))).toMatchObject({
      state: "done",
      result: "task-done result",
      threadRef: { environmentId, threadId: "gone-thread" },
    });
    expect([...graph.nodes.values()].find((node) => node.title === "do task-failed")).toMatchObject(
      { state: "failed", error: "boom\nstack" },
    );
    expect(
      (graph.children.get(flowKey) ?? []).map((key) => {
        const node = graph.nodes.get(key);
        return [node?.state, node?.startedAt];
      }),
    ).toEqual([
      ["done", null],
      ["working", "1970-01-01T00:00:00.000Z"],
    ]);

    // A structure loaded for a root that is not in play never lands on the fallback focus.
    const fallback = graphOf(
      [lead, shell("child-thread", { parent: "lead", status: "running" })],
      keyOf("gone"),
      structure({ subagents: [record("task-failed", { status: "failed" })] }),
    );
    expect(fallback.focusKey).toBe(keyOf("lead"));
    expect(fallback.children.get(keyOf("lead"))).toEqual([keyOf("child-thread")]);
  });

  it("shows only live satellites but lists every root, grouped by what it needs", () => {
    const graph = graphOf([
      shell("first", { createdAt: "2026-01-01T00:00:00.000Z" }),
      shell("second", {
        createdAt: "2026-01-02T00:00:00.000Z",
        commandedAt: "2026-01-05T00:00:00.000Z",
      }),
      shell("busy", { status: "running", createdAt: "2026-01-03T00:00:00.000Z" }),
      shell("asking", { status: "completed", createdAt: "2026-01-04T00:00:00.000Z" }),
      shell("asking-child", {
        parent: "asking",
        status: "running",
        overrides: { hasPendingApprovals: true },
      }),
    ]);

    expect(graph.roster).toEqual([keyOf("second"), keyOf("asking"), keyOf("busy"), keyOf("first")]);
    expect(graph.roots).toEqual([keyOf("second"), keyOf("busy"), keyOf("asking")]);
    expect(graph.rosterNodes.get(keyOf("first"))?.state).toBe("idle");
    expect(groupCanvasRoster(graph)).toEqual({
      needsYou: [keyOf("asking")],
      running: [keyOf("busy")],
      recent: [keyOf("second"), keyOf("first")],
    });
    expect(canvasAttentionTargets(graph)).toEqual([keyOf("asking-child")]);
  });
});

const BOX = { halfWidth: 78, height: 84 };
function boxesOverlap(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.abs(a.x - b.x) < BOX.halfWidth * 1.7 && Math.abs(a.y - b.y) < BOX.height;
}

const positions = (layout: ReturnType<typeof layoutCanvasGraph>, keys: ReadonlyArray<string>) =>
  keys.map((key) => {
    const node = layout.nodes.get(key);
    return node === undefined ? null : { x: node.x, y: node.y };
  });

describe("layoutCanvasGraph", () => {
  const wide = [
    shell("lead", { status: "running" }),
    ...Array.from({ length: 14 }, (_, index) =>
      shell(`child-${String(index).padStart(2, "0")}`, {
        parent: "lead",
        status: "running",
        createdAt: `2026-01-01T00:${String(index).padStart(2, "0")}:00.000Z`,
      }),
    ),
    ...Array.from({ length: 5 }, (_, index) =>
      shell(`deep-${index}`, { parent: "child-03", status: "running" }),
    ),
    shell("leaf", { parent: "deep-2", status: "running" }),
    shell("other-a", { status: "running", createdAt: "2026-01-03T00:00:00.000Z" }),
    shell("other-a-child", { parent: "other-a", status: "running" }),
    shell("other-b", { createdAt: "2026-01-04T00:00:00.000Z" }),
  ];

  const shapes = () => {
    const lead = graphOf(wide, keyOf("lead"));
    const other = graphOf(wide, keyOf("other-a"));
    return [
      {
        graph: lead,
        focusKey: keyOf("lead"),
        collapsed: resolveCollapsedKeys(lead, keyOf("lead"), new Map()),
      },
      { graph: lead, focusKey: keyOf("lead"), collapsed: new Set<string>() },
      { graph: other, focusKey: keyOf("other-a"), collapsed: new Set<string>() },
    ];
  };

  it("never overlaps nodes, with satellites expanded or collapsed", () => {
    for (const { graph, focusKey, collapsed } of shapes().slice(0, 2)) {
      const placed = [...layoutCanvasGraph(graph, { focusKey, collapsed }).nodes.values()];
      expect(placed.length).toBeGreaterThan(20);
      const collisions = placed.flatMap((a, index) =>
        placed
          .slice(index + 1)
          .filter((b) => boxesOverlap(a, b))
          .map((b) => [a.key, b.key]),
      );
      expect(collisions).toEqual([]);
    }
  });

  it("never puts a label across a spoke", () => {
    for (const { graph, focusKey, collapsed } of shapes()) {
      const layout = layoutCanvasGraph(graph, { focusKey, collapsed });
      const placed = [...layout.nodes.values()];
      const spokes = placed.flatMap((node) => {
        const parentKey = graph.nodes.get(node.key)?.parentKey;
        const parent = parentKey == null ? undefined : layout.nodes.get(parentKey);
        return parent ? [{ key: node.key, from: parent, to: node }] : [];
      });
      const crossings = placed.flatMap((node) => {
        const focused = node.key === focusKey;
        const kind = graph.nodes.get(node.key)!.kind;
        const rect = canvasLabelRect(node, node.label, {
          radius: focused
            ? CANVAS_LABEL_GEOMETRY.glyphRadius.focus
            : CANVAS_LABEL_GEOMETRY.glyphRadius[kind],
          width: focused ? CANVAS_LABEL_GEOMETRY.focusWidth : CANVAS_LABEL_GEOMETRY.width,
          height: focused ? CANVAS_LABEL_GEOMETRY.focusHeight : CANVAS_LABEL_GEOMETRY.height,
        });
        return spokes
          .filter((spoke) => segmentCrossesRect(spoke.from, spoke.to, rect))
          .map((spoke) => [node.key, spoke.key]);
      });
      expect(crossings).toEqual([]);
    }
  });

  it("holds every node still when only statuses change", () => {
    const collapsed = new Set<string>();
    const before = layoutCanvasGraph(graphOf(wide, keyOf("lead")), {
      focusKey: keyOf("lead"),
      collapsed,
    });
    const after = layoutCanvasGraph(
      graphOf(
        wide.map((thread) =>
          thread.lineage.parentThreadId === null
            ? thread
            : { ...thread, hasPendingApprovals: true },
        ),
        keyOf("lead"),
      ),
      { focusKey: keyOf("lead"), collapsed },
    );
    expect([...after.nodes.values()]).toEqual([...before.nodes.values()]);
  });

  it("hides a collapsed node's hierarchy and puts the focused root at the origin", () => {
    const graph = graphOf(wide, keyOf("other-a"));
    const layout = layoutCanvasGraph(graph, {
      focusKey: keyOf("other-a"),
      collapsed: resolveCollapsedKeys(graph, keyOf("other-a"), new Map()),
    });
    expect(layout.nodes.get(keyOf("other-a"))).toMatchObject({ x: 0, y: 0, collapsed: false });
    expect(layout.nodes.get(keyOf("lead"))?.collapsed).toBe(true);
    expect(layout.nodes.has(keyOf("child-00"))).toBe(false);
    expect(layout.nodes.has(keyOf("other-a-child"))).toBe(true);
  });

  it("uses saved world positions for bounds and edges through folding and refocusing", () => {
    const leadKey = keyOf("lead");
    const childKey = keyOf("child-00");
    const otherKey = keyOf("other-a");
    const positions = { [leadKey]: { x: -600, y: -500 }, [childKey]: { x: -600, y: -800 } };
    const graph = graphOf(wide, leadKey);
    const layout = layoutCanvasGraph(graph, { focusKey: leadKey, collapsed: new Set(), positions });
    expect(layout.nodes.get(leadKey)).toMatchObject(positions[leadKey]!);
    expect(layout.nodes.get(childKey)).toMatchObject({
      ...positions[childKey],
      spoke: { angle: 270, length: 300 },
    });
    expect(layout.focusBounds.minY).toBeLessThan(-800);

    const folded = layoutCanvasGraph(graph, {
      focusKey: otherKey,
      collapsed: new Set([leadKey]),
      positions,
    });
    expect(folded.nodes.has(childKey)).toBe(false);
    expect(folded.nodes.get(leadKey)).toMatchObject(positions[leadKey]!);
    const unfolded = layoutCanvasGraph(graph, {
      focusKey: otherKey,
      collapsed: new Set(),
      positions,
    });
    expect(unfolded.nodes.get(childKey)).toMatchObject(positions[childKey]!);
  });

  it("frames expanded history in a satellite even when the overview cannot fit at a readable scale", () => {
    const focusKey = keyOf("lead");
    const satelliteKey = keyOf("satellite");
    const graph = graphOf(
      [
        shell("lead", { status: "running" }),
        shell("satellite", { status: "running", commandedAt: "2026-01-03T00:00:00.000Z" }),
        shell("other", { status: "running" }),
        shell("old-a", { parent: "satellite", status: "completed" }),
        shell("old-b", { parent: "satellite", status: "completed" }),
      ],
      focusKey,
    );
    const expandedKey = graph.children.get(satelliteKey)![0]!;
    expect(graph.nodes.get(expandedKey)?.kind).toBe("earlier");
    const collapsed = resolveCollapsedKeys(
      graph,
      focusKey,
      new Map([
        [satelliteKey, false],
        [expandedKey, false],
      ]),
    );
    const layout = layoutCanvasGraph(graph, { focusKey, collapsed, expandedKey });
    const viewport = { width: 780, height: 650 };
    const fit = resolveCanvasFit(
      { all: layout.bounds, focus: layout.focusBounds, expanded: layout.expandedBounds },
      viewport,
    );

    expect(fit.k).toBeGreaterThanOrEqual(0.62);
    for (const key of [expandedKey, keyOf("old-a"), keyOf("old-b")]) {
      const node = layout.nodes.get(key)!;
      expect(node.x * fit.k + fit.x).toBeGreaterThan(0);
      expect(node.x * fit.k + fit.x).toBeLessThan(viewport.width);
      expect(node.y * fit.k + fit.y).toBeGreaterThan(0);
      expect(node.y * fit.k + fit.y).toBeLessThan(viewport.height - 196);
    }

    const movedKey = keyOf("old-a");
    const moved = { x: layout.nodes.get(movedKey)!.x, y: layout.expandedBounds!.maxY + 100 };
    const movedLayout = layoutCanvasGraph(graph, {
      focusKey,
      collapsed,
      expandedKey,
      positions: { [movedKey]: moved },
    });
    expect(movedLayout.expandedBounds!.maxY).toBeGreaterThan(moved.y);
    expect(movedLayout.focusBounds).toEqual(layout.focusBounds);
  });

  const lead = shell("lead", { status: "running", commandedAt: "2026-01-01T00:00:00.000Z" });
  const child = (index: number, status: RunStatus = "running", updatedAt?: string) =>
    shell(`child-${index}`, {
      parent: "lead",
      status,
      createdAt: `2026-01-01T00:0${index}:00.000Z`,
      ...(updatedAt === undefined ? {} : { updatedAt }),
    });
  const placedKeys = (count: number) =>
    Array.from({ length: count }, (_, index) => keyOf(`child-${index}`));
  const layoutOf = (shells: ReadonlyArray<CanvasThreadShell>) =>
    layoutCanvasGraph(graphOf(shells, keyOf("lead")), {
      focusKey: keyOf("lead"),
      collapsed: new Set(),
    });

  it("moves nobody when a ninth child finishes", () => {
    const finished = Array.from({ length: 8 }, (_, index) =>
      child(index, "completed", "2026-01-01T01:00:00.000Z"),
    );
    const before = layoutOf([lead, ...finished, child(8)]);
    const after = layoutOf([lead, ...finished, child(8, "completed", "2026-01-01T02:00:00.000Z")]);
    expect([...after.nodes.values()]).toEqual([...before.nodes.values()]);
  });

  it("moves no sibling when a child spawns within a tier, or grows on the other side", () => {
    const three = [lead, child(0), child(1), child(2)];
    const before = layoutOf(three);
    const spawned = layoutOf([...three, child(3)]);
    expect(positions(spawned, placedKeys(3))).toEqual(positions(before, placedKeys(3)));

    // child-1 sits on the minus side and child-2 on the plus side; child-1 growing leaves child-2.
    const grown = layoutOf([
      ...three,
      shell("grand", { parent: "child-1", status: "running" }),
      shell("grand-2", { parent: "child-1", status: "running" }),
    ]);
    expect(positions(grown, [keyOf("child-0"), keyOf("child-2")])).toEqual(
      positions(before, [keyOf("child-0"), keyOf("child-2")]),
    );
  });

  it("adds a satellite that starts work without moving the focused tree", () => {
    const tree = [lead, child(0), child(1)];
    const idle = shell("other", { createdAt: "2026-01-02T00:00:00.000Z" });
    const before = layoutOf([...tree, idle]);
    const after = layoutOf([
      ...tree,
      shell("other", { status: "running", createdAt: "2026-01-02T00:00:00.000Z" }),
    ]);
    expect(before.nodes.has(keyOf("other"))).toBe(false);
    expect(after.nodes.has(keyOf("other"))).toBe(true);
    const focused = [keyOf("lead"), ...placedKeys(2)];
    expect(positions(after, focused)).toEqual(positions(before, focused));
  });
});

describe("diffCanvasSignals", () => {
  const lead = shell("lead", { status: "running", commandedAt: "2026-01-02T00:00:00.000Z" });

  it("plays nothing for a first snapshot or for work that was already finished", () => {
    const finished = shell("done-child", {
      parent: "lead",
      status: "completed",
      updatedAt: "2026-01-02T01:00:00.000Z",
    });
    expect(diffCanvasSignals(null, graphOf([lead, finished]))).toEqual([]);
    expect(diffCanvasSignals(graphOf([lead]), graphOf([lead, finished]))).toEqual([]);
  });

  it("turns a spawn, a result, a stop and a new request into signals", () => {
    const child = shell("child", { parent: "lead", status: "running" });
    const spawned = diffCanvasSignals(graphOf([lead]), graphOf([lead, child]));
    expect(spawned).toEqual([
      { type: "spawn", from: keyOf("lead"), to: keyOf("child"), task: "child" },
    ]);

    const remessaged = { ...child, latestUserMessageAt: "2026-01-02T00:10:00.000Z" };
    expect(diffCanvasSignals(graphOf([lead, child]), graphOf([lead, remessaged]))).toEqual([]);

    const finished = (status: RunStatus) =>
      graphOf([
        lead,
        shell("child", { parent: "lead", status, updatedAt: "2026-01-02T00:20:00.000Z" }),
      ]);
    expect(diffCanvasSignals(graphOf([lead, child]), finished("failed"))).toEqual([
      {
        type: "return",
        from: keyOf("child"),
        to: keyOf("lead"),
        failed: true,
        result: "provider crashed",
      },
    ]);
    expect(diffCanvasSignals(graphOf([lead, child]), finished("interrupted"))).toEqual([
      { type: "settle", key: keyOf("child"), tone: "stopped" },
    ]);

    const commanded = diffCanvasSignals(
      graphOf([lead]),
      graphOf([shell("lead", { status: "completed", commandedAt: "2026-01-03T00:00:00.000Z" })]),
    );
    expect(commanded).toEqual([
      { type: "command", key: keyOf("lead") },
      { type: "settle", key: keyOf("lead"), tone: "done" },
    ]);
  });

  it("plays a recorded report and send between the root and a child", () => {
    const child = shell("child", { parent: "lead", status: "running" });
    const sendItem = {
      id: "item-1",
      type: "dynamic_tool",
      status: "completed",
      toolName: "mcp__t3-code__t3_thread_send",
      input: { threadId: "child", message: "keep going" },
    } as unknown as OrchestrationV2TurnItem;
    const before = graphOf([lead, child], keyOf("lead"), structure());
    const after = graphOf(
      [lead, child],
      keyOf("lead"),
      structure({
        messages: [
          { id: "m-user", role: "user" },
          { id: "m-report", role: "user", senderThreadId: ThreadId.make("child") },
        ],
        visibleTurnItems: [{ item: sendItem }],
      }),
    );
    expect(diffCanvasSignals(before, after)).toEqual([
      { type: "report", from: keyOf("child"), to: keyOf("lead") },
      { type: "send", from: keyOf("lead"), to: keyOf("child") },
    ]);
    const withSend = (status: string, environmentId?: string, output?: unknown) =>
      graphOf(
        [lead, child],
        keyOf("lead"),
        structure({
          visibleTurnItems: [
            {
              item: {
                ...sendItem,
                status,
                output,
                input: { threadId: "child", environmentId },
              } as OrchestrationV2TurnItem,
            },
          ],
        }),
      );
    const running = withSend("running");
    expect(diffCanvasSignals(before, running)).toEqual([]);
    expect(diffCanvasSignals(running, withSend("failed"))).toEqual([]);
    expect(diffCanvasSignals(running, withSend("completed", undefined, { isError: true }))).toEqual(
      [],
    );
    expect(diffCanvasSignals(running, withSend("completed", "elsewhere"))).toEqual([]);
    expect(diffCanvasSignals(running, withSend("completed"))).toEqual([
      { type: "send", from: keyOf("lead"), to: keyOf("child") },
    ]);
    expect(diffCanvasSignals(after, after)).toEqual([]);
  });

  it("plays nothing for nodes that appear from a fold or a refocus", () => {
    const old = shell("old", {
      parent: "lead",
      status: "completed",
      updatedAt: "2026-01-02T01:00:00.000Z",
    });
    const folded = diffCanvasSignals(
      graphOf([lead, old], keyOf("lead")),
      graphOf(
        [{ ...lead, latestUserAuthoredMessageAt: "2026-01-03T00:00:00.000Z" }, old],
        keyOf("lead"),
      ),
    );
    expect(folded).toEqual([{ type: "command", key: keyOf("lead") }]);

    // A satellite that starts work arrives with its running child; neither grows in.
    const other = shell("other", { status: "completed" });
    const otherChild = shell("other-child", { parent: "other", status: "running" });
    expect(graphOf([lead, other, otherChild], keyOf("lead")).roots).toContain(keyOf("other"));
    expect(
      diffCanvasSignals(
        graphOf([lead], keyOf("lead")),
        graphOf([lead, other, otherChild], keyOf("lead")),
      ),
    ).toEqual([]);
  });
});
