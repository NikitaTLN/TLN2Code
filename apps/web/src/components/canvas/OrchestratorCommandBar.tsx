import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { resolveWorktreeRepositorySelection } from "@t3tools/client-runtime/state/thread-repositories";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  DEFAULT_RUNTIME_MODE,
  T3_PROJECT_FILE_NAME,
  type ModelSelection,
  type ProviderInstanceId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ScopedProjectRef,
  type ScopedThreadRef,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveNewThreadEnvMode, resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { truncate } from "@t3tools/shared/String";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { msg, T, useGT } from "gt-react";
import { ArrowUpIcon, ChevronDownIcon, PlusIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useWorktreeRepositoryChoices } from "~/hooks/useWorktreeRepositoryChoices";
import { m } from "~/i18n/messages";
import { resolveNewDraftStartFromOrigin } from "~/lib/chatThreadActions";
import { newMessageId, newThreadId } from "~/lib/utils";
import {
  getDefaultProviderInstanceModel,
  isProviderInstancePickerReady,
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
} from "~/providerInstances";
import { TextFieldSpeechControls, useTextFieldSpeech } from "~/speech/useTextFieldSpeech";
import {
  useQuietThreadProjection,
  useServerConfigs,
  useThreadShellsForProjectRefs,
} from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { usePaginatedBranches } from "~/state/queries";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import {
  useRememberedWorktreeRepositories,
  useWorktreeBaseBranch,
} from "~/worktreeRepositoryChoiceStore";

import { resolveDefaultWorktreeBaseBranch } from "../BranchToolbar.logic";
import { ComposerSurface } from "../chat/ComposerSurface";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getProjectFileQueryAtom } from "../files/projectFilesQueryState";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  commandSpeechOwnerKey,
  EMPTY_COMMAND_DRAFTS,
  orchestratorCanSteer,
  readCommandDraft,
  resolveCommandDispatch,
  resolveCommandTarget,
  resolveLaunchWorkspace,
  writeCommandDraft,
  writeDictatedDraft,
  type CommandDrafts,
  type CommandTargetChoice,
  type LaunchWorkspace,
} from "./commandBar.logic";
import type { CanvasAgentState } from "./orchestrationGraph.logic";

export interface CommandBarOrchestrator {
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly status: CanvasAgentState;
  readonly hasPendingApprovals: boolean;
}

export interface CommandBarVoice {
  readonly phase: "idle" | "preparing" | "recording" | "transcribing" | "post-processing" | "error";
  readonly level: number;
  readonly preview: string | null;
  readonly target: "orchestrator" | "new";
}

/** The model a new agent starts on: the picked provider's default, or the project's. */
function resolveLaunchSelection(input: {
  readonly instanceId: ProviderInstanceId | null;
  readonly project: EnvironmentProject;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: ServerSettings;
}): ModelSelection | null {
  const { instanceId, project, providers, settings } = input;
  if (instanceId !== null) {
    const model = getDefaultProviderInstanceModel(providers, instanceId);
    return model ? { instanceId, model } : null;
  }
  const projectSettings = resolveProjectSettings(settings, project.id, project).settings;
  return resolveNewThreadModelSelection({
    defaultSelection:
      projectSettings.defaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(providers, settings, project.id),
    fallbackSelection: settings.fallbackModelSelection ?? null,
    providers,
    settings,
    projectId: project.id,
    now: Date.now(),
  }).selection;
}

const timestamp = () => new Date().toISOString();
const NO_PROJECT_REFS: ReadonlyArray<ScopedProjectRef> = [];

function statusLabel(status: CanvasAgentState, gt: ReturnType<typeof useGT>): string {
  switch (status) {
    case "working":
      return gt("Working");
    case "connecting":
      return gt("Starting");
    case "waiting":
      return gt("Waiting on agents");
    case "approval":
      return gt("Needs approval");
    case "input":
      return gt("Asked a question");
    case "failed":
      return gt("Failed");
    case "done":
      return gt("Done");
    case "stopped":
      return gt("Stopped");
    case "idle":
      return gt("Idle");
  }
}

