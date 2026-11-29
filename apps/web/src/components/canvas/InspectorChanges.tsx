import { useAtomValue } from "@effect/atom-react";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { turnChanges, turnHasChanges } from "@t3tools/client-runtime/state/thread-repositories";
import type { RunId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, FileIcon, GitBranchIcon } from "lucide-react";
import { useState } from "react";

import { useThreadGitRepositories } from "~/hooks/useThreadGitRepositories";
import { useWorkspaceMutationRefresh } from "~/hooks/useWorkspaceMutationRefresh";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { environmentThreadDetails } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { useDiffPanelStore } from "~/diffPanelStore";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  useProject,
  useQuietThreadProjection,
  useQuietThreadShell,
  useThreadCheckpointSummaries,
  useServerConfigs,
} from "~/state/entities";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import { vcsEnvironment } from "~/state/vcs";
import { DiffStatLabel } from "../chat/DiffStatLabel";
import { Button } from "../ui/button";

function FileRow({
  path,
  additions,
  deletions,
}: {
  path: string;
  additions: number;
  deletions: number;
}) {
  return (
    <li className="flex min-w-0 items-baseline gap-2 py-1.5">
      <FileIcon aria-hidden className="size-3.5 shrink-0 self-start mt-1 text-muted-foreground" />
      <span className="min-w-0 flex-1 font-mono text-xs leading-relaxed wrap-anywhere">{path}</span>
      <DiffStatLabel
        additions={additions}
        deletions={deletions}
        layout="inline"
        className="shrink-0 text-xs"
      />
    </li>
  );
}

