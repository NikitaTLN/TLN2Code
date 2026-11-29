import type { ScopedThreadRef } from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, CrosshairIcon, XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { deriveTimelineEntriesFromVisibleTurnItems, type TimelineEntry } from "~/session-logic";
import {
  useQuietThreadProjection,
  useQuietThreadShell,
  useThreadCheckpointSummaries,
  useThreadStatus,
  useTimelineVisibleTurnItems,
} from "~/state/entities";

import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  CANVAS_STATE_LABELS,
  CANVAS_STATE_TEXT_CLASS,
  CanvasNodeIdentity,
  canvasNodeProvider,
  type CanvasProviderEntries,
} from "./CanvasScene";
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
};

/** Enough recent history to see what an agent is doing; the thread holds the rest. */
const ACTIVITY_WINDOW = 80;
const ACTIVITY_ROWS = 40;

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Prose({ text, clamp = false }: { readonly text: string; readonly clamp?: boolean }) {
  return (
    <p
      className={cn(
        "text-sm wrap-anywhere whitespace-pre-wrap text-foreground",
        clamp && "line-clamp-6",
      )}
    >
      {text}
    </p>
  );
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-right text-foreground">{children}</dd>
    </div>
  );
}

function ActivityRow({ entry }: { readonly entry: TimelineEntry }) {
  const gt = useGT();
  if (entry.kind === "message") {
    const fromAgent = entry.message.role === "assistant";
    return (
      <li className="flex flex-col gap-0.5">
        <span className="text-2xs font-medium text-muted-foreground">
          {fromAgent
            ? gt("Reply", { $context: "label of a message an agent wrote" })
            : entry.message.senderThreadId !== undefined
              ? gt("From another agent")
              : gt("Request", { $context: "label of a message sent to an agent" })}
        </span>
        <p className="line-clamp-5 text-sm wrap-anywhere whitespace-pre-wrap text-foreground">
          {entry.message.text.trim()}
        </p>
      </li>
    );
  }
  if (entry.kind === "work") {
    const detail =
      entry.entry.command ?? entry.entry.detail ?? entry.entry.changedFiles?.join("\n");
    return (
      <li className="flex flex-col gap-0.5">
        <span
          className={cn(
            "text-xs font-medium",
            entry.entry.tone === "error" ? "text-error-foreground" : "text-secondary-label",
          )}
        >
          {entry.entry.toolTitle ?? entry.entry.label}
        </span>
        {detail ? (
          <span className="line-clamp-3 font-mono text-2xs wrap-anywhere whitespace-pre-wrap text-muted-foreground">
            {detail}
          </span>
        ) : null}
      </li>
    );
  }
  return null;
}

function ThreadDetail({
  node,
  threadRef,
  tab,
}: {
  readonly node: CanvasNode;
  readonly threadRef: ScopedThreadRef;
  readonly tab: InspectorTab;
}) {
  const gt = useGT();
  const m = useMessages();
  const shell = useQuietThreadShell(threadRef);
  const structure = useQuietThreadProjection(threadRef)?.projection ?? null;
  const items = useTimelineVisibleTurnItems(threadRef);
  const checkpoints = useThreadCheckpointSummaries(threadRef);
  const status = useThreadStatus(threadRef);
  const loading = structure === null && (status === "empty" || status === "synchronizing");

  if (tab === "activity") {
    const entries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: items.slice(-ACTIVITY_WINDOW),
      optimisticMessages: [],
      resolve: m,
    })
      .filter((entry) => entry.kind === "message" || entry.kind === "work")
      .slice(-ACTIVITY_ROWS)
      .toReversed();
    if (entries.length === 0) {
      return loading ? (
        <Spinner size="sm" aria-label={gt("Loading activity")} />
      ) : (
        <p className="text-sm text-muted-foreground">
          <T>Nothing has happened here yet.</T>
        </p>
      );
    }
    return (
      <ol className="m-0 flex list-none flex-col gap-3 p-0">
        {entries.map((entry) => (
          <ActivityRow key={entry.id} entry={entry} />
        ))}
      </ol>
    );
  }

  if (tab === "changes") {
    const changed = checkpoints.filter((checkpoint) => checkpoint.files.length > 0).toReversed();
    return (
      <>
        <dl className="m-0 flex flex-col gap-1.5">
          <Fact label={gt("Branch")}>{shell?.branch ?? gt("Project default")}</Fact>
          {shell?.worktreePath ? <Fact label={gt("Worktree")}>{shell.worktreePath}</Fact> : null}
          {shell?.linkedPullRequest ? (
            <Fact label={gt("Pull request")}>{`#${shell.linkedPullRequest.number}`}</Fact>
          ) : null}
        </dl>
        {changed.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {loading ? <T>Loading changes</T> : <T>This agent has not changed any files.</T>}
          </p>
        ) : (
          changed.slice(0, 5).map((checkpoint) => (
            <Section
              key={checkpoint.checkpointRef}
              title={gt("Turn {number}", { number: checkpoint.checkpointTurnCount })}
            >
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {checkpoint.files.map((file) => (
                  <li key={file.path} className="flex items-baseline gap-2 text-xs">
                    <span className="min-w-0 flex-1 truncate font-mono text-foreground">
                      {file.path}
                    </span>
                    <span className="shrink-0 text-diff-addition-foreground tabular-nums">{`+${file.additions}`}</span>
                    <span className="shrink-0 text-diff-deletion-foreground tabular-nums">{`-${file.deletions}`}</span>
                  </li>
                ))}
              </ul>
            </Section>
          ))
        )}
      </>
    );
  }

  const latestRequest =
    node.task ?? structure?.messages.findLast((message) => message.role === "user")?.text ?? null;
  const latestReply = shell?.source.latestVisibleMessage;
  const result =
    node.result ?? (latestReply?.role === "assistant" ? latestReply.text : null) ?? null;
  return (
    <Overview node={node} task={latestRequest} result={result} error={shell?.runtime?.lastError} />
  );
}

