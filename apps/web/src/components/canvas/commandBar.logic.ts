import {
  resolveComposerDispatchMode,
  type ComposerDispatchMode,
} from "@t3tools/client-runtime/state/composer-dispatch";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  resolveActiveThreadRun,
  threadCanSteer,
} from "@t3tools/client-runtime/state/thread-workflows";
import type { ProviderInstanceId, ThreadEnvMode } from "@t3tools/contracts";
import { resolveSendEnvMode } from "@t3tools/shared/projectSettings";

import { planComposerTurn } from "../ChatView.logic";
import type { CanvasAgentState } from "./orchestrationGraph.logic";

/** What the user picked in the bar's menu, before it is bound to a thread. */
export type CommandTargetChoice =
  | { readonly kind: "orchestrator" }
  | { readonly kind: "new"; readonly instanceId: ProviderInstanceId | null };

export type CommandTarget =
  | { readonly kind: "orchestrator"; readonly threadKey: string; readonly key: string }
  | { readonly kind: "new"; readonly instanceId: ProviderInstanceId | null; readonly key: string };

/** Binds the choice to the canvas's orchestrator; without one, the bar starts a new agent. */
export function resolveCommandTarget(
  choice: CommandTargetChoice,
  orchestratorThreadKey: string | null,
): CommandTarget {
  if (choice.kind === "orchestrator" && orchestratorThreadKey !== null) {
    return {
      kind: "orchestrator",
      threadKey: orchestratorThreadKey,
      key: `orchestrator:${orchestratorThreadKey}`,
    };
  }
  const instanceId = choice.kind === "new" ? choice.instanceId : null;
  return { kind: "new", instanceId, key: `new:${instanceId ?? "default"}` };
}

/** One draft per target key; a target with no text has no entry. */
export type CommandDrafts = ReadonlyMap<string, string>;

export const EMPTY_COMMAND_DRAFTS: CommandDrafts = new Map();

export function readCommandDraft(drafts: CommandDrafts, targetKey: string): string {
  return drafts.get(targetKey) ?? "";
}

export function writeCommandDraft(
  drafts: CommandDrafts,
  targetKey: string,
  text: string,
): CommandDrafts {
  if (readCommandDraft(drafts, targetKey) === text) return drafts;
  const next = new Map(drafts);
  if (text.length === 0) next.delete(targetKey);
  else next.set(targetKey, text);
  return next;
}

const SPEECH_OWNER_PREFIX = "orchestration-canvas";

/**
 * The speech hook drops a transcript whose owner is no longer on screen, so keying the owner by
 * target keeps a recording out of every other target's draft.
 */
export function commandSpeechOwnerKey(
  environmentId: string,
  projectId: string,
  targetKey: string,
): string {
  return JSON.stringify([SPEECH_OWNER_PREFIX, environmentId, projectId, targetKey]);
}

function targetKeyOfSpeechOwner(ownerKey: string): string | null {
  try {
    const parsed: unknown = JSON.parse(ownerKey);
    return Array.isArray(parsed) &&
      parsed.length === 4 &&
      parsed[0] === SPEECH_OWNER_PREFIX &&
      typeof parsed[3] === "string"
      ? parsed[3]
      : null;
  } catch {
    return null;
  }
}

/** A finished dictation edits the draft of the target it was recorded for, and sends nothing. */
export function writeDictatedDraft(
  drafts: CommandDrafts,
  ownerKey: string,
  text: string,
): CommandDrafts {
  const targetKey = targetKeyOfSpeechOwner(ownerKey);
  return targetKey === null ? drafts : writeCommandDraft(drafts, targetKey, text);
}

export type CommandDelivery = "start" | "queue" | "steer";

/** The states where the thread has a turn in flight that a send would queue behind or steer. */
const RUNNING_STATES: ReadonlySet<CanvasAgentState> = new Set([
  "working",
  "connecting",
  "waiting",
  "approval",
  "input",
]);