export function InspectorChanges({
  threadRef,
  detailNotice,
  onOpenThread,
}: {
  threadRef: ScopedThreadRef;
  detailNotice: string | null;
  onOpenThread: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const shell = useQuietThreadShell(threadRef);
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const thread = shell ?? projection?.thread;
  const project = useProject(
    thread ? { environmentId: threadRef.environmentId, projectId: thread.projectId } : null,
  );
  const cwd = thread?.worktreePath ?? project?.workspaceRoot ?? null;
  const config = useServerConfigs().get(threadRef.environmentId);
  const scratch = project && isScratchProject(project, config?.scratchWorkspaceRoot);
  const access = useFilesystemReadAccess(threadRef.environmentId, m);
  const canReadCheckout = Boolean(cwd && access.canReadFiles && project && config && !scratch);
  const rootStatus = useEnvironmentQuery(
    canReadCheckout && cwd
      ? vcsEnvironment.status({
          environmentId: threadRef.environmentId,
          input: { cwd, includeRemote: false },
        })
      : null,
    m,
  );
  const {
    repositories,
    projectIsWorktree,
    loading,
    error: foldersError,
  } = useThreadGitRepositories({
    environmentId: threadRef.environmentId,
    projectId: thread?.projectId,
    worktreePath: thread?.worktreePath ?? null,
    cwd,
    projection,
    loadFolders: canReadCheckout && (project?.trackedFolders?.length ?? 0) > 0,
  });
  const [repositoryPath, setRepositoryPath] = useState<string | null>(null);
  const rootIsRepo = rootStatus.data?.isRepo && projectIsWorktree !== false;
  const repository =
    repositories.find((repo) => repo.repositoryPath === repositoryPath) ??
    (rootIsRepo ? null : repositories[0]) ??
    null;
  const repositoryStatus = useEnvironmentQuery(
    canReadCheckout && repository
      ? vcsEnvironment.status({
          environmentId: threadRef.environmentId,
          input: { cwd: repository.cwd, includeRemote: false },
        })
      : null,
    m,
  );
  const status = repository ? repositoryStatus : rootStatus;
  const checkout = repository?.cwd ?? cwd;
  const mutationId = useAtomValue(environmentThreadDetails.workspaceMutationIdAtom(threadRef));
  const refreshStatus = useAtomCommand(vcsEnvironment.refreshStatus, { reportFailure: false });
  const refresh = () => {
    if (canReadCheckout && checkout)
      void refreshStatus({
        environmentId: threadRef.environmentId,
        input: { cwd: checkout, localOnly: true },
      });
  };
  const refreshKey = `canvas-changes:${threadRef.environmentId}:${checkout}`;
  useWorkspaceMutationRefresh({
    enabled: canReadCheckout,
    mutationId,
    refresh,
    resourceKey: refreshKey,
  });
  useLiveRefresh(refresh, { enabled: canReadCheckout, key: refreshKey, refreshOnShow: true });
  const checkpoints = useThreadCheckpointSummaries(threadRef);
  const turns = checkpoints.filter(turnHasChanges).toReversed();
  const [allFiles, setAllFiles] = useState(false);
  const data = status.data;
  const files = data?.workingTree.files ?? [];
  const review = (turnId?: RunId) => {
    if (turnId) useDiffPanelStore.getState().selectTurnRepository(threadRef, turnId, null);
    else {
      useDiffPanelStore
        .getState()
        .selectGitRepository(threadRef, repository?.repositoryPath ?? null);
      useDiffPanelStore.getState().selectGitScope(threadRef, "unstaged");
    }
    useRightPanelStore.getState().open(threadRef, "diff");
    onOpenThread(threadRef);
  };
  const branch =
    data?.refName ?? (data?.isRepo ? gt("Detached HEAD") : repository ? null : thread?.branch);
  function workingTreeNotice() {
    if (status.error || access.error) return status.error ?? access.error;
    if (access.isPending) return gt("Loading…");
    if (!access.canReadFiles) return gt("This connection cannot read local diffs.");
    if (scratch) return gt("Not a Git repository");
    if (!cwd || !project) return detailNotice ?? gt("Unavailable checkout");
    if (!config || !data) return gt("Loading uncommitted changes...");
    if (!repository && !rootIsRepo && foldersError) return foldersError;
    if (!repository && !rootIsRepo && loading) return gt("Loading uncommitted changes...");
    if (!data.isRepo || (!repository && projectIsWorktree === false))
      return gt("Not a Git repository");
    if (!data.hasWorkingTreeChanges && files.length === 0) return gt("Working tree is clean.");
    return null;
  }
  const notice = workingTreeNotice();
  return (
    <>
      <section className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold">{gt("Uncommitted changes")}</h3>
          {data?.isRepo && data.hasWorkingTreeChanges && !notice ? (
            <Button size="xs" variant="outline" onClick={() => review()}>
              {gt("Review changes")}
              <ArrowUpRightIcon aria-hidden />
            </Button>
          ) : null}
        </div>
        {canReadCheckout && repositories.length > 0 ? (
          <Select
            value={repository?.repositoryPath ?? ""}
            onValueChange={(path) => setRepositoryPath(path || null)}
          >
            <SelectTrigger
              size="sm"
              aria-label={gt("Repository: {name}", {
                name: repository?.name ?? gt("Project folder"),
              })}
            >
              <SelectValue>{repository?.name ?? gt("Project folder")}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {rootIsRepo ? <SelectItem value="">{gt("Project folder")}</SelectItem> : null}
              {repositories.map((repo) => (
                <SelectItem key={repo.repositoryPath} value={repo.repositoryPath}>
                  {repo.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : null}
        {checkout ? (
          <div className="flex min-w-0 flex-col gap-1 border-l-2 border-border ps-3">
            {branch ? (
              <span className="flex items-start gap-1.5 text-sm font-medium">
                <GitBranchIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span className="min-w-0 wrap-anywhere">{branch}</span>
              </span>
            ) : null}
            <span className="font-mono text-xs leading-relaxed wrap-anywhere text-secondary-label">
              {data?.workingTree.rootPath ?? checkout}
            </span>
            {!repository && shell?.linkedPullRequest ? (
              <span className="text-xs text-secondary-label">
                {gt("Pull request")} #{shell.linkedPullRequest.number}
              </span>
            ) : null}
          </div>
        ) : null}
        {notice ? (
          <p role="status" className="text-sm wrap-anywhere text-secondary-label">
            {notice}
          </p>
        ) : files.length > 0 ? (
          <div>
            <ul className="divide-y divide-border">
              {(allFiles ? files : files.slice(0, 8)).map((file) => (
                <FileRow
                  key={file.path}
                  path={file.path}
                  additions={file.insertions}
                  deletions={file.deletions}
                />
              ))}
            </ul>
            {files.length > 8 ? (
              <Button size="xs" variant="link" onClick={() => setAllFiles(!allFiles)}>
                {allFiles ? gt("Show less") : gt("Show all")}
              </Button>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-secondary-label">{gt("File details are unavailable.")}</p>
        )}
      </section>
      <section className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
        <h3 className="text-sm font-semibold">{gt("Recorded turns")}</h3>
        {detailNotice ? (
          <p role="status" className="text-sm wrap-anywhere text-secondary-label">
            {detailNotice}
          </p>
        ) : null}
        {turns.length === 0 && !detailNotice ? (
          <p className="text-sm text-secondary-label">
            {checkpoints.some((turn) => turn.status !== "ready")
              ? gt("No snapshot available for comparison.")
              : gt("No file changes recorded.")}
          </p>
        ) : null}
        {turns.slice(0, 5).map((turn) => {
          const { totals, repositories, rootFiles } = turnChanges(turn);
          return (
            <div key={turn.checkpointRef} className="rounded-lg border border-border px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h4 className="text-sm font-medium">
                    {gt("Turn {number}", { number: turn.checkpointTurnCount })}
                  </h4>
                  {totals.count > 0 ? (
                    <span className="text-xs text-secondary-label">
                      {gt("{count, plural, one {{count} file} other {{count} files}}", {
                        count: totals.count,
                      })}
                    </span>
                  ) : null}
                </div>
                {access.canReadFiles ? (
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={gt("Review turn {number}", { number: turn.checkpointTurnCount })}
                    onClick={() => review(turn.runId)}
                  >
                    {gt("Review changes")}
                    <ArrowUpRightIcon aria-hidden />
                  </Button>
                ) : null}
              </div>
              {rootFiles.length > 0 ? (
                <ul className="mt-2 divide-y divide-border">
                  {rootFiles.slice(0, 4).map((file) => (
                    <FileRow key={file.path} {...file} />
                  ))}
                </ul>
              ) : null}
              {repositories.map((repo) => (
                <div key={repo.scopeId} className="mt-2 border-t border-border pt-2">
                  <h5 className="text-xs font-semibold wrap-anywhere">{repo.name}</h5>
                  {repo.baselineMissing ? (
                    <p className="text-xs text-secondary-label">
                      {gt("No earlier snapshot to compare.")}
                    </p>
                  ) : (
                    <ul className="divide-y divide-border">
                      {repo.files.slice(0, 4).map((file) => (
                        <FileRow key={file.path} {...file} />
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          );
        })}
      </section>
    </>
  );
}
