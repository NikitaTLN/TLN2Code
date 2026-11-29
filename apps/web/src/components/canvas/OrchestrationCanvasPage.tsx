import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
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
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { deriveProviderEntriesByEnvironment } from "~/providerInstances";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useQuietThreadProjection,
  useQuietThreadShell,
  useQuietThreadShells,
} from "~/state/entities";
import { useEnvironmentIdentities } from "~/state/environments";
import { useEnvironmentShellHasSnapshot } from "~/state/shell";
import { environmentPresentations } from "~/state/presentation";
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
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SidebarInset } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AgentInspector } from "./AgentInspector";
import {
  CANVAS_STATE_LABELS,
  CANVAS_STATE_TEXT_CLASS,
  CanvasBranch,
  CanvasNodeIdentity,
  CanvasVoiceContext,
  CanvasZoomReadout,
  type CanvasProviderEntries,
  type CanvasSceneModel,
  type CanvasVoiceCue,
} from "./CanvasScene";
import { playCanvasSignals } from "./canvasSignals";
import { OrchestratorCommandBar, type CommandBarVoice } from "./OrchestratorCommandBar";
import "./orchestrationCanvas.css";
import {
  buildCanvasGraph,
  canvasAttentionTargets,
  diffCanvasSignals,
  filterCanvasShells,
  groupCanvasRoster,
  layoutCanvasGraph,
  resolveCollapsedKeys,
  selectDefaultCanvasProject,
  type CanvasGraph,
} from "./orchestrationGraph.logic";
import { useCanvasCamera, type CanvasFrame } from "./useCanvasCamera";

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

/** What the halo and caption show; it changes with each partial transcript, outside page state. */
function createVoiceCueStore() {
  let cue: CanvasVoiceCue | null = null;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => cue,
    set: (next: CanvasVoiceCue | null) => {
      if (next?.recording === cue?.recording && next?.preview === cue?.preview) return;
      cue = next;
      for (const listener of listeners) listener();
    },
  };
}

type VoiceCueStore = ReturnType<typeof createVoiceCueStore>;

/** Re-renders only the voice consumers; the scene passed as children stays as it was. */
function CanvasVoiceProvider({
  store,
  children,
}: {
  readonly store: VoiceCueStore;
  readonly children: ReactNode;
}) {
  const cue = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return <CanvasVoiceContext value={cue}>{children}</CanvasVoiceContext>;
}