function workspaceLabel(workspace: LaunchWorkspace, gt: ReturnType<typeof useGT>): string {
  switch (workspace.kind) {
    case "local":
      return gt("Local");
    case "worktree":
      return gt("New worktree from {branch}", { branch: workspace.baseBranch });
    case "refs-error":
      return gt("Unavailable");
    case "pending":
      return gt("Checking the workspace…");
    case "missing-base":
      return gt("No base branch for a new worktree. Pick one in a new thread first.");
  }
}

/**
 * Where the user talks to the orchestrator. Dictation fills the field and the user sends it, the
 * same rule as every other voice input: speech alone never starts a turn.
 */
export function OrchestratorCommandBar({
  project,
  orchestrator,
  onVoiceChange,
  onLaunched,
  onReviewApproval,
}: {
  readonly project: EnvironmentProject;
  readonly orchestrator: CommandBarOrchestrator | null;
  /** The live dictation state, so the canvas can draw it on the orchestrator it is meant for. */
  readonly onVoiceChange: (voice: CommandBarVoice | null) => void;
  readonly onReviewApproval: () => void;
  readonly onLaunched: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const { environmentId } = project;
  const [drafts, setDrafts] = useState<CommandDrafts>(EMPTY_COMMAND_DRAFTS);
  const [sending, setSending] = useState(false);
  const [chosen, setChosen] = useState<CommandTargetChoice>({ kind: "orchestrator" });
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const serverConfig = useServerConfigs().get(environmentId);
  const settings = serverConfig?.settings;
  const followUpBehavior = useClientSettings((client) => client.followUpBehavior);
  const readyProviders = settings
    ? providerInstanceEntriesFor(providers, settings, project.id).filter(
        isProviderInstancePickerReady,
      )
    : [];
  const target = resolveCommandTarget(
    chosen,
    orchestrator === null ? null : threadKey(orchestrator.ref),
  );
  const text = readCommandDraft(drafts, target.key);
  const setText = (value: string) =>
    setDrafts((current) => writeCommandDraft(current, target.key, value));
  const chosenProvider =
    target.kind === "new" && target.instanceId !== null
      ? readyProviders.find((entry) => entry.instanceId === target.instanceId)
      : undefined;
  const locked = sending || !canOperate;

  const orchestratorProjection = useQuietThreadProjection(
    target.kind === "orchestrator" && orchestrator !== null ? orchestrator.ref : null,
  );
  const dispatch =
    target.kind === "orchestrator" && orchestrator !== null
      ? resolveCommandDispatch({
          status: orchestrator.status,
          hasPendingApprovals: orchestrator.hasPendingApprovals,
          followUpBehavior,
          canSteer: orchestratorCanSteer(orchestratorProjection?.projection ?? null),
        })
      : null;

  // The workspace a new agent gets, read only while the bar targets a new agent.
  const launching = target.kind === "new";
  const baseProjectSettings = settings
    ? resolveProjectSettings(settings, project.id, project)
    : null;
  const readsProjectFile = launching && baseProjectSettings?.settings.defaultThreadEnvMode === null;
  const projectFileQuery = useEnvironmentQuery(
    readsProjectFile
      ? getProjectFileQueryAtom(environmentId, project.workspaceRoot, T3_PROJECT_FILE_NAME)
      : null,
  );
  const projectFile = !readsProjectFile
    ? null
    : projectFileQuery.data !== null
      ? projectFileQuery.data.exists === false || projectFileQuery.data.truncated
        ? null
        : parseT3ProjectFile(projectFileQuery.data.contents)
      : projectFileQuery.error !== null
        ? null
        : undefined;
  const projectShells = useThreadShellsForProjectRefs(
    launching ? [scopeProjectRef(environmentId, project.id)] : NO_PROJECT_REFS,
  );
  const projectSettings =
    settings && projectFile !== undefined
      ? resolveProjectSettings(settings, project.id, project, projectFile)
      : null;
  const requestedEnvMode = projectSettings
    ? resolveNewThreadEnvMode({
        projectSettings,
        workspaceRoot: project.workspaceRoot,
        newProjectsRoot: serverConfig?.newProjectsRoot,
        projectHasThreads: orchestrator !== null || projectShells.length > 0,
      })
    : null;
  const branchRefs = usePaginatedBranches({
    environmentId,
    cwd: launching && requestedEnvMode === "worktree" ? project.workspaceRoot : null,
    query: "",
  });
  const repositoryChoices = useWorktreeRepositoryChoices(launching ? project : null);
  const remembered = useRememberedWorktreeRepositories(launching ? project : null);
  const repositories = resolveWorktreeRepositorySelection({
    choices: repositoryChoices.choices,
    chosen: remembered,
  }).strategyRepositories;
  const plainProjectBaseBranch = useWorktreeBaseBranch(launching ? project : null);
  const workspace = launching
    ? resolveLaunchWorkspace({
        requestedEnvMode,
        isScratchProject: isScratchProject(project, serverConfig?.scratchWorkspaceRoot),
        isGitRepo: branchRefs.data?.isRepo ?? null,
        refsFailed: branchRefs.error !== null,
        tracksGitRepositories: repositoryChoices.tracksGitRepositories,
        defaultBaseBranch: resolveDefaultWorktreeBaseBranch(branchRefs.refs),
        plainProjectBaseBranch,
        startFromOrigin: resolveNewDraftStartFromOrigin({
          envMode: requestedEnvMode ?? "local",
          newWorktreesStartFromOrigin:
            projectSettings?.settings.newWorktreesStartFromOrigin ?? false,
        }),
      })
    : null;
  const launchBlocked =
    workspace !== null &&
    (workspace.kind === "pending" ||
      workspace.kind === "missing-base" ||
      workspace.kind === "refs-error");

  const speechOwnerKey = commandSpeechOwnerKey(environmentId, project.id, target.key);
  const speech = useTextFieldSpeech({
    environmentId,
    projectId: project.id,
    ownerKey: speechOwnerKey,
    text,
    textareaRef,
    onTextChange: (value) =>
      setDrafts((current) => writeDictatedDraft(current, speechOwnerKey, value)),
    disabled: locked,
    offerSetup: true,
  });

  const voicePhase = speech.state.phase;
  const voiceLevel = Math.min(1, speech.level);
  const voicePreview = speech.preview
    ? `${speech.preview.committed}${speech.preview.tentative}`.trim() || null
    : null;
  const reportVoice = useEffectEvent((voice: CommandBarVoice | null) => onVoiceChange(voice));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the live microphone state to the page, which draws it on the canvas outside React
  useEffect(() => {
    reportVoice(
      voicePhase === "idle"
        ? null
        : { phase: voicePhase, level: voiceLevel, preview: voicePreview, target: target.kind },
    );
  }, [voicePhase, voiceLevel, voicePreview, target.kind]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the canvas's dictation feedback when the bar unmounts mid-recording
  useEffect(() => () => reportVoice(null), []);

  const needsApproval =
    target.kind === "orchestrator" && orchestrator?.hasPendingApprovals === true;
  const submit = async (draft: string) => {
    const body = draft.trim();
    if (needsApproval) {
      onReviewApproval();
      return;
    }
    if (body.length === 0 || locked) return;
    const sentKey = target.key;
    const message = {
      messageId: newMessageId(),
      role: "user" as const,
      text: body,
      attachments: [],
    };
    let launched: ScopedThreadRef | null = null;
    let result;
    if (target.kind === "orchestrator" && orchestrator !== null) {
      setSending(true);
      result = await startTurn({
        environmentId: orchestrator.ref.environmentId,
        input: {
          threadId: orchestrator.ref.threadId,
          message,
          runtimeMode: orchestrator.runtimeMode,
          interactionMode: orchestrator.interactionMode,
          ...(dispatch !== null ? { dispatchMode: dispatch.dispatchMode } : {}),
        },
      });
    } else {
      if (workspace === null || launchBlocked) return;
      const modelSelection = settings
        ? resolveLaunchSelection({
            instanceId: target.kind === "new" ? target.instanceId : null,
            project,
            providers,
            settings,
          })
        : null;
      if (modelSelection === null || !settings) {
        toastManager.add({
          type: "error",
          title: m(msg("No provider is ready to start an agent")),
          description: m(msg("Sign in to a provider in Settings, then try again.")),
        });
        return;
      }
      setSending(true);
      const runtimeMode =
        resolveProjectSettings(settings, project.id, project).settings.defaultRuntimeMode ??
        DEFAULT_RUNTIME_MODE;
      const threadId = newThreadId();
      const createdAt = timestamp();
      const title = truncate(body);
      const worktree = workspace.kind === "worktree" ? workspace : null;
      launched = scopeThreadRef(environmentId, threadId);
      result = await startTurn({
        environmentId,
        input: {
          threadId,
          message,
          modelSelection,
          titleSeed: title,
          runtimeMode,
          interactionMode: "default",
          bootstrap: {
            createThread: {
              projectId: project.id,
              title,
              modelSelection,
              runtimeMode,
              interactionMode: "default",
              branch: worktree?.baseBranch ?? null,
              worktreePath: null,
              createdAt,
            },
            ...(worktree !== null
              ? {
                  prepareWorktree: {
                    projectCwd: project.workspaceRoot,
                    baseBranch: worktree.baseBranch,
                    ...(repositories ? { repositories } : {}),
                    ...(worktree.startFromOrigin ? { startFromOrigin: true } : {}),
                  },
                  runSetupScript: true,
                }
              : {}),
          },
          createdAt,
        },
      });
    }
    setSending(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: m(msg("The request could not be sent")),
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
      });
      return;
    }
    setDrafts((current) => writeCommandDraft(current, sentKey, ""));
    if (launched !== null) {
      setChosen({ kind: "orchestrator" });
      onLaunched(launched);
    }
  };
  const submitAfterDictation = () => speech.submitAfterDictation((draft) => void submit(draft));
  const submitDisabled =
    speech.preparing ||
    (text.trim().length === 0 && !speech.blocksSubmission) ||
    locked ||
    launchBlocked;

  const targetLabel =
    target.kind === "orchestrator" && orchestrator !== null
      ? orchestrator.title
      : chosenProvider
        ? gt("New {provider} agent", { provider: chosenProvider.displayName })
        : gt("New agent");
  const deliveryLabel =
    dispatch === null || needsApproval
      ? null
      : dispatch.delivery === "queue"
        ? gt("will queue")
        : dispatch.delivery === "steer"
          ? gt("will steer")
          : null;

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 px-3 pb-4">
      <ComposerSurface.Shell className="pointer-events-auto max-w-2xl">
        <ComposerSurface.Host>
          <form
            className="relative z-10 flex flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              submitAfterDictation();
            }}
          >
            <textarea
              ref={textareaRef}
              rows={1}
              className="field-sizing-content max-h-40 min-h-[1lh] w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-base text-foreground outline-none wrap-anywhere placeholder:text-muted-foreground/70 disabled:opacity-64 sm:text-sm"
              aria-label={
                target.kind === "orchestrator"
                  ? gt("Message the orchestrator")
                  : gt("Describe the work for a new agent")
              }
              placeholder={
                !canOperate
                  ? gt("This connection cannot send requests.")
                  : target.kind === "orchestrator"
                    ? gt("Tell the orchestrator what to do")
                    : gt("Describe the work for a new agent")
              }
              value={text}
              disabled={locked}
              readOnly={speech.freezesEditor}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  if (!event.repeat) submitAfterDictation();
                }
              }}
            />
            <div className="flex flex-wrap items-center gap-2 px-2.5 pb-2.5">
              <Menu>
                {/* A recording belongs to its target, so the target stays put until it ends. */}
                <MenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="compact"
                      disabled={locked || speech.blocksSubmission}
                    />
                  }
                  className="max-w-56 min-w-0"
                >
                  {target.kind === "new" ? <PlusIcon aria-hidden /> : null}
                  <span className="truncate">{targetLabel}</span>
                  <ChevronDownIcon aria-hidden className="opacity-60" />
                </MenuTrigger>
                <MenuPopup align="start" side="top">
                  {orchestrator !== null ? (
                    <>
                      <MenuGroup>
                        <MenuGroupLabel>
                          <T>Send to</T>
                        </MenuGroupLabel>
                        <MenuItem onClick={() => setChosen({ kind: "orchestrator" })}>
                          <span className="max-w-64 truncate">{orchestrator.title}</span>
                        </MenuItem>
                      </MenuGroup>
                      <MenuSeparator />
                    </>
                  ) : null}
                  <MenuGroup>
                    <MenuGroupLabel>
                      <T>Start a new agent</T>
                    </MenuGroupLabel>
                    <MenuItem onClick={() => setChosen({ kind: "new", instanceId: null })}>
                      <PlusIcon aria-hidden />
                      <T>Project default</T>
                    </MenuItem>
                    {readyProviders.map((entry) => (
                      <MenuItem
                        key={entry.instanceId}
                        onClick={() => setChosen({ kind: "new", instanceId: entry.instanceId })}
                      >
                        <ProviderInstanceIcon
                          driverKind={entry.driverKind}
                          displayName={entry.displayName}
                          accentColor={entry.accentColor}
                          acpRegistryAgentId={entry.acpRegistryAgentId}
                          acpRegistryIconUrl={entry.acpRegistryIconUrl}
                          showBadge={false}
                          size="compact"
                        />
                        <span className="truncate">{entry.displayName}</span>
                      </MenuItem>
                    ))}
                  </MenuGroup>
                </MenuPopup>
              </Menu>
              <span
                className={
                  workspace?.kind === "missing-base" || workspace?.kind === "refs-error"
                    ? "min-w-0 flex-1 truncate text-xs text-destructive"
                    : "min-w-0 flex-1 truncate text-xs text-muted-foreground"
                }
                aria-live="polite"
              >
                {orchestrator !== null && target.kind === "orchestrator"
                  ? deliveryLabel === null
                    ? statusLabel(orchestrator.status, gt)
                    : gt("{status} · {delivery}", {
                        status: statusLabel(orchestrator.status, gt),
                        delivery: deliveryLabel,
                      })
                  : workspace !== null
                    ? workspace.kind === "refs-error"
                      ? (thrownErrorMessage(branchRefs.error, m) ?? workspaceLabel(workspace, gt))
                      : workspaceLabel(workspace, gt)
                    : null}
              </span>
              {needsApproval && (
                <Button variant="outline" size="compact" onClick={onReviewApproval} type="button">
                  {gt("Needs approval")}
                </Button>
              )}
              <TextFieldSpeechControls speech={speech} disabled={locked} />
              <button
                type="submit"
                className="flex size-8 items-center justify-center rounded-full bg-message-action text-message-action-foreground shadow-xs transition-all duration-150 enabled:cursor-pointer enabled:shadow-message-action/24 enabled:inset-shadow-control-highlight hover:scale-105 hover:bg-message-action-hover active:shadow-none active:inset-shadow-control-pressed disabled:pointer-events-none disabled:bg-foreground/12 disabled:text-muted-foreground disabled:shadow-none"
                disabled={submitDisabled || needsApproval}
                aria-label={sending ? gt("Sending request") : gt("Send request")}
              >
                {sending ? (
                  <Spinner size="sm" aria-hidden />
                ) : (
                  <ArrowUpIcon aria-hidden className="size-4" />
                )}
              </button>
            </div>
          </form>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>
  );
}
