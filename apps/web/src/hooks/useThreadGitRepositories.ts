import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  threadChangedRepositories,
  threadGitRepositories,
} from "@t3tools/client-runtime/state/thread-repositories";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { filesystemEnvironment } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";

export function useThreadGitRepositories(input: {
  environmentId: EnvironmentId | undefined;
  projectId: ProjectId | undefined;
  worktreePath: string | null;
  cwd: string | null;
  projection: ThreadStructure | undefined;
  loadFolders: boolean;
}) {
  const { environmentId, projectId, worktreePath } = input;
  const task = useEnvironmentQuery(
    input.loadFolders && environmentId && worktreePath !== null
      ? filesystemEnvironment.taskFolder({ environmentId, input: { worktreePath } })
      : null,
  );
  const project = useEnvironmentQuery(
    input.loadFolders && environmentId && projectId && worktreePath === null
      ? filesystemEnvironment.listFolders({ environmentId, input: { projectId } })
      : null,
  );
  return {
    repositories: threadGitRepositories({
      changed: input.projection ? threadChangedRepositories(input.projection) : [],
      taskFolder: task.data?.taskFolder ?? null,
      folders: project.data?.folders ?? null,
      threadCwd: input.cwd,
    }),
    projectIsWorktree: task.data?.taskFolder?.projectIsWorktree,
    loading: task.isPending || project.isPending,
    error: task.error ?? project.error,
  };
}
