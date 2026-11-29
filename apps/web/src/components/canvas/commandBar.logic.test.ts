import { ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  EMPTY_COMMAND_DRAFTS,
  commandSpeechOwnerKey,
  readCommandDraft,
  resolveCommandDispatch,
  resolveCommandTarget,
  resolveLaunchWorkspace,
  writeCommandDraft,
  writeDictatedDraft,
} from "./commandBar.logic";

const codex = ProviderInstanceId.make("codex");
const orchestrator = resolveCommandTarget({ kind: "orchestrator" }, "env:thread-a");
const newDefault = resolveCommandTarget({ kind: "new", instanceId: null }, "env:thread-a");
const newCodex = resolveCommandTarget({ kind: "new", instanceId: codex }, "env:thread-a");

describe("resolveCommandTarget", () => {
  it("keys each recipient separately and falls back to a new agent without an orchestrator", () => {
    expect(orchestrator.key).toBe("orchestrator:env:thread-a");
    expect(resolveCommandTarget({ kind: "orchestrator" }, "env:thread-b").key).toBe(
      "orchestrator:env:thread-b",
    );
    expect(newDefault.key).toBe("new:default");
    expect(newCodex.key).toBe("new:codex");
    expect(resolveCommandTarget({ kind: "orchestrator" }, null)).toEqual(newDefault);
  });
});

describe("command drafts", () => {
  it("restores each target's text on switching back and clears only the submitted target", () => {
    let drafts = writeCommandDraft(EMPTY_COMMAND_DRAFTS, orchestrator.key, "review the PR");
    drafts = writeCommandDraft(drafts, newCodex.key, "fix the flaky test");
    expect(readCommandDraft(drafts, newDefault.key)).toBe("");
    expect(readCommandDraft(drafts, orchestrator.key)).toBe("review the PR");
    expect(readCommandDraft(drafts, newCodex.key)).toBe("fix the flaky test");

    drafts = writeCommandDraft(drafts, newCodex.key, "");
    expect(readCommandDraft(drafts, newCodex.key)).toBe("");
    expect(readCommandDraft(drafts, orchestrator.key)).toBe("review the PR");
  });

  it("lands a transcript only in the draft of the target it was recorded for, unsent", () => {
    const recordedFor = commandSpeechOwnerKey("env", "project", orchestrator.key);
    const showingNew = commandSpeechOwnerKey("env", "project", newDefault.key);
    // Distinct owners are what make the speech hook drop a recording once its target changes.
    expect(recordedFor).not.toBe(showingNew);
    expect(recordedFor).not.toBe(commandSpeechOwnerKey("env", "project", "orchestrator:env:b"));

    const typed = writeCommandDraft(EMPTY_COMMAND_DRAFTS, newDefault.key, "start a new task");
    const dictated = writeDictatedDraft(typed, recordedFor, "summarize the delegates");
    expect(readCommandDraft(dictated, orchestrator.key)).toBe("summarize the delegates");
    expect(readCommandDraft(dictated, newDefault.key)).toBe("start a new task");
    // The transcript waits in the draft: only the user's submit sends and clears it.
    expect([...dictated.keys()].toSorted()).toEqual([newDefault.key, orchestrator.key].toSorted());

    expect(writeDictatedDraft(typed, "not a canvas owner", "stray text")).toBe(typed);
  });
});

describe("resolveCommandDispatch", () => {
  it.each([
    ["idle", false, "queue", true, "auto", "start"],
    ["done", false, "steer", true, "auto", "start"],
    ["working", false, "queue", true, "queue", "queue"],
    ["working", false, "steer", true, "steer", "steer"],
    ["waiting", false, "steer", true, "steer", "steer"],
    ["approval", true, "queue", true, "steer", "steer"],
    ["working", false, "steer", false, "queue", "queue"],
    ["approval", true, "queue", false, "queue", "queue"],
  ] as const)(
    "%s (approvals %s, follow-up %s, can steer %s) sends %s",
    (status, hasPendingApprovals, followUpBehavior, canSteer, dispatchMode, delivery) => {
      expect(
        resolveCommandDispatch({ status, hasPendingApprovals, followUpBehavior, canSteer }),
      ).toEqual({ dispatchMode, delivery });
    },
  );
});

describe("resolveLaunchWorkspace", () => {
  const base = {
    requestedEnvMode: "worktree",
    isScratchProject: false,
    isGitRepo: true,
    refsFailed: false,
    tracksGitRepositories: false,
    defaultBaseBranch: "main",
    plainProjectBaseBranch: "",
    startFromOrigin: false,
  } as const;

  it.each([
    ["a repository in worktree mode", {}, { kind: "worktree", baseBranch: "main" }],
    [
      "origin-first worktrees",
      { startFromOrigin: true },
      { kind: "worktree", startFromOrigin: true },
    ],
    ["local mode", { requestedEnvMode: "local" }, { kind: "local" }],
    ["the project default still loading", { requestedEnvMode: null }, { kind: "pending" }],
    ["refs lookup failed", { isGitRepo: null, refsFailed: true }, { kind: "missing-base" }],
    ["refs still loading", { isGitRepo: null }, { kind: "pending" }],
    ["a repository without a base branch", { defaultBaseBranch: null }, { kind: "missing-base" }],
    ["a folder that is not a repository", { isGitRepo: false }, { kind: "local" }],
    [
      "a plain folder tracking repositories",
      { isGitRepo: false, tracksGitRepositories: true, defaultBaseBranch: null },
      { kind: "worktree", baseBranch: "HEAD" },
    ],
    [
      "a plain folder with a remembered base",
      { isGitRepo: false, tracksGitRepositories: true, plainProjectBaseBranch: "develop" },
      { kind: "worktree", baseBranch: "develop" },
    ],
    ["No project", { isScratchProject: true }, { kind: "local" }],
  ] as const)("%s", (_name, overrides, expected) => {
    expect(resolveLaunchWorkspace({ ...base, ...overrides })).toMatchObject(expected);
  });
});