export function OrchestrationCanvasPage() {
  const search = useSearch({ from: "/_chat/canvas" });
  const navigate = useNavigate();
  const gt = useGT();
  const shells = useQuietThreadShells();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const projects = sortScopedProjectsForSidebar(
    useProjects().filter((project) => project.archivedAt == null),
    shells,
    "updated_at",
  );
  const projectSnapshotReady = useEnvironmentShellHasSnapshot(
    search.env ? EnvironmentId.make(search.env) : null,
  );
  const explicitProject = projects.find(
    (candidate) => candidate.environmentId === search.env && candidate.id === search.project,
  );
  if (search.project && search.env && !explicitProject) {
    return (
      <SidebarInset className="h-dvh">
        <div className="flex flex-1 flex-col items-center justify-center gap-3">
          <p role="status">{projectSnapshotReady ? gt("Unavailable") : gt("Loading…")}</p>
          {projects.length > 0 && (
            <Menu>
              <MenuTrigger render={<Button variant="outline" />}>
                {gt("Select a project")}
              </MenuTrigger>
              <MenuPopup>
                {projects.map((entry) => (
                  <MenuItem
                    key={`${entry.environmentId}\u0000${entry.id}`}
                    onClick={() =>
                      void navigate({
                        to: "/canvas",
                        search: { env: entry.environmentId, project: entry.id },
                      })
                    }
                  >
                    {entry.title}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          )}
        </div>
      </SidebarInset>
    );
  }
  const project = explicitProject ?? selectDefaultCanvasProject(projects, shells);

  if (project === null) {
    // A pending environment cannot prove the workspace is empty.
    return bootstrapped ? <NoProjectsHero /> : <SidebarInset className="h-dvh" />;
  }
  return (
    <CanvasWorkspace
      key={`${project.environmentId}\u0000${project.id}`}
      project={project}
      projects={projects}
      search={search}
    />
  );
}

function CanvasWorkspace({
  project,
  projects,
  search,
}: {
  readonly project: EnvironmentProject;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly search: CanvasSearch;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const allShells = useQuietThreadShells();
  const entries = useAtomValue(canvasProviderEntriesAtom);
  const environments = useEnvironmentIdentities();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [foldOverrides, setFoldOverrides] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [expandedBranch, setExpandedBranch] = useState<{
    readonly focusKey: string | null;
    readonly key: string;
  } | null>(null);
  const [voiceCues] = useState(createVoiceCueStore);
  const { viewportRef, worldRef, gridRef, zoom, frame, zoomBy, centerOn, viewportHandlers } =
    useCanvasCamera({ onBackgroundClick: () => setSelectedKey(null) });

  const projectRef = { environmentId: project.environmentId, projectId: project.id };
  const shells = filterCanvasShells(allShells, projectRef);
  const requestedRef: ScopedThreadRef | null =
    search.focus === undefined
      ? null
      : { environmentId: project.environmentId, threadId: ThreadId.make(search.focus) };
  const requestedKey = requestedRef === null ? null : threadKey(requestedRef);
  const projection = useQuietThreadProjection(requestedRef)?.projection ?? null;
  const graph = buildCanvasGraph({
    shells,
    project: projectRef,
    selectedKey,
    focusKey: requestedKey,
    focus:
      projection === null
        ? null
        : {
            subagents: projection.subagents,
            messages: projection.messages,
            visibleTurnItems: projection.visibleTurnItems,
          },
  });
  const { focusKey } = graph;
  const focusRef = focusKey === null ? null : parseThreadKey(focusKey);
  const focusShell = useQuietThreadShell(focusRef);
  const collapsed = resolveCollapsedKeys(graph, focusKey, foldOverrides);
  const expandedKey = expandedBranch?.focusKey === focusKey ? expandedBranch.key : null;
  const layout = layoutCanvasGraph(graph, { focusKey, collapsed, expandedKey });

  const focusOn = (key: string) => {
    const ref = parseThreadKey(key);
    setExpandedBranch(null);
    void navigate({
      to: "/canvas",
      search: { env: project.environmentId, project: project.id, focus: ref.threadId },
    });
  };
  const openThread = (ref: ScopedThreadRef) =>
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });

  const focusThreadId = focusRef?.threadId ?? null;
  const pinned =
    search.env === project.environmentId &&
    search.project === project.id &&
    (focusThreadId === null || search.focus === focusThreadId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes the view the canvas resolved into the URL, so a newer thread never takes the centre by itself
  useEffect(() => {
    if (pinned) return;
    void navigate({
      to: "/canvas",
      search: {
        env: project.environmentId,
        project: project.id,
        ...(focusThreadId === null ? {} : { focus: focusThreadId }),
      },
      replace: true,
    });
  }, [pinned, navigate, project.environmentId, project.id, focusThreadId]);

  // One view is a project, an orchestrator, and whether its structure has loaded. A graph from
  // another view is never compared, so switching views plays no signals.
  const loaded = focusKey !== null && focusKey === requestedKey && projection !== null;
  const view = `${focusKey ?? ""}\u0000${loaded}`;
  const lastSnapshot = useRef<{ readonly view: string; readonly graph: CanvasGraph } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays the execution events between two committed graphs as one-shot DOM animations, before paint so a spawned node never flashes in at full size
  useLayoutEffect(() => {
    const world = worldRef.current;
    const before = lastSnapshot.current;
    lastSnapshot.current = { view, graph };
    if (!world || before === null || before.view !== view || before.graph === graph) return;
    const visibleKey = (key: string): string | null => {
      let current: string | null = key;
      while (current !== null && !layout.nodes.has(current)) {
        current = graph.nodes.get(current)?.parentKey ?? null;
      }
      return current;
    };
    playCanvasSignals(world, diffCanvasSignals(before.graph, graph), visibleKey);
  }, [worldRef, lastSnapshot, graph, layout, view]);

  const selected = selectedKey === null ? null : (graph.inspectorNodes.get(selectedKey) ?? null);
  const inspectorOpen = selected !== null;
  const { bounds, focusBounds, expandedBounds } = layout;
  const framedBranch = expandedBounds === null ? null : expandedKey;
  const expandedMinX = expandedBounds?.minX ?? 0;
  const expandedMinY = expandedBounds?.minY ?? 0;
  const expandedMaxX = expandedBounds?.maxX ?? 0;
  const expandedMaxY = expandedBounds?.maxY ?? 0;
  const framed = useRef<{
    readonly focus: string | null;
    readonly inspector: boolean;
    readonly branch: string | null;
  } | null>(null);
  const frameScene = useEffectEvent(
    (target: CanvasFrame, focus: string | null, inspector: boolean, branch: string | null) => {
      const previous = framed.current;
      const first = previous === null;
      const refocused =
        first ||
        previous.focus !== focus ||
        previous.inspector !== inspector ||
        previous.branch !== branch;
      framed.current = { focus, inspector, branch };
      frame(target, { force: refocused, glide: !first });
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- frames the scene in the viewport, whose size only the DOM knows, before the first paint and whenever the scene's extent or the inspector changes
  useLayoutEffect(() => {
    frameScene(
      {
        all: { minX: bounds.minX, minY: bounds.minY, maxX: bounds.maxX, maxY: bounds.maxY },
        focus: {
          minX: focusBounds.minX,
          minY: focusBounds.minY,
          maxX: focusBounds.maxX,
          maxY: focusBounds.maxY,
        },
        expanded:
          framedBranch === null
            ? null
            : { minX: expandedMinX, minY: expandedMinY, maxX: expandedMaxX, maxY: expandedMaxY },
      },
      focusKey,
      inspectorOpen,
      framedBranch,
    );
  }, [
    bounds.minX,
    bounds.minY,
    bounds.maxX,
    bounds.maxY,
    focusBounds.minX,
    focusBounds.minY,
    focusBounds.maxX,
    focusBounds.maxY,
    expandedMinX,
    expandedMinY,
    expandedMaxX,
    expandedMaxY,
    focusKey,
    inspectorOpen,
    framedBranch,
  ]);

  // A node the user asked to see, centred once the render that unfolded it has committed.
  const centerRequest = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- centres a requested node only after its unfolded position is laid out, and after the inspector's refit
  useLayoutEffect(() => {
    const key = centerRequest.current;
    if (key === null) return;
    centerRequest.current = null;
    const place = layout.nodes.get(key);
    if (place) centerOn(place);
  });

  const attention = canvasAttentionTargets(graph);
  const showNextWaiting = () => {
    const current = selectedKey === null ? -1 : attention.indexOf(selectedKey);
    const key = attention[(current + 1) % attention.length];
    if (key === undefined) return;
    if (!graph.nodes.has(key)) {
      setSelectedKey(key);
      focusOn(key);
      return;
    }
    const folded: string[] = [];
    for (
      let parent = graph.nodes.get(key)?.parentKey ?? null;
      parent !== null;
      parent = graph.nodes.get(parent)?.parentKey ?? null
    ) {
      if (collapsed.has(parent)) folded.push(parent);
    }
    const place = layout.nodes.get(key);
    if (key === selectedKey && folded.length === 0) {
      if (place) centerOn(place);
      return;
    }
    centerRequest.current = key;
    setSelectedKey(key);
    if (folded.length > 0) {
      setFoldOverrides((overrides) => {
        const next = new Map(overrides);
        for (const parent of folded) next.set(parent, false);
        return next;
      });
    }
  };

  const onVoiceChange = (voice: CommandBarVoice | null) => {
    const toOrchestrator = voice !== null && voice.target === "orchestrator";
    const recording = toOrchestrator && voice.phase === "recording";
    voiceCues.set(toOrchestrator ? { recording, preview: voice.preview } : null);
    worldRef.current
      ?.querySelector<HTMLElement>("[data-canvas-voice-halo]")
      ?.style.setProperty("--canvas-voice-level", recording ? String(voice.level) : "0");
  };

  const scene: CanvasSceneModel = {
    graph,
    layout,
    focusKey,
    selectedKey,
    entries,
    onSelect: setSelectedKey,
    onFocus: focusOn,
    onToggleFold: (key, fold) => {
      setFoldOverrides((current) => new Map(current).set(key, fold));
      setExpandedBranch((current) =>
        fold ? (current?.key === key ? null : current) : { focusKey, key },
      );
    },
  };
  const multipleEnvironments = new Set(projects.map((entry) => entry.environmentId)).size > 1;
  const environmentLabel = (environmentId: string) =>
    environments.find((environment) => environment.environmentId === environmentId)?.label;
  const focusNode = focusKey === null ? undefined : graph.nodes.get(focusKey);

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
            {attention.length > 0 ? (
              <Button variant="warning-outline" size="sm" onClick={showNextWaiting}>
                {gt("{count, plural, one {{count} needs you} other {{count} need you}}", {
                  count: attention.length,
                  $context: "agents waiting on the user's approval or answer",
                })}
              </Button>
            ) : null}
            {graph.roster.length > 0 ? (
              <CanvasRosterMenu
                graph={graph}
                focusKey={focusKey}
                entries={entries}
                onFocus={focusOn}
              />
            ) : null}
            <CanvasControl label={gt("Zoom out")} onClick={() => zoomBy(1 / 1.25)}>
              <MinusIcon aria-hidden />
            </CanvasControl>
            <CanvasZoomReadout zoom={zoom} />
            <CanvasControl label={gt("Zoom in")} onClick={() => zoomBy(1.25)}>
              <PlusIcon aria-hidden />
            </CanvasControl>
            <CanvasControl
              label={gt("Fit agents to view")}
              onClick={() => {
                setExpandedBranch(null);
                if (framedBranch === null) {
                  frame({ all: bounds, focus: focusBounds }, { force: true, glide: true });
                }
              }}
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
              <div ref={gridRef} data-canvas-grid aria-hidden />
              <div ref={worldRef} data-canvas-world>
                <CanvasVoiceProvider store={voiceCues}>
                  {graph.roots.map((root) => (
                    <CanvasBranch key={root} nodeKey={root} scene={scene} />
                  ))}
                </CanvasVoiceProvider>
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
            </div>
            <OrchestratorCommandBar
              project={project}
              orchestrator={
                focusRef !== null && focusShell !== null && focusNode !== undefined
                  ? {
                      ref: focusRef,
                      title: focusShell.title,
                      runtimeMode: focusShell.runtimeMode,
                      interactionMode: focusShell.interactionMode,
                      status: focusNode.state,
                      hasPendingApprovals: focusShell.hasPendingApprovals,
                    }
                  : null
              }
              onReviewApproval={() => setSelectedKey(focusKey)}
              onVoiceChange={onVoiceChange}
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

/** Every thread in play, by what it needs from the user; picking one centres the canvas on it. */
function CanvasRosterMenu({
  graph,
  focusKey,
  entries,
  onFocus,
}: {
  readonly graph: CanvasGraph;
  readonly focusKey: string | null;
  readonly entries: CanvasProviderEntries;
  readonly onFocus: (key: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const groups = groupCanvasRoster(graph);
  const count = groups.needsYou.length > 0 ? groups.needsYou.length : groups.running.length;
  const sections = [
    { id: "needs-you", label: gt("Needs you"), keys: groups.needsYou },
    { id: "running", label: gt("Running"), keys: groups.running },
    { id: "recent", label: gt("Recent"), keys: groups.recent },
  ].filter((section) => section.keys.length > 0);
  return (
    <Menu>
      <MenuTrigger render={<Button variant="ghost" size="sm" />}>
        <UsersIcon aria-hidden />
        <T context="the menu of every orchestrating thread on the canvas">Threads</T>
        {count > 0 ? (
          <span
            className={cn(
              "tabular-nums",
              groups.needsYou.length > 0 ? "text-warning-foreground" : "text-info-foreground",
            )}
          >
            {count}
          </span>
        ) : null}
      </MenuTrigger>
      <MenuPopup align="end">
        {sections.map((section, position) => (
          <MenuGroup key={section.id}>
            {position > 0 ? <MenuSeparator /> : null}
            <MenuGroupLabel>{section.label}</MenuGroupLabel>
            {section.keys.map((key) => {
              const node = graph.rosterNodes.get(key);
              if (!node) return null;
              return (
                <MenuItem key={key} onClick={() => onFocus(key)}>
                  <CanvasNodeIdentity node={node} entries={entries} />
                  <span
                    className={cn("max-w-64 truncate", key === focusKey ? "font-medium" : null)}
                  >
                    {node.title}
                  </span>
                  <MenuItemDetail>
                    <span className={CANVAS_STATE_TEXT_CLASS[node.state]}>
                      {m(CANVAS_STATE_LABELS[node.state])}
                    </span>
                  </MenuItemDetail>
                </MenuItem>
              );
            })}
          </MenuGroup>
        ))}
      </MenuPopup>
    </Menu>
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