/**
 * The composer's rule for a running thread: the user's follow-up setting, and steering while
 * approvals wait, since a send there redirects the agent instead of waiting behind it.
 */
export function resolveCommandDispatch(input: {
  readonly status: CanvasAgentState;
  readonly hasPendingApprovals: boolean;
  readonly followUpBehavior: "queue" | "steer";
  readonly canSteer: boolean;
}): { readonly dispatchMode: ComposerDispatchMode; readonly delivery: CommandDelivery } {
  const dispatchMode = resolveComposerDispatchMode({
    running: RUNNING_STATES.has(input.status),
    alternateModifier: false,
    activeTurnDefault: input.hasPendingApprovals ? "steer" : input.followUpBehavior,
    canSteer: input.canSteer,
  });
  return {
    dispatchMode,
    delivery: dispatchMode === "auto" ? "start" : dispatchMode === "queue" ? "queue" : "steer",
  };
}

/** `threadCanSteer` for a thread the canvas only knows by its loaded structure. */
export function orchestratorCanSteer(projection: ThreadStructure | null): boolean {
  if (projection === null) return true;
  const activeRunId = resolveActiveThreadRun(projection)?.id ?? null;
  return threadCanSteer(projection, {
    compactCommandIsActive: false,
    compactionRunning:
      activeRunId !== null &&
      projection.visibleTurnItems.some(
        ({ item }) =>
          item.type === "compaction" && item.runId === activeRunId && item.status === "running",
      ),
    activeRunId,
  });
}

export type LaunchWorkspace =
  | { readonly kind: "local" }
  | { readonly kind: "worktree"; readonly baseBranch: string; readonly startFromOrigin: boolean }
  | { readonly kind: "pending" }
  | { readonly kind: "refs-error" }
  | { readonly kind: "missing-base" };

/** Where a new agent runs, decided the way the composer decides it for a fresh draft. */
export function resolveLaunchWorkspace(input: {
  /** The project's default for new threads (`resolveNewThreadEnvMode`), or null while it loads. */
  readonly requestedEnvMode: ThreadEnvMode | null;
  readonly isScratchProject: boolean;
  /** Null while the project's refs load. */
  readonly isGitRepo: boolean | null;
  readonly refsFailed: boolean;
  readonly tracksGitRepositories: boolean;
  /** The branch the composer's branch picker defaults a new worktree to. */
  readonly defaultBaseBranch: string | null;
  readonly plainProjectBaseBranch: string;
  readonly startFromOrigin: boolean;
}): LaunchWorkspace {
  if (input.requestedEnvMode === null) return { kind: "pending" };
  if (input.requestedEnvMode === "local" || input.isScratchProject) return { kind: "local" };
  if (input.refsFailed) return { kind: "refs-error" };
  if (input.isGitRepo === null) return { kind: "pending" };
  const sendEnvMode = resolveSendEnvMode({
    requestedEnvMode: input.requestedEnvMode,
    isGitRepo: input.isGitRepo,
    tracksGitRepositories: input.tracksGitRepositories,
  });
  const plan = planComposerTurn({
    messageText: "",
    sendQueuesBehindSetup: false,
    isServerThread: false,
    activeMessageCount: 0,
    sendEnvMode,
    worktreePath: null,
    activeThreadBranch: input.defaultBaseBranch,
    projectIsGitRepo: input.isGitRepo,
    plainProjectBaseBranch: input.plainProjectBaseBranch,
    isScratchProject: false,
    resumeCompactionTokens: null,
    keepFullHistory: false,
    phase: "ready",
    dispatchMode: "auto",
    freshContext: false,
  });
  if (plan.missingWorktreeBaseBranch) return { kind: "missing-base" };
  return plan.baseBranchForWorktree === null
    ? { kind: "local" }
    : {
        kind: "worktree",
        baseBranch: plan.baseBranchForWorktree,
        startFromOrigin: input.startFromOrigin,
      };
}
