import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  CrosshairIcon,
  MessageSquareIcon,
  TerminalIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { useState, type CSSProperties, type ReactNode } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { RESIZABLE_WIDTH_PROPERTY, useResizableWidth } from "~/hooks/useResizableWidth";
import { useClientSettings } from "~/hooks/useSettings";
import type { MessageResolver } from "~/i18n/messages";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import {
  derivePendingApprovals,
  findLatestTaskList,
  derivePendingUserInputs,
  deriveTimelineEntriesFromVisibleTurnItems,
  type TimelineEntry,
} from "~/session-logic";
import {
  useProject,
  useQuietThreadProjection,
  useQuietThreadShell,
  useAssistantMessageText,
  useThreadError,
  useThreadShell,
  useThreadStatus,
  useTimelineVisibleTurnItems,
} from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails, threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { formatElapsedDurationLabel, formatShortTimestamp } from "~/timestampFormat";

import ChatMarkdown from "../ChatMarkdown";
import { ThreadApprovalCard } from "../chat/ChildThreadApprovals";
import { RightPanelResizeHandle } from "../preview/RightPanelResizeHandle";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { ThreadDetailsTasks } from "../chat/ThreadDetailsTasks";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  CANVAS_STATE_LABELS,
  CANVAS_STATE_TEXT_CLASS,
  CanvasNodeIdentity,
  canvasNodeProvider,
  type CanvasProviderEntries,
} from "./CanvasScene";
import { InspectorChanges } from "./InspectorChanges";
import type { CanvasNode, CanvasNodeKind } from "./orchestrationGraph.logic";

const TABS = [
  { value: "overview", label: msg("Overview") },
  { value: "activity", label: msg("Activity") },
  { value: "changes", label: msg("Changes", { $context: "files an agent changed" }) },
] as const;
type InspectorTab = (typeof TABS)[number]["value"];

const KIND_LABELS: Record<CanvasNodeKind, string> = {
  orchestrator: msg("Orchestrator"),
  delegate: msg("Delegated agent"),
  subagent: msg("Subagent"),
  workflow: msg("Workflow"),
  remote: msg("Agent on a linked environment"),
  earlier: msg("Earlier work"),
};

/** Enough recent history to see what an agent is doing; the thread holds the rest. */
const ACTIVITY_WINDOW = 80;
const ACTIVITY_ROWS = 40;
const RESULT_CLAMP_LINES = 8;
const RESULT_CLAMP_CHARACTERS = 640;
const NOW_LINE_MAX = 160;
const DEFAULT_INSPECTOR_WIDTH = 384;
const MIN_INSPECTOR_WIDTH = 280;
const MAX_INSPECTOR_WIDTH = 720;
const MIN_CANVAS_WIDTH = 320;

const NO_PENDING_REQUESTS_ATOM = Atom.make<PendingThreadRequests | null>(null);

function firstLine(text: string | null | undefined): string | null {
  const line = text
    ?.split("\n")
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate.length > 0);
  if (!line) return null;
  return line.length > NOW_LINE_MAX ? `${line.slice(0, NOW_LINE_MAX - 1).trimEnd()}…` : line;
}

function spanLabel(startedAt: string, endMs: number, resolve: MessageResolver): string | null {
  const elapsedMs = endMs - Date.parse(startedAt);
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return null;
  if (elapsedMs < 60_000) {
    return resolve(
      msg("{count}s", {
        count: Math.max(1, Math.round(elapsedMs / 1000)),
        $context: "seconds, abbreviated",
      }),
    );
  }
  return formatElapsedDurationLabel(startedAt, endMs, resolve);
}

export interface CanvasNowLine {
  readonly text: string | null;
  /** Elapsed time while working, or how long the finished work took. */
  readonly time: string | null;
}

/**
 * What a node is doing right now, in one line. `nowMs` should move at most once a minute, so a
 * working node's elapsed time never ticks faster than that.
 */
