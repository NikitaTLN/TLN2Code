import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { page } from "vite-plus/test/browser";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { selectThreadDiffPanelSelection, useDiffPanelStore } from "~/diffPanelStore";
import {
  selectActiveRightPanelSurface,
  selectActiveRightPanel,
  useRightPanelStore,
} from "~/rightPanelStore";
import { AgentInspector } from "./AgentInspector";
import type { CanvasNode } from "./orchestrationGraph.logic";

const ref = { environmentId: EnvironmentId.make("remote"), threadId: ThreadId.make("child") };
const trackedRef = { ...ref, threadId: ThreadId.make("tracked-child") };
const runId = RunId.make("recorded");
const projectId = ProjectId.make("project");
const cwd = "/worktrees/child";
const node: CanvasNode = {
  key: "child",
  threadRef: ref,
  environmentId: ref.environmentId,
  kind: "delegate",
  title: "Child",
  state: "idle",
  parentKey: "root",
  providerInstanceId: null,
  driver: null,
  model: null,
  task: null,
  result: null,
  progress: null,
  messageMark: null,
  commandMark: null,
  order: "",
  updatedAt: "2026-11-29T00:00:00Z",
  startedAt: null,
  completedAt: null,
  error: null,
};

const replyRef = { ...ref, threadId: ThreadId.make("stream") };
const taskCwd = "/tasks/child";
const repositories = ["api", "client"].map((name) => ({
  repositoryPath: `/projects/${name}`,
  name,
  worktreePath: `${taskCwd}/${name}`,
}));
const editedRef = { ...ref, threadId: ThreadId.make("edited") };
const editedCwd = "/worktrees/edited";
const mutation = Atom.make<string | null>(null);
const diskFile = Atom.make<string | undefined>(undefined).pipe(Atom.keepAlive);
const reply = Atom.make("First chunk");
const replyProjection = {
  projection: {
    messages: [{ role: "assistant", id: "message", text: "First chunk", streaming: true }],
    visibleTurnItems: [
      { item: { id: "item", type: "assistant_message", messageId: "message", streaming: true } },
    ],
    plans: [],
    runs: [],
    checkpoints: [],
    checkpointScopes: [],
  },
};

vi.mock("../chat/ChildThreadApprovals", () => ({ ThreadApprovalCard: () => null }));
vi.mock("~/state/threads", async (original) => {
  const actual = await original<typeof import("~/state/threads")>();
  return {
    ...actual,
    environmentThreadDetails: {
      ...actual.environmentThreadDetails,
      workspaceMutationIdAtom: () => mutation,
    },
  };
});
vi.mock("~/state/entities", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  useThreadShell: () => null,
  useQuietThreadShell: (thread: ScopedThreadRef) => ({
    projectId,
    worktreePath:
      thread.threadId === trackedRef.threadId
        ? taskCwd
        : thread.threadId === editedRef.threadId
          ? editedCwd
          : cwd,
    source: {},
  }),
  useQuietThreadProjection: (thread: ScopedThreadRef) =>
    thread.threadId === replyRef.threadId ? replyProjection : null,
  useAssistantMessageText: (thread: ScopedThreadRef, itemId?: string) => {
    const text = useAtomValue(reply);
    return thread?.threadId === replyRef.threadId && itemId === "item" ? text : null;
  },
  useServerConfigs: () => new Map([[ref.environmentId, {}]]),
  useProject: () => ({
    id: projectId,
    environmentId: ref.environmentId,
    workspaceRoot: "/project",
    trackedFolders: repositories,
  }),
  useThreadStatus: () => "live",
  useThreadError: () => null,
  useThreadCheckpointSummaries: (thread: ScopedThreadRef) =>
    thread.threadId === trackedRef.threadId
      ? [
          {
            runId,
            checkpointRef: "recorded",
            checkpointTurnCount: 2,
            status: "missing",
            files: [],
            repositories: [
              {
                scopeId: "library",
                name: "Library",
                files: [{ path: "nested.ts", additions: 1, deletions: 2 }],
              },
            ],
          },
        ]
      : [],
  useTimelineVisibleTurnItems: () => [],
}));
vi.mock("~/state/filesystem", async (original) => {
  const actual = await original<typeof import("~/state/filesystem")>();
  return {
    ...actual,
    useFilesystemReadAccess: () => ({ canReadFiles: true }),
    filesystemEnvironment: {
      ...actual.filesystemEnvironment,
      taskFolder: ({ input }: { input: { worktreePath: string } }) =>
        Atom.make(
          AsyncResult.success({
            taskFolder:
              input.worktreePath === taskCwd ? { repositories, projectIsWorktree: false } : null,
          }),
        ),
    },
  };
});
function checkoutStatus(path: string, file?: string) {
  return AsyncResult.success({
    isRepo: path !== taskCwd,
    refName: "child",
    hasWorkingTreeChanges: file !== undefined,
    workingTree: {
      files: file ? [{ path: file, insertions: 3, deletions: 1 }] : [],
      insertions: file ? 3 : 0,
      deletions: file ? 1 : 0,
    },
  });
}
const statuses = Atom.family((path: string) => {
  const repository = repositories.find((repo) => repo.worktreePath === path);
  return Atom.make(
    checkoutStatus(
      path,
      repository ? `${repository.name}.ts` : path === cwd ? "unsaved.ts" : undefined,
    ),
  );
});
vi.mock("~/state/vcs", () => ({
  vcsEnvironment: {
    status: ({ environmentId, input }: { environmentId: string; input: { cwd: string } }) =>
      environmentId === ref.environmentId ? statuses(input.cwd) : Atom.make(AsyncResult.initial()),
    refreshStatus: {
      label: "refresh local status",
      run: (
        registry: AtomRegistry.AtomRegistry,
        {
          environmentId,
          input,
        }: { environmentId: string; input: { cwd: string; localOnly?: boolean } },
      ) =>
        Effect.sync(() => {
          if (environmentId === ref.environmentId && input.localOnly && input.cwd === editedCwd) {
            registry.set(statuses(input.cwd), checkoutStatus(input.cwd, registry.get(diskFile)));
          }
        }),
    },
  },
}));