function Overview({
  node,
  task,
  result,
  error,
}: {
  readonly node: CanvasNode;
  readonly task: string | null;
  readonly result: string | null;
  readonly error?: string | null | undefined;
}) {
  const gt = useGT();
  return (
    <>
      {node.state === "failed" && error ? (
        <Section title={gt("Error")}>
          <p className="text-sm wrap-anywhere text-error-foreground">{error}</p>
        </Section>
      ) : null}
      <Section title={gt("Current task")}>
        {task ? (
          <Prose text={task} clamp />
        ) : (
          <p className="text-sm text-muted-foreground">
            <T>No request yet.</T>
          </p>
        )}
      </Section>
      {node.progress ? (
        <Section title={gt("Progress")}>
          <Prose text={node.progress} clamp />
        </Section>
      ) : null}
      {result ? (
        <Section title={gt("Result")}>
          <Prose text={result} />
        </Section>
      ) : null}
    </>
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
  const threadRef = node.threadRef;
  const tab = threadRef === null ? "overview" : chosenTab;
  const { entry, modelLabel } = canvasNodeProvider(node, entries);

  return (
    <aside
      aria-label={gt("Agent inspector")}
      className="flex w-96 max-w-full shrink-0 flex-col border-l border-border bg-card max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-20"
    >
      <header className="flex flex-col gap-3 border-b border-border p-4">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-background">
            <CanvasNodeIdentity node={node} entries={entries} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <h2 className="truncate text-sm font-medium text-foreground">{node.title}</h2>
            <span className="truncate text-xs text-muted-foreground">
              {m(KIND_LABELS[node.kind])}
            </span>
          </div>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt("Close inspector")}
            onClick={onClose}
          >
            <XIcon aria-hidden />
          </Button>
        </div>
        <dl className="m-0 flex flex-col gap-1.5">
          <Fact label={gt("Status")}>
            <span className={CANVAS_STATE_TEXT_CLASS[node.state]}>
              {m(CANVAS_STATE_LABELS[node.state])}
            </span>
          </Fact>
          {entry ? <Fact label={gt("Provider")}>{entry.displayName}</Fact> : null}
          {modelLabel ? <Fact label={gt("Model")}>{modelLabel}</Fact> : null}
        </dl>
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
          </div>
        ) : null}
        {threadRef !== null ? (
          <ToggleGroup
            aria-label={gt("Inspector section")}
            variant="segmented"
            value={[tab]}
            onValueChange={(next) => {
              const value = TABS.find((candidate) => candidate.value === next[0]);
              if (value) setChosenTab(value.value);
            }}
          >
            {TABS.map((option) => (
              <Toggle key={option.value} value={option.value}>
                {m(option.label)}
              </Toggle>
            ))}
          </ToggleGroup>
        ) : null}
      </header>
      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div className="flex flex-col gap-4 p-4">
          {threadRef !== null ? (
            <ThreadDetail node={node} threadRef={threadRef} tab={tab} />
          ) : (
            <Overview node={node} task={node.task} result={node.result} />
          )}
        </div>
      </ScrollArea>
    </aside>
  );
}