function deriveCanvasNowLine(input: {
  readonly node: Pick<
    CanvasNode,
    "state" | "progress" | "result" | "error" | "startedAt" | "completedAt"
  >;
  readonly latestMessage: { readonly role: string; readonly text: string } | null;
  readonly nowMs: number;
  readonly resolve: MessageResolver;
}): CanvasNowLine {
  const { node, latestMessage, nowMs, resolve } = input;
  const assistantLine = latestMessage?.role === "assistant" ? firstLine(latestMessage.text) : null;
  switch (node.state) {
    case "working":
    case "connecting":
    case "waiting": {
      // Under a minute the clock has not ticked yet, so "0m" would read as stuck.
      const elapsedMs = node.startedAt === null ? 0 : nowMs - Date.parse(node.startedAt);
      return {
        text: firstLine(node.progress) ?? assistantLine,
        time:
          node.startedAt !== null && elapsedMs >= 60_000
            ? formatElapsedDurationLabel(node.startedAt, nowMs, resolve)
            : null,
      };
    }
    case "done":
      return {
        text: firstLine(node.result) ?? assistantLine,
        time:
          node.startedAt !== null && node.completedAt !== null
            ? spanLabel(node.startedAt, Date.parse(node.completedAt), resolve)
            : null,
      };
    case "failed":
      return { text: firstLine(node.error), time: null };
    case "approval":
      return { text: resolve(msg("Needs approval")), time: null };
    case "input":
      return { text: resolve(msg("Asked a question")), time: null };
    case "stopped":
    case "idle":
      return { text: null, time: null };
  }
}

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {children}
    </section>
  );
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 wrap-anywhere text-right text-foreground">{children}</dd>
    </div>
  );
}

function InspectorNowLine({ node }: { readonly node: CanvasNode }) {
  const m = useMessages();
  // The live shell changes on every streamed chunk; only this line re-renders for it.
  const liveShell = useThreadShell(node.threadRef);
  const nowMinute = useNowMinute();
  const line = deriveCanvasNowLine({
    node,
    latestMessage: liveShell?.source.latestVisibleMessage ?? null,
    nowMs: Date.parse(`${nowMinute}:00Z`),
    resolve: m,
  });
  if (line.text === null && line.time === null) return null;
  return (
    <p className="flex items-baseline gap-2 text-sm">
      <span
        className={cn(
          "line-clamp-2 min-w-0 flex-1 wrap-anywhere",
          node.state === "failed" ? "text-error-foreground" : "text-foreground",
        )}
      >
        {line.text}
      </span>
      {line.time !== null ? (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{line.time}</span>
      ) : null}
    </p>
  );
}

