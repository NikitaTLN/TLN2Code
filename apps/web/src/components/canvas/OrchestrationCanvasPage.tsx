import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, MinusIcon, PlusIcon, ScanIcon, UsersIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { deriveProviderEntriesByEnvironment } from "~/providerInstances";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useQuietThreadProjection,
  useQuietThreadShell,
  useQuietThreadShells,
} from "~/state/entities";
import { useEnvironmentIdentities } from "~/state/environments";
import { environmentPresentations } from "~/state/presentation";
import { environmentThreadShells } from "~/state/threads";
import { buildThreadRouteParams } from "~/threadRoutes";

import { NoProjectsHero } from "../NoProjectsHero";
import { sortScopedProjectsForSidebar } from "../Sidebar.logic";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button, InlineButton } from "../ui/button";
import { Menu, MenuItem, MenuItemDetail, MenuPopup, MenuTrigger } from "../ui/menu";
import { SidebarInset } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AgentInspector } from "./AgentInspector";
import {
  CANVAS_STATE_LABELS,
  CANVAS_STATE_TEXT_CLASS,
  CanvasBranch,
  CanvasNodeIdentity,
  type CanvasSceneModel,
} from "./CanvasScene";
import { createActivityTicker, playCanvasSignals } from "./canvasSignals";
import { OrchestratorCommandBar } from "./OrchestratorCommandBar";
import "./orchestrationCanvas.css";
import {
  buildCanvasGraph,
  diffCanvasSignals,
  layoutCanvasGraph,
  resolveCollapsedKeys,
  selectDefaultCanvasProject,
  type CanvasBounds,
  type CanvasGraph,
} from "./orchestrationGraph.logic";
import { useCanvasCamera } from "./useCanvasCamera";

export interface CanvasSearch {
  readonly env?: string;
  readonly project?: string;
  readonly focus?: string;
}

export function canvasSearchFromUrl(search: Record<string, unknown>): CanvasSearch {
  const text = (value: unknown) =>
    typeof value === "string" && value.length > 0 ? value : undefined;
  const env = text(search.env);
  const project = text(search.project);
  const focus = text(search.focus);
  return {
    ...(env === undefined ? {} : { env }),
    ...(project === undefined ? {} : { project }),
    ...(focus === undefined ? {} : { focus }),
  };
}

// Instance ids repeat across environments, so entries stay grouped by environment.
const canvasProviderEntriesAtom = Atom.make((get) => {
  const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
  return deriveProviderEntriesByEnvironment(
    [...get(environmentPresentations.serverConfigsAtom)].map(
      ([environmentId, config]) =>
        [environmentId, providersByEnvironment.get(environmentId) ?? [], config.settings] as const,
    ),
  );
}).pipe(Atom.withLabel("web-canvas-provider-entries"));

export function OrchestrationCanvasPage() {
  const search = useSearch({ from: "/_chat/canvas" });
  const shells = useQuietThreadShells();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const projects = sortScopedProjectsForSidebar(
    useProjects().filter((project) => project.archivedAt == null),
    shells,
    "updated_at",
  );
  const project =
    projects.find(
      (candidate) => candidate.environmentId === search.env && candidate.id === search.project,
    ) ?? selectDefaultCanvasProject(projects, shells);

  if (project === null) {
    // A pending environment cannot prove the workspace is empty.
    return bootstrapped ? <NoProjectsHero /> : <SidebarInset className="h-dvh" />;
  }
  return (
    <CanvasWorkspace
      key={`${project.environmentId}\u0000${project.id}`}
      project={project}
      projects={projects}
      requestedFocus={search.focus ?? null}
    />
  );
}

