import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  DEFAULT_RUNTIME_MODE,
  type ModelSelection,
  type ProviderInstanceId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ScopedThreadRef,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { truncate } from "@t3tools/shared/String";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { msg, T, useGT } from "gt-react";
import { ArrowUpIcon, ChevronDownIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";

import { m } from "~/i18n/messages";
import { newMessageId, newThreadId } from "~/lib/utils";
import {
  getDefaultProviderInstanceModel,
  isProviderInstancePickerReady,
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
} from "~/providerInstances";
import { TextFieldSpeechControls, useTextFieldSpeech } from "~/speech/useTextFieldSpeech";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

import { ComposerSurface } from "../chat/ComposerSurface";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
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

export interface CommandBarOrchestrator {
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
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

type CommandTarget =
  | { readonly kind: "orchestrator" }
  | { readonly kind: "new"; readonly instanceId: ProviderInstanceId | null };

/**
 * Where the user talks to the orchestrator. Dictation fills the field and the user sends it, the
 * same rule as every other voice input: speech alone never starts a turn.
 */
export function OrchestratorCommandBar({
  project,
  orchestrator,
  voiceTargetRef,
  onLaunched,
}: {
  readonly project: EnvironmentProject;
  readonly orchestrator: CommandBarOrchestrator | null;
  /** The canvas viewport; it shows the microphone level around the orchestrator. */
  readonly voiceTargetRef: RefObject<HTMLDivElement | null>;
  readonly onLaunched: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const { environmentId } = project;
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [chosen, setChosen] = useState<CommandTarget>({ kind: "orchestrator" });
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const settings = useServerConfigs().get(environmentId)?.settings;
  const readyProviders = settings
    ? providerInstanceEntriesFor(providers, settings, project.id).filter(
        isProviderInstancePickerReady,
      )
    : [];
  const target: CommandTarget =
    orchestrator === null && chosen.kind === "orchestrator"
      ? { kind: "new", instanceId: null }
      : chosen;
  const chosenProvider =
    target.kind === "new" && target.instanceId !== null
      ? readyProviders.find((entry) => entry.instanceId === target.instanceId)
      : undefined;
  const locked = sending || !canOperate;

  const speech = useTextFieldSpeech({
    environmentId,
    projectId: project.id,
    ownerKey: JSON.stringify(["orchestration-canvas", environmentId, project.id]),
    text,
    textareaRef,
    onTextChange: setText,
    disabled: locked,
    offerSetup: true,
  });
  const voicePhase = speech.state.phase;
  const voiceLevel = speech.level;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the live microphone level onto the canvas, which draws it around the orchestrator in CSS
  useEffect(() => {
    const viewport = voiceTargetRef.current;
    if (!viewport) return;
    if (voicePhase === "recording") {
      viewport.dataset.voice = "recording";
      viewport.style.setProperty("--canvas-voice-level", String(Math.min(1, voiceLevel)));
    } else {
      delete viewport.dataset.voice;
      viewport.style.removeProperty("--canvas-voice-level");
    }
  }, [voiceLevel, voicePhase, voiceTargetRef]);

  const submit = async (draft: string) => {
    const body = draft.trim();
    if (body.length === 0 || locked) return;
    const message = {
      messageId: newMessageId(),
      role: "user" as const,
      text: body,
      attachments: [],
    };
    let launched: ScopedThreadRef | null = null;
    setSending(true);
    let result;
    if (target.kind === "orchestrator" && orchestrator !== null) {
      result = await startTurn({
        environmentId: orchestrator.ref.environmentId,
        input: {
          threadId: orchestrator.ref.threadId,
          message,
          runtimeMode: orchestrator.runtimeMode,
          interactionMode: orchestrator.interactionMode,
        },
      });
    } else {
      const modelSelection = settings
        ? resolveLaunchSelection({
            instanceId: target.kind === "new" ? target.instanceId : null,
            project,
            providers,
            settings,
          })
        : null;
      if (modelSelection === null || !settings) {
        setSending(false);
        toastManager.add({
          type: "error",
          title: m(msg("No provider is ready to start an agent")),
          description: m(msg("Sign in to a provider in Settings, then try again.")),
        });
        return;
      }
      const runtimeMode =
        resolveProjectSettings(settings, project.id, project).settings.defaultRuntimeMode ??
        DEFAULT_RUNTIME_MODE;
      const threadId = newThreadId();
      const createdAt = timestamp();
      const title = truncate(body);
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
              branch: null,
              worktreePath: null,
              createdAt,
            },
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
    setText("");
    if (launched !== null) {
      setChosen({ kind: "orchestrator" });
      onLaunched(launched);
    }
  };
  const submitAfterDictation = () => speech.submitAfterDictation((draft) => void submit(draft));
  const submitDisabled =
    speech.preparing || (text.trim().length === 0 && !speech.blocksSubmission) || locked;

  const targetLabel =
    target.kind === "orchestrator" && orchestrator !== null
      ? orchestrator.title
      : chosenProvider
        ? gt("New {provider} agent", { provider: chosenProvider.displayName })
        : gt("New agent");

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
              aria-label={gt("Message the orchestrator")}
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
                <MenuTrigger
                  render={<Button variant="ghost" size="compact" disabled={locked} />}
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
              <div className="min-w-0 flex-1" />
              <TextFieldSpeechControls speech={speech} disabled={locked} />
              <button
                type="submit"
                className="flex size-8 items-center justify-center rounded-full bg-message-action text-message-action-foreground shadow-xs transition-all duration-150 enabled:cursor-pointer enabled:shadow-message-action/24 enabled:inset-shadow-control-highlight hover:scale-105 hover:bg-message-action-hover active:shadow-none active:inset-shadow-control-pressed disabled:pointer-events-none disabled:bg-foreground/12 disabled:text-muted-foreground disabled:shadow-none"
                disabled={submitDisabled}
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
