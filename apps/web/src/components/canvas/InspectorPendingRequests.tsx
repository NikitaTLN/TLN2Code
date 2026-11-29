import { useAtomValue } from "@effect/atom-react";
import {
  onThreadRequestsResolved,
  pruneResolvedUserInputDrafts,
  userInputDraftKey,
  type PendingThreadRequests,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { create } from "zustand";

import { useComposerDraftStore } from "~/composerDraftStore";
import { derivePendingApprovals, derivePendingUserInputs } from "~/session-logic";
import { useQuietThreadShell } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails } from "~/state/threads";

import { ThreadApprovalCard } from "../chat/ChildThreadApprovals";
import { ComposerBanner } from "../chat/ComposerBanner";
import { ComposerPendingUserInputPanel } from "../chat/ComposerPendingUserInputPanel";
import {
  usePendingThreadRequestActions,
  usePendingUserInputDraft,
} from "../chat/usePendingThreadRequests";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";

const NO_PENDING_REQUESTS_ATOM = Atom.make<PendingThreadRequests | null>(null);
const useQuestionErrors = create<Record<string, string | null>>(() => ({}));

onThreadRequestsResolved(({ environmentId, threadId, pendingRequestIds }) => {
  useQuestionErrors.setState(
    (errors) => pruneResolvedUserInputDrafts(errors, environmentId, threadId, pendingRequestIds),
    true,
  );
});

function InspectorQuestion({
  request,
  threadRef,
  cwd,
  disabled,
  supportsQuestionAttachments,
}: {
  readonly request: ThreadPendingUserInput;
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | undefined;
  readonly disabled: boolean;
  readonly supportsQuestionAttachments: boolean;
}) {
  const gt = useGT();
  const { environmentId, threadId: activeThreadId } = threadRef;
  const requestKey = userInputDraftKey(environmentId, activeThreadId, request.requestId);
  const error = useQuestionErrors((errors) => errors[requestKey] ?? null);
  const setError = (message: string | null) =>
    useQuestionErrors.setState({ [requestKey]: message });
  const setComposerDraftPrompt = useComposerDraftStore((state) => state.setPrompt);
  const actions = usePendingThreadRequestActions(
    {
      environmentId,
      activeThreadId,
      composerDraftTarget: threadRef,
      setComposerDraftPrompt,
      supportsQuestionAttachments,
      setThreadError: (_, message) => setError(message),
    },
    { approvals: [], userInputs: [request] },
  );
  const { activePendingDraftAnswers, activePendingProgress: progress } = usePendingUserInputDraft({
    environmentId,
    activeThreadId,
    activePendingUserInput: request,
    supportsQuestionAttachments,
  });
  if (progress === null) return null;

  const { activeQuestion, activeDraft, questionIndex, isLastQuestion } = progress;
  const unavailable = request.responseCapability === "not_resumable";
  const busy = actions.activePendingResponseInFlight;
  const responseDisabled = disabled || busy || unavailable;
  const canAdvance = isLastQuestion ? progress.isComplete : progress.canAdvance;
  const advance = () => {
    setError(null);
    actions.onAdvanceActivePendingUserInput();
  };

  return (
    <section className="min-w-0 overflow-hidden rounded-lg border border-border bg-background">
      <ComposerBanner.Root variant="info">
        <ComposerPendingUserInputPanel
          presentation="inline"
          pendingUserInputs={actions.pendingUserInputs}
          cwd={cwd}
          threadRef={threadRef}
          disabled={disabled}
          respondingRequestIds={busy ? [request.requestId] : []}
          answers={activePendingDraftAnswers}
          questionIndex={questionIndex}
          onToggleOption={actions.onSelectActivePendingUserInputOption}
          onAdvance={advance}
          onDismiss={(requestId) => {
            setError(null);
            void actions.onDismissUserInput(requestId);
          }}
        />
      </ComposerBanner.Root>
      <div className="flex min-w-0 flex-col gap-2 p-2.5">
        {activeQuestion && activeQuestion.allowCustomAnswer !== false ? (
          <Textarea
            key={activeQuestion.id}
            rows={2}
            size="sm"
            aria-label={gt("Type your answer")}
            placeholder={gt("Type your answer")}
            value={progress.customAnswer}
            disabled={responseDisabled}
            onChange={(event) =>
              actions.onChangeActivePendingUserInputCustomAnswer(
                activeQuestion.id,
                event.currentTarget.value,
              )
            }
          />
        ) : null}
        {activeDraft?.attachmentCount ? (
          <p className="text-xs text-muted-foreground">
            {gt("{count, plural, one {{count} attachment} other {{count} attachments}}", {
              count: activeDraft.attachmentCount,
            })}
          </p>
        ) : null}
        {activeDraft?.attachmentsBlocked ? (
          <p className="text-xs text-muted-foreground">
            {gt("Wait for attachments to finish uploading, or remove failed uploads.")}
          </p>
        ) : null}
        {unavailable ? (
          <p className="text-xs text-warning">
            <T>Provider process is gone. Interrupt or restart the run to respond.</T>
          </p>
        ) : null}
        {error !== null ? (
          <p role="alert" className="text-xs wrap-anywhere text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-1.5">
          {questionIndex > 0 ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={actions.onPreviousActivePendingUserInputQuestion}
            >
              {gt("Previous question")}
            </Button>
          ) : null}
          <Button size="xs" disabled={responseDisabled || !canAdvance} onClick={advance}>
            {busy
              ? gt("Submitting...")
              : isLastQuestion
                ? request.questions.length > 1
                  ? gt("Submit answers")
                  : gt("Submit answer")
                : gt("Next question")}
          </Button>
        </div>
      </div>
    </section>
  );
}

export function InspectorPendingRequests({
  title,
  threadRef,
}: {
  readonly title: string;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const shell = useQuietThreadShell(threadRef);
  const waiting = shell?.hasPendingApprovals === true || shell?.hasPendingUserInput === true;
  const requests = useAtomValue(
    waiting ? environmentThreadDetails.pendingRequestsAtom(threadRef) : NO_PENDING_REQUESTS_ATOM,
  );
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const supportsQuestionAttachments = useAtomValue(
    serverEnvironment.configValueAtom(threadRef.environmentId),
    (config) => config !== null,
  );
  if (!waiting) return null;
  if (requests === null) {
    return <Spinner data-inspector-requests size="sm" aria-label={gt("Loading requests")} />;
  }
  const approvals = derivePendingApprovals(requests.approvals);
  const questions = derivePendingUserInputs(requests.userInputs);
  if (approvals.length === 0 && questions.length === 0) return null;

  return (
    <div data-inspector-requests className="flex flex-col gap-2">
      {!canOperate ? (
        <p className="text-xs text-muted-foreground">
          {gt("This connection cannot change threads.")}
        </p>
      ) : null}
      {approvals.map((approval) => (
        <ThreadApprovalCard
          key={approval.requestId}
          entry={{ thread: threadRef, title, approval }}
          showFeedback
        />
      ))}
      {questions.map((request) => (
        <InspectorQuestion
          key={request.requestId}
          request={request}
          threadRef={threadRef}
          cwd={shell?.worktreePath ?? undefined}
          disabled={!canOperate}
          supportsQuestionAttachments={supportsQuestionAttachments}
        />
      ))}
    </div>
  );
}