function CanvasWorkspace({
  project,
  projects,
  requestedFocus,
}: {
  readonly project: EnvironmentProject;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly requestedFocus: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const shells = useQuietThreadShells();
  const entries = useAtomValue(canvasProviderEntriesAtom);
  const environments = useEnvironmentIdentities();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [foldOverrides, setFoldOverrides] = useState<ReadonlyMap<string, boolean>>(new Map());
  const { viewportRef, worldRef, zoomPercent, frame, zoomBy, viewportHandlers } = useCanvasCamera({
    onBackgroundClick: () => setSelectedKey(null),
  });

  const projectRef = { environmentId: project.environmentId, projectId: project.id };
  const requestedKey =
    requestedFocus === null
      ? null
      : threadKey({
          environmentId: project.environmentId,
          threadId: ThreadId.make(requestedFocus),
        });
  const shellGraph = buildCanvasGraph({
    shells,
    project: projectRef,
    focusKey: requestedKey,
    focusRecords: null,
  });
  const focusKey =
    requestedKey !== null && shellGraph.roster.includes(requestedKey)
      ? requestedKey
      : (shellGraph.roster[0] ?? null);
  const focusRef = focusKey === null ? null : parseThreadKey(focusKey);
  const focusShell = useQuietThreadShell(focusRef);
  const focusRecords = useQuietThreadProjection(focusRef)?.projection.subagents ?? null;
  const graph =
    focusRecords === null
      ? shellGraph
      : buildCanvasGraph({ shells, project: projectRef, focusKey, focusRecords });
  const layout = layoutCanvasGraph(graph, {
    focusKey,
    collapsed: resolveCollapsedKeys(graph, focusKey, foldOverrides),
  });

  const focusOn = (key: string) => {
    const ref = parseThreadKey(key);
    void navigate({
      to: "/canvas",
      search: { env: project.environmentId, project: project.id, focus: ref.threadId },
      replace: true,
    });
  };
  const openThread = (ref: ScopedThreadRef) =>
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });

  // One view is a project, an orchestrator, and whether its records have loaded. A graph from
  // another view is never compared, so switching views plays no signals.
  const view = `${focusKey ?? ""}\u0000${focusRecords !== null}`;
  const previous = useRef<{ readonly view: string; readonly graph: CanvasGraph } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays the execution events between two committed graphs as one-shot DOM animations
  useEffect(() => {
    const world = worldRef.current;
    const before = previous.current;
    previous.current = { view, graph };
    if (!world || before === null) return;
    if (before.view !== view) return;
    const visibleKey = (key: string): string | null => {
      let current: string | null = key;
      while (current !== null && !layout.nodes.has(current)) {
        current = graph.nodes.get(current)?.parentKey ?? null;
      }
      return current;
    };
    playCanvasSignals(world, diffCanvasSignals(before.graph, graph), visibleKey);
  }, [worldRef, graph, layout, view]);

  const loaded = focusKey === null || focusRecords !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- arms the grow-in transition one frame after the first complete scene is painted, so loading does not animate
  useEffect(() => {
    const world = worldRef.current;
    if (!loaded || !world) return;
    const frame = requestAnimationFrame(() => {
      world.dataset.live = "true";
    });
    return () => cancelAnimationFrame(frame);
  }, [loaded, worldRef]);

  const { bounds, focusBounds } = layout;
  const framedFocus = useRef<string | null | undefined>(undefined);
  const frameScene = useEffectEvent(
    (all: CanvasBounds, focus: CanvasBounds, key: string | null) => {
      const first = framedFocus.current === undefined;
      const refocused = framedFocus.current !== key;
      framedFocus.current = key;
      frame({ all, focus }, { force: refocused, glide: !first });
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- frames the scene in the viewport, whose size only the DOM knows, before the first paint
  useLayoutEffect(() => {
    frameScene(bounds, focusBounds, focusKey);
  }, [bounds, focusBounds, focusKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ripples working nodes on streamed thread updates without rendering the canvas for each one
  useEffect(() => {
    const tick = createActivityTicker(() => worldRef.current);
    const read = (threads: ReadonlyArray<(typeof shells)[number]>) =>
      tick(
        threads.map(
          (thread) =>
            [
              threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
              thread.updatedAt,
            ] as const,
        ),
      );
    read(appAtomRegistry.get(environmentThreadShells.threadShellsAtom));
    return appAtomRegistry.subscribe(environmentThreadShells.threadShellsAtom, read);
  }, [worldRef]);

  const scene: CanvasSceneModel = {
    graph,
    layout,
    focusKey,
    selectedKey,
    entries,
    onSelect: setSelectedKey,
    onFocus: focusOn,
    onToggleFold: (key, collapsed) =>
      setFoldOverrides((current) => new Map(current).set(key, collapsed)),
  };
  const selected = selectedKey === null ? null : (graph.nodes.get(selectedKey) ?? null);
  const multipleEnvironments = new Set(projects.map((entry) => entry.environmentId)).size > 1;
  const environmentLabel = (environmentId: string) =>
    environments.find((environment) => environment.environmentId === environmentId)?.label;

  return (
    <SidebarInset
      {...workspaceAreaProps("canvas", 1, gt("Canvas", { $context: "the live view of agents" }))}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="relative bg-background">
          <WorkspaceBreadcrumb ariaLabel={gt("Canvas breadcrumb")}>
            <WorkspaceBreadcrumbItem>
              <h1 className="truncate">
                <T context="page title, the live view of agents">Canvas</T>
              </h1>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator />
            <WorkspaceBreadcrumbItem current className="[-webkit-app-region:no-drag]">
              <Menu>
                <MenuTrigger
                  render={<InlineButton />}
                  className="group/canvas-project max-w-full min-w-0"
                >
                  <WorkspaceBreadcrumbText>{project.title}</WorkspaceBreadcrumbText>
                  <ChevronDownIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground opacity-60 transition-opacity group-hover/canvas-project:opacity-100 group-data-popup-open/canvas-project:opacity-100"
                  />
                </MenuTrigger>
                <MenuPopup align="start">
                  {projects.map((entry) => (
                    <MenuItem
                      key={`${entry.environmentId}\u0000${entry.id}`}
                      onClick={() =>
                        void navigate({
                          to: "/canvas",
                          search: { env: entry.environmentId, project: entry.id },
                          replace: true,
                        })
                      }
                    >
                      <span className="max-w-64 truncate">{entry.title}</span>
                      {multipleEnvironments ? (
                        <MenuItemDetail>{environmentLabel(entry.environmentId)}</MenuItemDetail>
                      ) : null}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="min-w-0 flex-1" />
          <div
            className="flex items-center gap-1 [-webkit-app-region:no-drag]"
            data-workspace-titlebar-controls
          >
            {graph.roster.length > 0 ? (
              <Menu>
                <MenuTrigger render={<Button variant="ghost" size="sm" />}>
                  <UsersIcon aria-hidden />
                  <T>Agents</T>
                  <span className="text-muted-foreground tabular-nums">{graph.roster.length}</span>
                </MenuTrigger>
                <MenuPopup align="end">
                  {graph.roster.map((key) => {
                    const shell = shellGraph.nodes.get(key) ?? graph.nodes.get(key);
                    if (!shell) return null;
                    return (
                      <MenuItem key={key} onClick={() => focusOn(key)}>
                        <CanvasNodeIdentity node={shell} entries={entries} />
                        <span className="max-w-64 truncate">{shell.title}</span>
                        <MenuItemDetail>
                          <span className={CANVAS_STATE_TEXT_CLASS[shell.state]}>
                            {m(CANVAS_STATE_LABELS[shell.state])}
                          </span>
                        </MenuItemDetail>
                      </MenuItem>
                    );
                  })}
                </MenuPopup>
              </Menu>
            ) : null}
            <CanvasControl label={gt("Zoom out")} onClick={() => zoomBy(1 / 1.25)}>
              <MinusIcon aria-hidden />
            </CanvasControl>
            <span className="w-10 text-center text-xs text-muted-foreground tabular-nums">
              {gt("{percent}%", { percent: zoomPercent })}
            </span>
            <CanvasControl label={gt("Zoom in")} onClick={() => zoomBy(1.25)}>
              <PlusIcon aria-hidden />
            </CanvasControl>
            <CanvasControl
              label={gt("Fit agents to view")}
              onClick={() =>
                frame({ all: bounds, focus: focusBounds }, { force: true, glide: true })
              }
            >
              <ScanIcon aria-hidden />
            </CanvasControl>
          </div>
        </WorkspacePageHeader>
        <div className="relative flex min-h-0 flex-1">
          <div className="relative min-w-0 flex-1">
            <div
              ref={viewportRef}
              data-canvas-viewport
              className="size-full"
              onPointerDown={viewportHandlers.onPointerDown}
              onPointerMove={viewportHandlers.onPointerMove}
              onPointerUp={viewportHandlers.onPointerUp}
              onPointerCancel={viewportHandlers.onPointerCancel}
            >
              <div ref={worldRef} data-canvas-world>
                {graph.roots.map((root) => (
                  <CanvasBranch key={root} nodeKey={root} scene={scene} />
                ))}
              </div>
            </div>
            {graph.roots.length === 0 ? (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 px-6 pb-40 text-center">
                <p className="text-sm font-medium text-foreground">
                  <T>No agents are active in this project</T>
                </p>
                <p className="max-w-sm text-sm text-muted-foreground">
                  <T>Describe the work below to start one. Its agents appear here as they run.</T>
                </p>
              </div>
            ) : null}
            <OrchestratorCommandBar
              project={project}
              orchestrator={
                focusRef !== null && focusShell !== null
                  ? {
                      ref: focusRef,
                      title: focusShell.title,
                      runtimeMode: focusShell.runtimeMode,
                      interactionMode: focusShell.interactionMode,
                    }
                  : null
              }
              voiceTargetRef={viewportRef}
              onLaunched={(ref) => focusOn(threadKey(ref))}
            />
          </div>
          {selected !== null ? (
            <AgentInspector
              key={selected.key}
              node={selected}
              entries={entries}
              canFocus={selected.parentKey === null && selected.key !== focusKey}
              onFocus={() => focusOn(selected.key)}
              onOpenThread={openThread}
              onClose={() => setSelectedKey(null)}
            />
          ) : null}
        </div>
      </div>
    </SidebarInset>
  );
}

function CanvasControl({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button variant="ghost" size="icon-xs" aria-label={label} onClick={onClick}>
            {children}
          </Button>
        }
      />
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}