function inspector(
  threadRef: ScopedThreadRef,
  onOpenThread = vi.fn(),
  overrides: Partial<CanvasNode> = {},
) {
  return (
    <AgentInspector
      node={{ ...node, threadRef, ...overrides }}
      entries={new Map()}
      canFocus={false}
      onFocus={vi.fn()}
      onClose={vi.fn()}
      onOpenThread={onOpenThread}
    />
  );
}

function restorePanelStores() {
  const diff = useDiffPanelStore.getState();
  const panel = useRightPanelStore.getState();
  return {
    [Symbol.dispose]() {
      useDiffPanelStore.setState(diff, true);
      useRightPanelStore.setState(panel, true);
    },
  };
}

it.each([
  { thread: ref, file: "unsaved.ts", button: "Review changes", selection: { kind: "unstaged" } },
  {
    thread: trackedRef,
    file: "nested.ts",
    button: "Review turn 2",
    selection: { kind: "turn", turnId: runId },
  },
])(
  "opens the corresponding diff for $file in the selected thread",
  async ({ thread, file, button, selection }) => {
    using _stores = restorePanelStores();
    await using screen = await render(inspector(thread));
    await screen.getByRole("button", { name: "Changes" }).click();
    await expect.element(screen.getByText(file)).toBeVisible();
    await screen.getByRole("button", { name: button, exact: true }).click();
    expect(
      selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, thread),
    ).toMatchObject(selection);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, thread)).toBe("diff");
  },
);

it("refreshes a clean checkout when a tool edits a file without changing Git metadata", async () => {
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  await using screen = await render(
    <RegistryContext value={registry}>{inspector(editedRef)}</RegistryContext>,
  );
  await screen.getByRole("button", { name: "Changes" }).click();
  await expect.element(screen.getByText("Working tree is clean.")).toBeVisible();
  registry.set(diskFile, "edited.ts");
  await act(() => registry.set(mutation, "edit"));
  await expect.element(screen.getByText("edited.ts")).toBeVisible();
  registry.set(diskFile, undefined);
  using _now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 20_000);
  await act(() => window.dispatchEvent(new Event("focus")));
  await expect.element(screen.getByText("Working tree is clean.")).toBeVisible();
});

it("reviews the chosen repository inside a plain task folder", async () => {
  using _stores = restorePanelStores();
  const open = vi.fn();
  await using screen = await render(inspector(trackedRef, open));
  await screen.getByRole("button", { name: "Changes" }).click();
  await expect.element(screen.getByText("api.ts")).toBeVisible();
  await screen.getByRole("combobox").click();
  await page.getByRole("option", { name: "client" }).click();
  await expect.element(screen.getByText("client.ts")).toBeVisible();
  await screen.getByRole("button", { name: "Review changes", exact: true }).click();
  expect(open).toHaveBeenCalledWith(trackedRef);
  expect(
    selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, trackedRef),
  ).toMatchObject({ kind: "unstaged" });
  expect(
    useDiffPanelStore.getState().gitRepositoryPathByThreadKey[scopedThreadKey(trackedRef)],
  ).toBe("/projects/client");
});

it("updates the latest reply while the selected message streams", async () => {
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  await using screen = await render(
    <RegistryContext value={registry}>{inspector(replyRef)}</RegistryContext>,
  );
  await expect.element(screen.getByText("First chunk")).toBeVisible();
  await act(() => registry.set(reply, "First chunk and second chunk"));
  await expect.element(screen.getByText("First chunk and second chunk")).toBeVisible();
});

it("opens an overview file at its line in the selected thread", async () => {
  using _stores = restorePanelStores();
  const open = vi.fn();
  await using screen = await render(
    inspector(ref, open, { result: "[Notes](/elsewhere/notes.md:9)" }),
  );
  await screen.getByRole("link").click();
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, ref),
  ).toMatchObject({
    kind: "file",
    relativePath: "/elsewhere/notes.md",
    revealLine: 9,
  });
  expect(open).toHaveBeenCalledExactlyOnceWith(ref);
});