function ActivityRow({
  entry,
  timestampFormat,
  threadRef,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly entry: TimelineEntry;
  readonly timestampFormat: Parameters<typeof formatShortTimestamp>[1];
}) {
  const gt = useGT();
  const liveText = useAssistantMessageText(
    threadRef,
    entry.kind === "message" && entry.message.streaming ? entry.projectedItem?.item.id : undefined,
  );
  const work = entry.kind === "work" ? entry.entry : null;
  const label =
    entry.kind === "message"
      ? entry.message.role === "assistant"
        ? gt("Reply", { $context: "label of a message an agent wrote" })
        : entry.message.senderThreadId !== undefined || entry.message.linkedSender !== undefined
          ? gt("From another agent")
          : gt("Request", { $context: "label of a message sent to an agent" })
      : entry.kind === "sent-message"
        ? gt("Sent message")
        : entry.kind === "proposed-plan"
          ? gt("Proposed plan")
          : work?.label;
  const text =
    entry.kind === "message"
      ? (liveText ?? entry.message.text).trim() ||
        entry.message.attachments?.map((file) => file.name).join(", ")
      : entry.kind === "sent-message"
        ? entry.text
        : entry.kind === "proposed-plan"
          ? entry.proposedPlan.planMarkdown
          : (work?.command ?? work?.detail);
  const Icon = work ? TerminalIcon : MessageSquareIcon;
  return (
    <li className="flex min-w-0 gap-2.5 border-b border-border py-3 first:pt-0 last:border-0">
      <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-secondary-label">
        <Icon className="size-3.5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
          <span
            className={cn(
              "min-w-0 text-sm font-medium wrap-anywhere",
              work?.tone === "error" && "text-error-foreground",
            )}
          >
            {label}
          </span>
          <time dateTime={entry.createdAt} className="text-xs text-secondary-label tabular-nums">
            {formatShortTimestamp(entry.createdAt, timestampFormat)}
          </time>
        </div>
        {text ? (
          <p
            className={cn(
              "mt-1 line-clamp-6 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap",
              work && "font-mono text-xs",
            )}
          >
            {text}
          </p>
        ) : null}
        {work?.changedFiles?.length ? (
          <ul className="mt-1 space-y-1 font-mono text-xs leading-relaxed wrap-anywhere">
            {work.changedFiles.map((file) => (
              <li key={file}>{file}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </li>
  );
}

function ActivityList({
  threadRef,
  notice,
}: {
  threadRef: ScopedThreadRef;
  notice: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const items = useTimelineVisibleTurnItems(threadRef);
  const entries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: items.slice(-ACTIVITY_WINDOW),
    optimisticMessages: [],
    resolve: m,
  })
    .filter(
      (entry) =>
        entry.kind === "message" ||
        entry.kind === "work" ||
        entry.kind === "sent-message" ||
        entry.kind === "proposed-plan",
    )
    .slice(-ACTIVITY_ROWS)
    .reverse();
  return (
    <>
      {notice || entries.length === 0 ? (
        <p role="status" className="text-sm text-secondary-label">
          {notice ?? gt("No recent messages or tool calls.")}
        </p>
      ) : null}
      {entries.length > 0 ? (
        <ol aria-label={gt("Activity")} className="min-w-0">
          {entries.map((entry) => (
            <ActivityRow
              key={entry.id}
              entry={entry}
              timestampFormat={timestampFormat}
              threadRef={threadRef}
            />
          ))}
        </ol>
      ) : null}
    </>
  );
}

function InspectorMarkdown({
  text,
  onOpenThread,
  streaming = false,
  threadRef,
  cwd,
}: {
  readonly text: string;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
  readonly streaming?: boolean;
  readonly threadRef: ScopedThreadRef | null;
  readonly cwd: string | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const long =
    text.length > RESULT_CLAMP_CHARACTERS || text.split("\n").length > RESULT_CLAMP_LINES;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <div className={cn("w-full", long && !expanded && "line-clamp-8")}>
        <ChatMarkdown
          text={text}
          cwd={cwd}
          threadRef={threadRef ?? undefined}
          environmentId={threadRef?.environmentId}
          onFilePanelOpen={onOpenThread}
          isStreaming={streaming}
        />
      </div>
      {long ? (
        <Button size="xs" variant="link" onClick={() => setExpanded((open) => !open)}>
          {expanded ? <T>Show less</T> : <T>Show all</T>}
        </Button>
      ) : null}
    </div>
  );
}

/** Approvals and questions the thread is waiting on, ahead of everything else. */
function PendingRequests({
  node,
  threadRef,
  onOpenThread,
}: {
  readonly node: CanvasNode;
  readonly threadRef: ScopedThreadRef;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const shell = useQuietThreadShell(threadRef);
  const waiting = shell?.hasPendingApprovals === true || shell?.hasPendingUserInput === true;
  // Only a thread that is asking needs the detail subscription.
  const requests = useAtomValue(
    waiting ? environmentThreadDetails.pendingRequestsAtom(threadRef) : NO_PENDING_REQUESTS_ATOM,
  );
  if (!waiting) return null;
  if (requests === null)
    return (
      <p role="status" className="text-sm text-secondary-label">
        {gt("Loading requests")}
      </p>
    );
  const approvals = derivePendingApprovals(requests.approvals);
  const question = derivePendingUserInputs(requests.userInputs)[0];
  if (approvals.length === 0 && question === undefined) return null;
  return (
    <div className="flex flex-col gap-2">
      {approvals.map((approval) => (
        <ThreadApprovalCard
          key={approval.requestId}
          entry={{ thread: threadRef, title: node.title, approval }}
        />
      ))}
      {question !== undefined ? (
        <section
          aria-label={gt("Question from {title}", { title: node.title })}
          className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3 text-xs"
        >
          <p className="font-medium">
            <T>
              <Var>{node.title}</Var> asked a question
            </T>
          </p>
          {question.questions.map((entry) => (
            <div key={entry.id} className="flex flex-col gap-1">
              <span className="text-2xs font-medium text-muted-foreground">{entry.header}</span>
              <ChatMarkdown
                text={entry.question}
                cwd={shell?.worktreePath ?? undefined}
                threadRef={threadRef}
                environmentId={threadRef.environmentId}
                onFilePanelOpen={onOpenThread}
                isStreaming={false}
              />
              {entry.options.length > 0 ? (
                <ul className="m-0 flex list-none flex-wrap gap-1 p-0">
                  {entry.options.map((option) => (
                    <li
                      key={option.value ?? option.label}
                      className="rounded-md border border-border px-1.5 py-0.5 text-muted-foreground"
                    >
                      {option.label}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ))}
          <div>
            <Button size="sm" variant="outline" onClick={() => onOpenThread(threadRef)}>
              <ArrowUpRightIcon aria-hidden />
              <T>Answer in thread</T>
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function StopButton({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const interrupt = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    setError(null);
    const result = await interrupt({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt("Could not stop the agent."),
      );
    }
    setStopping(false);
  };
  return (
    <>
      <Button
        size="sm"
        variant="destructive-outline"
        disabled={!canOperate || stopping}
        aria-busy={stopping}
        onClick={() => void stop()}
      >
        <SquareIcon aria-hidden className="fill-current" />
        <T>Stop</T>
      </Button>
      {error !== null ? (
        <p role="alert" className="basis-full text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}

function ThreadDetail({
  node,
  threadRef,
  tab,
  onOpenThread,
  metadata,
}: {
  readonly node: CanvasNode;
  readonly threadRef: ScopedThreadRef;
  readonly tab: InspectorTab;
  readonly metadata: ReactNode;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const shell = useQuietThreadShell(threadRef);
  const structure = useQuietThreadProjection(threadRef)?.projection ?? null;
  const thread = shell ?? structure?.thread;
  const project = useProject(
    thread ? { environmentId: threadRef.environmentId, projectId: thread.projectId } : null,
  );
  const status = useThreadStatus(threadRef);
  const error = useThreadError(threadRef);
  const notice =
    error ??
    (status === "deleted"
      ? gt("Thread unavailable")
      : structure === null && (status === "empty" || status === "synchronizing")
        ? gt("Loading…")
        : null);
  if (tab === "activity") return <ActivityList threadRef={threadRef} notice={notice} />;
  if (tab === "changes")
    return (
      <InspectorChanges threadRef={threadRef} detailNotice={notice} onOpenThread={onOpenThread} />
    );
  const latestRequest =
    node.task ?? structure?.messages.findLast((message) => message.role === "user")?.text ?? null;
  const plan = findLatestTaskList(structure);
  const message = structure?.messages.at(-1);
  const latestReply = message ?? shell?.source.latestVisibleMessage;
  const streamingItem =
    node.result === null && message?.role === "assistant" && message.streaming
      ? structure?.visibleTurnItems.findLast(
          ({ item }) =>
            item.type === "assistant_message" && item.streaming && item.messageId === message.id,
        )
      : undefined;
  const result =
    node.result ?? (latestReply?.role === "assistant" ? latestReply.text : null) ?? null;
  return (
    <Overview
      node={node}
      task={latestRequest}
      notice={notice}
      metadata={metadata}
      steps={plan && <ThreadDetailsTasks plan={plan} compact={false} />}
      result={result}
      threadRef={threadRef}
      cwd={thread?.worktreePath ?? project?.workspaceRoot}
      streamingItemId={streamingItem?.item.id}
      onOpenThread={onOpenThread}
    />
  );
}

function OverviewOutput({
  node,
  initialResult,
  threadRef,
  cwd,
  streamingItemId,
  onOpenThread,
}: {
  node: CanvasNode;
  initialResult: string | null;
  threadRef: ScopedThreadRef | null;
  cwd: string | undefined;
  streamingItemId: string | undefined;
  onOpenThread: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const result = useAssistantMessageText(threadRef, streamingItemId) ?? initialResult;
  return (
    <>
      {node.progress && node.progress !== result ? (
        <Section title={gt("Progress")}>
          <InspectorMarkdown
            text={node.progress}
            threadRef={threadRef}
            cwd={cwd}
            onOpenThread={onOpenThread}
          />
        </Section>
      ) : null}
      {result && result !== node.error ? (
        <Section title={node.result || node.state === "done" ? gt("Result") : gt("Latest reply")}>
          <InspectorMarkdown
            text={result}
            streaming={streamingItemId !== undefined}
            threadRef={threadRef}
            cwd={cwd}
            onOpenThread={onOpenThread}
          />
        </Section>
      ) : null}
    </>
  );
}

function Overview({
  node,
  onOpenThread,
  streamingItemId,
  task,
  result,
  metadata,
  steps,
  notice,
  threadRef,
  cwd,
}: {
  readonly node: CanvasNode;
  readonly task: string | null;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
  readonly streamingItemId?: string | undefined;
  readonly metadata: ReactNode;
  readonly notice?: string | null;
  readonly steps?: ReactNode;
  readonly result: string | null;
  readonly threadRef: ScopedThreadRef | null;
  readonly cwd: string | undefined;
}) {
  const gt = useGT();
  if (node.kind === "earlier") {
    return (
      <p className="text-sm text-muted-foreground">
        {gt(
          "{count, plural, one {{count} agent finished} other {{count} agents finished}} before the latest request. Unfold the stub on the canvas to see them.",
          { count: node.hiddenCount ?? 0 },
        )}
      </p>
    );
  }
  return (
    <>
      {node.state === "failed" && node.error ? (
        <Section title={gt("Error")}>
          <p className="text-sm wrap-anywhere text-error-foreground">{node.error}</p>
        </Section>
      ) : null}
      <Section title={gt("Current task")}>
        {task ? (
          <InspectorMarkdown
            text={task}
            threadRef={threadRef}
            cwd={cwd}
            onOpenThread={onOpenThread}
          />
        ) : (
          <p className="text-sm text-secondary-label">{notice ?? gt("No request yet.")}</p>
        )}
      </Section>
      {steps}
      <OverviewOutput
        node={node}
        initialResult={result}
        threadRef={threadRef}
        cwd={cwd}
        streamingItemId={streamingItemId}
        onOpenThread={onOpenThread}
      />
      {metadata}
    </>
  );
}

/** Threads with runs of their own; a provider's subagents and workflows stop from their thread. */
function canStopFromInspector(node: CanvasNode): boolean {
  return (
    (node.kind === "orchestrator" || node.kind === "delegate" || node.kind === "remote") &&
    (node.state === "working" || node.state === "connecting" || node.state === "waiting")
  );
}

export function AgentInspector({
  node,
  entries,
  canFocus,
  onFocus,
  onOpenThread,
  onClose,
}: {
  readonly node: CanvasNode;
  readonly entries: CanvasProviderEntries;
  /** A root other than the current orchestrator, which the canvas can centre on. */
  readonly canFocus: boolean;
  readonly onFocus: () => void;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [chosenTab, setChosenTab] = useState<InspectorTab>("overview");
  // Read saved widths at the full bounds until the workspace has been measured.
  const [workspaceWidth, setWorkspaceWidth] = useState(MAX_INSPECTOR_WIDTH + MIN_CANVAS_WIDTH);
  const overlay = workspaceWidth < DEFAULT_INSPECTOR_WIDTH + MIN_CANVAS_WIDTH;
  const maxWidth = Math.min(MAX_INSPECTOR_WIDTH, workspaceWidth - (overlay ? 0 : MIN_CANVAS_WIDTH));
  const minWidth = Math.min(MIN_INSPECTOR_WIDTH, maxWidth);
  const { width, setWidth, handlers } = useResizableWidth({
    storageKey: "t3code.canvasInspectorWidth",
    defaultWidth: DEFAULT_INSPECTOR_WIDTH,
    minWidth,
    maxWidth,
    edge: "left",
  });
  const threadRef = node.threadRef;
  const tab = threadRef === null ? "overview" : chosenTab;
  const { entry, modelLabel } = canvasNodeProvider(node, entries);
  const canStop = threadRef !== null && canStopFromInspector(node);

  const metadata =
    entry || modelLabel ? (
      <dl className="grid gap-2 border-t border-border pt-4">
        {entry ? <Fact label={gt("Provider")}>{entry.displayName}</Fact> : null}
        {modelLabel ? <Fact label={gt("Model")}>{modelLabel}</Fact> : null}
      </dl>
    ) : null;

  return (
    <aside
      ref={(host) => {
        const row = host?.parentElement;
        if (!row) return;
        const measure = () => setWorkspaceWidth(row.clientWidth);
        measure();
        return observeResize(row, measure);
      }}
      aria-label={gt("Agent inspector")}
      className={cn(
        "flex min-h-0 w-(--resizable-width) max-w-full min-w-0 shrink-0 flex-col border-l border-border bg-card text-foreground",
        overlay ? "absolute inset-y-0 right-0 z-20" : "relative",
      )}
      style={{ [RESIZABLE_WIDTH_PROPERTY]: `${width}px` } as CSSProperties}
    >
      <RightPanelResizeHandle
        handlers={handlers}
        label={gt("Resize agent inspector")}
        tabIndex={0}
        aria-valuenow={width}
        aria-valuemin={minWidth}
        aria-valuemax={maxWidth}
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          let nextWidth: number;
          switch (event.key) {
            case "ArrowLeft":
              nextWidth = width + 16;
              break;
            case "ArrowRight":
              nextWidth = width - 16;
              break;
            case "Home":
              nextWidth = minWidth;
              break;
            case "End":
              nextWidth = maxWidth;
              break;
            default:
              return;
          }
          event.preventDefault();
          event.stopPropagation();
          setWidth(nextWidth);
        }}
      />
      <header className="flex max-h-[44%] shrink-0 flex-col gap-3 overflow-y-auto p-4">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-background">
            <CanvasNodeIdentity node={node} entries={entries} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <h2 className="line-clamp-2 text-base leading-snug font-semibold wrap-anywhere text-foreground">
              {node.title}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <span className="text-secondary-label">{m(KIND_LABELS[node.kind])}</span>
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 font-medium",
                  CANVAS_STATE_TEXT_CLASS[node.state],
                )}
              >
                <span aria-hidden className="size-1.5 rounded-full bg-current" />
                {m(CANVAS_STATE_LABELS[node.state])}
              </span>
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt("Close inspector")}
            onClick={onClose}
          >
            <XIcon aria-hidden />
          </Button>
        </div>
        <InspectorNowLine node={node} />
        {threadRef !== null || canFocus ? (
          <div className="flex flex-wrap gap-2">
            {threadRef !== null ? (
              <Button size="sm" variant="outline" onClick={() => onOpenThread(threadRef)}>
                <ArrowUpRightIcon aria-hidden />
                <T>Open thread</T>
              </Button>
            ) : null}
            {canFocus ? (
              <Button size="sm" variant="outline" onClick={onFocus}>
                <CrosshairIcon aria-hidden />
                <T>Make orchestrator</T>
              </Button>
            ) : null}
            {canStop ? <StopButton key={node.key} threadRef={threadRef} /> : null}
          </div>
        ) : null}
      </header>
      {threadRef !== null ? (
        <div className="border-y border-border px-4 py-2">
          <ToggleGroup
            aria-label={gt("Inspector section")}
            variant="segmented"
            size="default"
            className="w-full"
            value={[tab]}
            onValueChange={(next) => {
              const value = TABS.find((candidate) => candidate.value === next[0]);
              if (value) setChosenTab(value.value);
            }}
          >
            {TABS.map((option) => (
              <Toggle className="flex-1" key={option.value} value={option.value}>
                {m(option.label)}
              </Toggle>
            ))}
          </ToggleGroup>
        </div>
      ) : null}
      <ScrollArea key={tab} className="min-h-0 flex-1">
        <div className="flex min-w-0 flex-col gap-5 p-4">
          {threadRef !== null ? (
            <>
              <PendingRequests
                key={node.key}
                node={node}
                threadRef={threadRef}
                onOpenThread={onOpenThread}
              />
              <ThreadDetail
                node={node}
                threadRef={threadRef}
                tab={tab}
                metadata={metadata}
                onOpenThread={onOpenThread}
              />
            </>
          ) : (
            <Overview
              node={node}
              task={node.task}
              metadata={metadata}
              result={node.result}
              threadRef={null}
              cwd={undefined}
              onOpenThread={onOpenThread}
            />
          )}
        </div>
      </ScrollArea>
    </aside>
  );
}
