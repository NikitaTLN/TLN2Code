import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  EnvironmentId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  CANVAS_NODE_BOX,
  buildCanvasGraph,
  diffCanvasSignals,
  layoutCanvasGraph,
  resolveCollapsedKeys,
  type CanvasSubagentRecord,
  type CanvasThreadShell,
} from "./orchestrationGraph.logic";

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
            lastError: null,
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
    updatedAt: DateTime.makeUnsafe(at ?? "2026-01-02T00:00:00.000Z"),
    ...overrides,
  };
}

const graphOf = (
  shells: ReadonlyArray<CanvasThreadShell>,
  focusKey: string | null = null,
  focusRecords: ReadonlyArray<CanvasSubagentRecord> | null = null,
) => buildCanvasGraph({ shells, project, focusKey, focusRecords });

describe("buildCanvasGraph", () => {
  it("builds each root's hierarchy and keeps only its most recent finished agents", () => {
    const finished = Array.from({ length: 10 }, (_, index) =>
      shell(`done-${index}`, {
        parent: "lead",
        status: "completed",
        updatedAt: `2026-01-02T00:0${index}:00.000Z`,
      }),
    );
    const graph = graphOf([
      shell("lead", { status: "running", commandedAt: "2026-01-02T00:00:00.000Z" }),
      ...finished,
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

    expect(graph.roots).toEqual([keyOf("lead")]);
    expect(new Set(graph.children.get(keyOf("lead")))).toEqual(
      new Set([keyOf("live-child"), ...finished.slice(2).map((thread) => keyOf(thread.id))]),
    );
    expect(graph.children.get(keyOf("live-child"))).toEqual([keyOf("grandchild")]);
    expect(graph.nodes.get(keyOf("live-child"))).toMatchObject({
      kind: "delegate",
      state: "working",
      parentKey: keyOf("lead"),
    });
  });

  it("attaches a task run in a linked environment to the thread that delegated it", () => {
    const remoteEnvironment = EnvironmentId.make("env-remote");
    const graph = graphOf([
      shell("lead", { status: "running" }),
      shell("remote-task", {
        status: "running",
        overrides: {
          environmentId: remoteEnvironment,
          projectId: ProjectId.make("remote-project"),
          delegatedFrom: { environmentId, threadId: ThreadId.make("lead"), title: "lead" },
        },
      }),
    ]);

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
      [
        record("task-live", { childThreadId: ThreadId.make("child-thread"), status: "running" }),
        record("task-native", { childThreadId: ThreadId.make("native-thread") }),
        record("task-done", { childThreadId: ThreadId.make("gone-thread") }),
        record("flow", {
          status: "running",
          workflow: {
            phases: [],
            agents: [
              { index: 0, label: "review", state: "completed" as const, result: "ok" },
              { index: 1, label: "verify", state: "running" as const },
            ],
          },
        }),
      ],
    );

    const flowKey = [...graph.nodes.values()].find((node) => node.kind === "workflow")!.key;
    expect(graph.children.get(keyOf("lead"))).toHaveLength(4);
    expect(graph.nodes.get(keyOf("native-thread"))?.state).toBe("done");
    expect(graph.nodes.get(keyOf("child-thread"))).toMatchObject({
      state: "working",
      task: "do task-live",
    });
    expect(graph.nodes.get(keyOf("gone-thread"))).toMatchObject({
      state: "done",
      result: "task-done result",
      threadRef: { environmentId, threadId: "gone-thread" },
    });
    expect((graph.children.get(flowKey) ?? []).map((key) => graph.nodes.get(key)?.state)).toEqual([
      "done",
      "working",
    ]);
  });

  it("orders the roster by the user's latest request and keeps root placement stable", () => {
    const graph = graphOf([
      shell("first", { createdAt: "2026-01-01T00:00:00.000Z" }),
      shell("second", {
        createdAt: "2026-01-02T00:00:00.000Z",
        commandedAt: "2026-01-05T00:00:00.000Z",
      }),
    ]);

    expect(graph.roster).toEqual([keyOf("second"), keyOf("first")]);
    expect(graph.roots).toEqual([keyOf("first"), keyOf("second")]);
  });
});

function boxesOverlap(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.abs(a.x - b.x) < CANVAS_NODE_BOX.halfWidth * 1.7 && Math.abs(a.y - b.y) < 84;
}

describe("layoutCanvasGraph", () => {
  const wide = [
    shell("lead", { status: "running" }),
    ...Array.from({ length: 14 }, (_, index) =>
      shell(`child-${String(index).padStart(2, "0")}`, { parent: "lead", status: "running" }),
    ),
    ...Array.from({ length: 5 }, (_, index) =>
      shell(`deep-${index}`, { parent: "child-03", status: "running" }),
    ),
    shell("leaf", { parent: "deep-2", status: "running" }),
    shell("other-a", { status: "running", createdAt: "2026-01-03T00:00:00.000Z" }),
    shell("other-a-child", { parent: "other-a", status: "running" }),
    shell("other-b", { createdAt: "2026-01-04T00:00:00.000Z" }),
  ];

  it("never overlaps nodes, with satellites expanded or collapsed", () => {
    const graph = graphOf(wide, keyOf("lead"));
    for (const collapsed of [
      resolveCollapsedKeys(graph, keyOf("lead"), new Map()),
      new Set<string>(),
    ]) {
      const placed = [
        ...layoutCanvasGraph(graph, { focusKey: keyOf("lead"), collapsed }).nodes.values(),
      ];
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

  it("turns a spawn, a parent message, a result and a new request into signals", () => {
    const child = shell("child", { parent: "lead", status: "running" });
    const spawned = diffCanvasSignals(graphOf([lead]), graphOf([lead, child]));
    expect(spawned).toEqual([{ type: "delegate", from: keyOf("lead"), to: keyOf("child") }]);

    const briefed = { ...child, latestUserMessageAt: "2026-01-02T00:01:00.000Z" };
    expect(diffCanvasSignals(graphOf([lead, child]), graphOf([lead, briefed]))).toEqual([]);
    const messaged = diffCanvasSignals(
      graphOf([lead, briefed]),
      graphOf([lead, { ...child, latestUserMessageAt: "2026-01-02T00:10:00.000Z" }]),
    );
    expect(messaged).toEqual([{ type: "delegate", from: keyOf("lead"), to: keyOf("child") }]);

    const returned = diffCanvasSignals(
      graphOf([lead, child]),
      graphOf([
        lead,
        shell("child", {
          parent: "lead",
          status: "failed",
          updatedAt: "2026-01-02T00:20:00.000Z",
        }),
      ]),
    );
    expect(returned).toEqual([
      { type: "return", from: keyOf("child"), to: keyOf("lead"), failed: true },
    ]);

    const commanded = diffCanvasSignals(
      graphOf([lead]),
      graphOf([shell("lead", { status: "completed", commandedAt: "2026-01-03T00:00:00.000Z" })]),
    );
    expect(commanded).toEqual([
      { type: "command", key: keyOf("lead") },
      { type: "settle", key: keyOf("lead"), failed: false },
    ]);
  });
});
