import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  type ProviderApprovalDecision,
  type RuntimeRequestId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { ChildThreadApproval } from "@t3tools/client-runtime/state/thread-requests";
import {
  fullAccessOverrideExplanation,
  onThreadRequestsResolved,
  pruneResolvedUserInputDrafts,
  PUSH_HOOKS_APPROVAL_QUESTION,
  sendApprovalFeedback,
  userInputDraftKey,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages, Var } from "gt-react";
import { useRef, useState } from "react";
import { create } from "zustand";
import { useEnvironmentScope } from "../../state/session";
import { childThreadApprovalsAtom, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { ApprovalText } from "./ApprovalText";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { PushHooksApprovalDetails } from "./PushHooksApprovalDetails";

const useApprovalFeedbackDrafts = create<Record<string, string>>(() => ({}));

onThreadRequestsResolved(({ environmentId, threadId, pendingRequestIds }) => {
  useApprovalFeedbackDrafts.setState(
    (drafts) => pruneResolvedUserInputDrafts(drafts, environmentId, threadId, pendingRequestIds),
    true,
  );
});

export function ThreadApprovalCard({
  entry,
  showFeedback = false,
}: {
  entry: ChildThreadApproval;
  showFeedback?: boolean;
}) {
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const gt = useGT();
  const messages = useMessages();
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const { approval } = entry;
  const feedbackKey = userInputDraftKey(
    entry.thread.environmentId,
    entry.thread.threadId,
    approval.requestId,
  );
  const feedback = useApprovalFeedbackDrafts((drafts) =>
    showFeedback ? (drafts[feedbackKey] ?? "") : "",
  );
  const live = approval.responseCapability === "live";
  const respondToApproval = async (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
    feedbackText?: string,
  ) => {
    if (!canRespond || !live || inFlight.current || requestId !== approval.requestId) return;
    inFlight.current = true;
    setResponding(true);
    setError(null);
    const result = await respond({
      environmentId: entry.thread.environmentId,
      input: {
        threadId: entry.thread.threadId,
        requestId,
        decision,
        ...(feedbackText !== undefined ? { feedback: feedbackText } : {}),
      },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error ? failure.message : gt("Failed to submit approval decision."),
      );
    }
    inFlight.current = false;
    setResponding(false);
    return result;
  };
  return (
    <section
      aria-label={gt("Approval from {title}", { title: entry.title })}
      className="rounded-lg border border-border bg-background p-3 text-xs"
    >
      <p className="mb-2 font-medium">
        <T>
          Approval needed from <Var>{entry.title}</Var>
        </T>
      </p>
      {approval.pushHooks ? (
        <>
          <p className="mb-1">{messages(PUSH_HOOKS_APPROVAL_QUESTION)}</p>
          <PushHooksApprovalDetails pushHooks={approval.pushHooks} />
        </>
      ) : (
        <ApprovalText text={approval.detail || approval.requestKind} />
      )}
      {approval.appName ? <p className="mt-2 text-muted-foreground">{approval.appName}</p> : null}
      {!live ? (
        <p className="mt-2 text-warning">
          <T>Provider process is gone. Interrupt or restart the run to respond.</T>
        </p>
      ) : null}
      {approval.reason ? <p className="mt-2 text-muted-foreground">{approval.reason}</p> : null}
      {approval.fullAccessOverride ? (
        <p className="mt-2 text-muted-foreground">
          {fullAccessOverrideExplanation(approval.fullAccessOverride, messages)}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        <ComposerPendingApprovalActions
          presentation="inline"
          requestId={approval.requestId}
          isResponding={responding}
          canRespond={live}
          disabled={!canRespond}
          options={approval.options}
          onRespondToApproval={respondToApproval}
        />
      </div>
      {showFeedback && approval.supportsFeedback ? (
        <div className="mt-2 flex flex-col items-start gap-1.5">
          <Textarea
            size="sm"
            rows={2}
            aria-label={gt("Send feedback to decline this request")}
            placeholder={gt("Send feedback to decline this request")}
            disabled={!canRespond || !live || responding}
            value={feedback}
            onChange={(event) => {
              useApprovalFeedbackDrafts.setState({ [feedbackKey]: event.currentTarget.value });
            }}
          />
          <Button
            size="xs"
            variant="outline"
            disabled={!canRespond || !live || responding || !feedback.trim()}
            onClick={() => void sendApprovalFeedback(approval, feedback, respondToApproval)}
          >
            <T>Decline with feedback</T>
          </Button>
        </div>
      ) : null}
      {error !== null ? (
        <p role="alert" className="mt-2 text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

export function ChildThreadApprovals({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const approvals = useAtomValue(childThreadApprovalsAtom(threadRef));
  if (approvals.length === 0) return null;
  return (
    <div className="mb-2 flex max-h-80 flex-col gap-2 overflow-auto">
      {approvals.map((entry) => (
        <ThreadApprovalCard
          key={JSON.stringify([
            entry.thread.environmentId,
            entry.thread.threadId,
            entry.approval.requestId,
          ])}
          entry={entry}
        />
      ))}
    </div>
  );
}
