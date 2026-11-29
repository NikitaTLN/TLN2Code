import { useAtomValue } from "@effect/atom-react";
import {
  continueIssuePage,
  groupIssues,
  holdIssuePages,
  issueCursorsForHost,
  issueFilterScopes,
  issueTrackerKey,
  createIssuePageRereader,
  type HeldIssuePage,
} from "@t3tools/client-runtime/issue-list";
import { issueTrackerDetailText } from "@t3tools/client-runtime/state/issue-trackers";
import { issueEntryKey } from "@t3tools/client-runtime/state/issues";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type {
  EnvironmentId,
  IssueInvolvement,
  IssueListCursors,
  IssueListInput,
  IssueListSort,
  IssueListState,
  IssueRef,
  IssueTrackerKind,
  IssueTrackerSummary,
  ProjectId,
  PullRequestRef,
} from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  ArrowDownUpIcon,
  AtSignIcon,
  CalendarArrowDownIcon,
  CircleCheckIcon,
  ClockIcon,
  LayersIcon,
  PenLineIcon,
  Plug2Icon,
  UserCheckIcon,
  UsersIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";

import { IssueDetailPanel } from "~/components/issue/IssueDetailPanel";
import { IssueRow, type IssueRowTarget } from "~/components/issue/IssueRow";
import {
  issueListPreferences,
  writeIssueListPreferences,
  type IssueListPreferences,
} from "~/components/issue/issueListPreferences";
import { IssueGlyph, issueTrackerPresentation } from "~/components/issue/issuePresentation";
import { PullRequestDetailPanel } from "~/components/pullRequest/PullRequestDetailPanel";
import { PullRequestMarkdownPanelContext } from "~/components/pullRequest/PullRequestMarkdown";
import { PullRequestListGhost } from "~/components/pullRequest/PullRequestGhosts";
import {
  ListFailureBanner,
  ListGroupHeader,
  ListLoadMoreFooter,
} from "~/components/pullRequest/PullRequestListGroups";
import {
  pullRequestProjectKey,
  PullRequestSearchInput,
  type PullRequestFilterOption,
} from "~/components/pullRequest/PullRequestListFilters";
import { m, type MessageResolver } from "~/i18n/messages";
import { resolveFilterOptions } from "../pullRequest/pullRequestListOptions";
import { IssueFiltersMenu } from "./IssueListFilterPickers";
import { issueFilterProjects, issueListTargets, issueProjectKeys } from "./issuesSearch.logic";
import { ISSUE_SAVED_VIEWS } from "./issueSavedViews";
import { SavedViewsMenu } from "~/components/SavedViewsMenu";
import { PullRequestCompactFilterMenu } from "../pullRequest/PullRequestCompactFilterMenu";
import { PullRequestsUnavailableState } from "~/components/pullRequest/PullRequestsUnavailableState";
import { RightPanelTabs, type RightPanelTabsHandle } from "~/components/RightPanelTabs";
import {
  copyChangeRequestLink,
  getListPageShortcutContext,
  useListPagePanelChrome,
  useListPageShortcuts,
} from "~/components/ListPagePanelChrome";
import { WorkspaceListColumn } from "~/components/WorkspaceListColumn";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { SidebarInset } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { useOpenPanelPullRequestUrl } from "~/hooks/useOpenPanelPullRequestUrl";
import { useStableCallback } from "~/hooks/useStableCallback";
import { usePanelAnimationSettings, usePanelPresence } from "~/panelAnimations";
import {
  ISSUES_PANEL_REF,
  selectActiveRightPanelSurface,
  selectSelectedRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
  type PullRequestSurface,
  type RightPanelSurface,
} from "~/rightPanelStore";
import { useAtomCommand } from "~/state/use-atom-command";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useProjects } from "~/state/entities";
import { useEnvironments, useIssuesSupported } from "~/state/environments";
import { issueEnvironment, useIssueList } from "~/state/issues";
import { useEnvironmentQuery } from "~/state/query";
import { primaryServerKeybindingsAtom } from "~/state/server";

export interface IssuesSearch extends IssueListPreferences {
  readonly selectedEnvironmentId?: EnvironmentId | undefined;
  readonly selectedProjectId?: ProjectId | undefined;
  /** Part of the panel tab's identity, so a link reopens the tab a row press opened. */
  readonly selectedHost?: string | undefined;
  readonly tracker?: string | undefined;
  readonly scope?: string | undefined;
  readonly key?: string | undefined;
}

const STATE_TABS = [
  { value: "all", label: msg("All", { $context: "issue filter" }), Icon: LayersIcon },
  { value: "open", label: msg("Open", { $context: "issue state" }), Icon: IssueGlyph.issue },
  { value: "closed", label: msg("Closed", { $context: "issue state" }), Icon: CircleCheckIcon },
] as const satisfies ReadonlyArray<PullRequestFilterOption<IssueListState>>;

const INVOLVEMENT_TABS = [
  { value: "all", label: msg("All", { $context: "issue filter" }), Icon: UsersIcon },
  { value: "assigned", label: msg("Assigned to me"), Icon: UserCheckIcon },
  { value: "authored", label: msg("Opened by me"), Icon: PenLineIcon },
  { value: "mentioned", label: msg("Mentioning me"), Icon: AtSignIcon },
] as const satisfies ReadonlyArray<PullRequestFilterOption<IssueInvolvement>>;

const SORT_OPTIONS = [
  { value: "updated", label: msg("Recently updated"), Icon: ClockIcon },
  {
    value: "created",
    label: msg("Newest", { $context: "sort order" }),
    Icon: CalendarArrowDownIcon,
  },
] as const satisfies ReadonlyArray<PullRequestFilterOption<IssueListSort>>;

const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 300;
const INTENT_DELAY_MS = 150;
const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_RECORD = {} as const;
const EMPTY_MAP = new Map<string, string>();

/** In the panel's key order, so a prefetch warms the very detail atom the panel then reads. */
function issueDetailReference(target: {
  readonly projectId: string;
  readonly tracker: string;
  readonly host?: string | undefined;
  readonly scope: string;
  readonly key: string;
}): IssueRef {
  return {
    projectId: target.projectId as ProjectId,
    tracker: target.tracker as IssueTrackerKind,
    ...(target.host ? { host: target.host.toLowerCase() } : {}),
    scope: target.scope,
    key: target.key,
  };
}

/** Reads the detail a row's panel will ask for once the pointer or focus rests on the row. */
function useIssueIntentPrefetch(isListed: (target: IssueRowTarget) => boolean) {
  const [target, setTarget] = useState<IssueRowTarget | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // A removed row fires no leave event.
  const listed = target !== null && isListed(target);
  if (target !== null && !listed) setTarget(null);
  useEnvironmentQuery(
    target === null || !listed
      ? null
      : issueEnvironment.detail({
          environmentId: target.environmentId,
          input: issueDetailReference(target),
        }),
  );
  return useStableCallback((next: IssueRowTarget | null) => {
    clearTimeout(timer.current);
    if (next === null) {
      setTarget(null);
      return;
    }
    timer.current = setTimeout(() => setTarget(next), INTENT_DELAY_MS);
  });
}

function copyIssueLink(url: string) {
  void writeTextToClipboard(url, {
    target: "link",
    unavailableMessage: msg("Clipboard API is unavailable while copying link."),
    failureMessage: msg("Failed to copy link to the clipboard."),
  }).then(undefined, (error) =>
    toastManager.add({
      type: "error",
      title: m(msg("Could not copy the link")),
      description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
    }),
  );
}

function hostOptionsFor(
  trackers: ReadonlyArray<IssueTrackerSummary>,
  chosen: string | undefined,
  resolve: MessageResolver,
) {
  const hosts = new Map<string, IssueTrackerSummary>();
  const ordered = [...trackers].sort((a, b) =>
    issueTrackerKey(a).localeCompare(issueTrackerKey(b)),
  );
  for (const tracker of ordered) {
    const existing = hosts.get(tracker.host);
    if (existing === undefined || (!existing.configured && tracker.configured))
      hosts.set(tracker.host, tracker);
  }
  return [
    { value: "", label: resolve(msg("All", { $context: "issue filter" })), Icon: Plug2Icon },
    // A remembered host no project is on any more stays listed, so the filter can be taken off.
    ...(chosen !== undefined && !hosts.has(chosen)
      ? [{ value: chosen, label: chosen, Icon: Plug2Icon }]
      : []),
    ...[...hosts.values()].map((tracker) => ({
      value: tracker.host,
      label:
        hosts.size > 1 && issueTrackerPresentation(tracker.tracker).providerName === tracker.host
          ? tracker.host
          : `${issueTrackerPresentation(tracker.tracker).providerName} (${tracker.host})`,
      Icon: issueTrackerPresentation(tracker.tracker).Icon,
      ...(tracker.configured
        ? {}
        : {
            unavailable:
              tracker.detail === null
                ? resolve(msg("Unavailable"))
                : issueTrackerDetailText(tracker.detail, resolve),
          }),
    })),
  ];
}

export function IssuesPage() {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate({ from: "/issues" });
  const search = useSearch({ from: "/_chat/issues" });
  const { environments } = useEnvironments();
  const projects = useProjects();
  const issuesSupported = useIssuesSupported();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);

  const capabilityKnown = environments.some((environment) => environment.serverConfig !== null);
  const capableEnvironments = environments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.issues === true,
  );
  const environmentLabels = new Map(environments.map((e) => [e.environmentId, e.label] as const));
  const filterProjects = issueFilterProjects(
    projects.filter((project) =>
      capableEnvironments.some((e) => e.environmentId === project.environmentId),
    ),
    environmentLabels,
  );
  const hiddenProjects = issueProjectKeys(search.hideProjects);

  const typedQuery = search.q ?? "";
  const [sentQuery, setSentQuery] = useState(typedQuery);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounce timer that sends the typed query after SEARCH_DEBOUNCE_MS
  useEffect(() => {
    const timer = window.setTimeout(() => setSentQuery(typedQuery), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [typedQuery]);
  const listInput: IssueListInput = {
    state: search.status,
    involvement: search.who,
    limit: PAGE_SIZE,
    ...(search.host ? { host: search.host } : {}),
    ...(sentQuery ? { query: sentQuery } : {}),
    ...(search.label?.length ? { labels: search.label } : {}),
    ...(search.assignee ? { assignee: search.assignee } : {}),
    ...(search.order ? { sort: search.order } : {}),
  };
  const everyProjectHidden =
    filterProjects.length > 0 &&
    filterProjects.every((project) => hiddenProjects.has(pullRequestProjectKey(project)));
  const targets = everyProjectHidden
    ? []
    : issueListTargets(
        capableEnvironments.map((e) => e.environmentId),
        filterProjects,
        search.hideProjects,
        listInput,
      );
  const list = useIssueList(targets);
  // Refreshing a list still loading would cancel it and start over, losing the scopes already read.
  useLiveRefresh(
    () => {
      if (!list.isPending) list.reload();
    },
    { key: JSON.stringify(targets) },
  );

  const [pages, setPages] = useState<ReadonlyMap<EnvironmentId, HeldIssuePage>>(new Map());
  const held = holdIssuePages(list.answers, pages, JSON.stringify(targets));
  const loadPage = useAtomCommand(issueEnvironment.listPage, { reportFailure: false });
  const readPage = async (environmentId: EnvironmentId, cursors: IssueListCursors) => {
    const input = targets.find((target) => target.environmentId === environmentId)?.input;
    if (!input) return { failure: m(msg("The next page failed.")) };
    const result = await loadPage({ environmentId, input: { ...input, cursors } });
    if (result._tag !== "Failure") return result.value;
    const failure = squashAtomCommandFailure(result);
    return {
      failure: failure instanceof Error ? failure.message : m(msg("The next page failed.")),
    };
  };
  const [rereadPages] = useState(createIssuePageRereader);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A refreshed first page reads the pages "Load more" had reached again from the server, so they show what changed.
  useEffect(() => {
    rereadPages(held, readPage, (environmentId, next) =>
      setPages((current) => new Map(current).set(environmentId, next)),
    );
  });
  const [loadingMore, setLoadingMore] = useState<string | null>(null);
  // One tracker group's button carries on that tracker's scopes only.
  const loadMore = async (environmentId: EnvironmentId, host: string) => {
    const page = held.get(environmentId);
    const cursors = page ? issueCursorsForHost(page.nextCursors, host) : {};
    if (!page || page.rereading || Object.keys(cursors).length === 0 || loadingMore !== null)
      return;
    setLoadingMore(`${environmentId} ${host}`);
    const result = await readPage(environmentId, cursors);
    setLoadingMore(null);
    setPages((current) =>
      new Map(current).set(environmentId, continueIssuePage(page, result, cursors)),
    );
  };

  // Rows grouped per tracker account, so a tracker that cannot be read says so where its rows
  // would be, and each tracker's rows carry on from their own cursors.
  // The server names every tracker so the menu can switch hosts, but reads only the chosen one.
  const chosenHost = search.host?.toLowerCase();
  // A server older than `excludeProjectIds` still answers for hidden projects.
  const shown =
    chosenHost || hiddenProjects.size > 0
      ? new Map(
          [...held].map(([environmentId, page]) => [
            environmentId,
            {
              ...page,
              entries: page.entries.filter(
                (entry) =>
                  !hiddenProjects.has(
                    pullRequestProjectKey({ environmentId, id: entry.projectId }),
                  ),
              ),
              errors: page.errors.filter(
                (error) =>
                  !hiddenProjects.has(
                    pullRequestProjectKey({ environmentId, id: error.projectId }),
                  ),
              ),
              answer: {
                ...page.answer,
                scopes: page.answer.scopes?.filter(
                  (scope) =>
                    !hiddenProjects.has(
                      pullRequestProjectKey({ environmentId, id: scope.projectId }),
                    ),
                ),
                trackers: chosenHost
                  ? page.answer.trackers.filter(
                      (tracker) => tracker.host.toLowerCase() === chosenHost,
                    )
                  : page.answer.trackers,
              },
            },
          ]),
        )
      : held;
  const groups = groupIssues(shown, sentQuery, projects, search.order ?? "updated");
  const filterScopes = issueFilterScopes(
    shown,
    projects.filter((project) => !hiddenProjects.has(pullRequestProjectKey(project))),
  );

  const hostOptions = hostOptionsFor(
    [...held.values()].flatMap((page) => page.answer.trackers),
    search.host,
    resolve,
  );

  const updateSearch = (patch: { [Key in keyof IssuesSearch]?: IssuesSearch[Key] | undefined }) => {
    const merged = { ...search, ...patch };
    const next: IssuesSearch = {
      who: merged.who ?? search.who,
      status: merged.status ?? search.status,
      ...(merged.hideProjects?.length ? { hideProjects: merged.hideProjects } : {}),
      ...(merged.host ? { host: merged.host } : {}),
      q: merged.q || undefined,
      ...(merged.label?.length ? { label: merged.label } : {}),
      ...(merged.assignee ? { assignee: merged.assignee } : {}),
      ...(merged.order ? { order: merged.order } : {}),
      ...(merged.selectedEnvironmentId
        ? { selectedEnvironmentId: merged.selectedEnvironmentId }
        : {}),
      ...(merged.selectedProjectId ? { selectedProjectId: merged.selectedProjectId } : {}),
      ...(merged.selectedHost ? { selectedHost: merged.selectedHost } : {}),
      ...(merged.tracker ? { tracker: merged.tracker } : {}),
      ...(merged.scope ? { scope: merged.scope } : {}),
      ...(merged.key ? { key: merged.key } : {}),
    };
    writeIssueListPreferences(issueListPreferences(next));
    void navigate({ search: next, replace: true });
  };
  const clearedSelection = {
    selectedEnvironmentId: undefined,
    selectedProjectId: undefined,
    selectedHost: undefined,
    tracker: undefined,
    scope: undefined,
    key: undefined,
  } as const;

  // One shared panel for the page, with a fixed sentinel ref, as the pull-request page does.
  const rightPanelRef = capableEnvironments.length === 0 ? null : ISSUES_PANEL_REF;
  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, rightPanelRef),
  );
  const selectedSurface = useRightPanelStore((state) =>
    selectSelectedRightPanelSurface(state.byThreadKey, rightPanelRef),
  );
  const panelSurface =
    selectedSurface?.kind === "issue" || selectedSurface?.kind === "pull-request"
      ? selectedSurface
      : null;
  const { active: panelAnimationsActive, durationMs } = usePanelAnimationSettings();
  const presenceValue = { activeSurface: panelSurface, surfaces: rightPanelState.surfaces };
  const presence = usePanelPresence(
    rightPanelState.isOpen && panelSurface !== null,
    presenceValue,
    panelAnimationsActive,
    rightPanelRef?.threadId ?? null,
    durationMs,
  );
  const renderedSurface = presence.value?.activeSurface ?? null;
  const panelEnvironmentId =
    (renderedSurface?.environmentId as EnvironmentId | undefined) ??
    capableEnvironments[0]?.environmentId ??
    null;

  const panelListEntry =
    renderedSurface?.kind === "issue"
      ? (groups
          .flatMap((group) => group.rows)
          .find(
            (row) =>
              row.environmentId === panelEnvironmentId &&
              issueEntryKey(row) ===
                issueEntryKey({
                  ...renderedSurface,
                  host: renderedSurface.host ?? row.host,
                  projectId: renderedSurface.projectId as ProjectId,
                }),
          ) ?? null)
      : null;

  const selectSurfaceInUrl = (surface: RightPanelSurface | null) =>
    updateSearch(
      surface?.kind === "issue"
        ? {
            selectedEnvironmentId: surface.environmentId as EnvironmentId | undefined,
            selectedProjectId: surface.projectId as ProjectId,
            selectedHost: surface.host,
            tracker: surface.tracker,
            scope: surface.scope,
            key: surface.key,
          }
        : clearedSelection,
    );

  const selectEntry = (entry: Omit<IssueRowTarget, "host"> & { readonly host?: string }) => {
    if (rightPanelRef === null) return;
    useRightPanelStore.getState().openIssue(rightPanelRef, entry);
    updateSearch({
      selectedEnvironmentId: entry.environmentId,
      selectedProjectId: entry.projectId,
      selectedHost: entry.host,
      tracker: entry.tracker,
      scope: entry.scope,
      key: entry.key,
    });
  };

  // A link into the page names an issue before any row was pressed.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the URL-linked issue in the right panel store
  useEffect(() => {
    if (
      rightPanelRef === null ||
      !search.tracker ||
      !search.scope ||
      !search.key ||
      !search.selectedProjectId
    )
      return;
    useRightPanelStore.getState().openIssue(rightPanelRef, {
      ...(search.selectedEnvironmentId === undefined
        ? {}
        : { environmentId: search.selectedEnvironmentId }),
      projectId: search.selectedProjectId,
      ...(search.selectedHost === undefined ? {} : { host: search.selectedHost }),
      tracker: search.tracker,
      scope: search.scope,
      key: search.key,
    });
  }, [
    rightPanelRef,
    search.tracker,
    search.scope,
    search.key,
    search.selectedProjectId,
    search.selectedHost,
    search.selectedEnvironmentId,
  ]);

  const [maximized, setMaximized] = useState(false);
  const rightPanelMaximized = rightPanelState.isOpen && maximized;
  if (!rightPanelState.isOpen && maximized) setMaximized(false);

  const closeSurfaces = (surfaces: readonly RightPanelSurface[]) => {
    if (rightPanelRef === null) return;
    useRightPanelStore.getState().closeSurfaces(
      rightPanelRef,
      surfaces.map((surface) => surface.id),
    );
    selectSurfaceInUrl(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, rightPanelRef),
    );
  };
  const toggleRightPanel = () => {
    if (rightPanelRef === null) return;
    if (rightPanelState.isOpen) {
      useRightPanelStore.getState().close(rightPanelRef);
      updateSearch(clearedSelection);
      return;
    }
    if (panelSurface === null) return;
    useRightPanelStore.getState().show(rightPanelRef);
    selectSurfaceInUrl(panelSurface);
  };

  const toggleRightPanelMaximized = () => {
    if (rightPanelState.isOpen) {
      setMaximized((value) => !value);
      return;
    }
    // A closed panel opens straight into maximized.
    if (panelSurface === null) return;
    toggleRightPanel();
    setMaximized(true);
  };

  const activeSurfaceId = rightPanelState.isOpen ? panelSurface?.id : undefined;
  const openPullRequestBeside = (reference: PullRequestRef) => {
    if (rightPanelRef === null || panelEnvironmentId === null) return;
    useRightPanelStore.getState().openPullRequest(rightPanelRef, {
      projectId: reference.projectId,
      repository: reference.repository,
      number: reference.number,
      ...(reference.host === undefined ? {} : { host: reference.host }),
      environmentId: panelEnvironmentId,
    });
  };

  const openIssueSurface =
    rightPanelState.isOpen && renderedSurface?.kind === "issue" ? renderedSurface : null;
  const openIssueDetail = useEnvironmentQuery(
    openIssueSurface === null || panelEnvironmentId === null
      ? null
      : issueEnvironment.detail({
          environmentId: panelEnvironmentId,
          input: issueDetailReference(openIssueSurface),
        }),
  ).data;
  const openIssueUrl = openIssueSurface?.url ?? panelListEntry?.url ?? openIssueDetail?.url;
  const openPullRequestUrl = useOpenPanelPullRequestUrl(rightPanelRef);
  const rightPanelTabsRef = useRef<RightPanelTabsHandle>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useListPageShortcuts(keybindings, {
    "rightPanel.close":
      rightPanelState.isOpen && panelSurface !== null
        ? () => {
            if (!rightPanelTabsRef.current?.closeSelectedTabs()) closeSurfaces([panelSurface]);
          }
        : null,
    "rightPanel.toggle": panelSurface === null ? null : toggleRightPanel,
    "rightPanel.toggleMaximized":
      rightPanelState.isOpen || panelSurface !== null ? toggleRightPanelMaximized : null,
    "thread.copyReference": openIssueUrl
      ? () => copyIssueLink(openIssueUrl)
      : openPullRequestUrl
        ? () => copyChangeRequestLink(openPullRequestUrl)
        : null,
  });
  const panelChrome = useListPagePanelChrome({
    supported: rightPanelRef !== null,
    present: presence.present,
    open: rightPanelState.isOpen,
    available: panelSurface !== null,
    maximized: rightPanelMaximized,
    unavailableLabel: gt("Select an issue first"),
    keybindings,
    onToggle: toggleRightPanel,
    onToggleMaximized: toggleRightPanelMaximized,
  });

  const listedRows = new Set(
    groups.flatMap((group) =>
      group.rows.map((row) => `${row.environmentId}\u0000${issueEntryKey(row)}`),
    ),
  );
  const prefetchIssue = useIssueIntentPrefetch((target) =>
    listedRows.has(`${target.environmentId}\u0000${issueEntryKey(target)}`),
  );

  const showTracker = groups.length > 1;
  const noneAnswered = list.answers.length === 0;
  const loadingGhost = <PullRequestListGhost rows={7} caption={gt("Loading issues…")} />;

  const listBody: ReactNode = !capabilityKnown ? (
    loadingGhost
  ) : !issuesSupported ? (
    <PullRequestsUnavailableState
      title={gt("Issues unavailable")}
      error={gt("Update your T3 Code servers to browse issues.")}
    />
  ) : noneAnswered && list.isPending ? (
    loadingGhost
  ) : noneAnswered && list.error ? (
    <PullRequestsUnavailableState
      error={list.error}
      onRetry={list.retry}
      refreshing={list.isPending}
    />
  ) : everyProjectHidden ? (
    <Empty>
      <EmptyMedia variant="icon">
        <IssueGlyph.issue />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>
          <T>Every project is hidden</T>
        </EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" onClick={() => updateSearch({ hideProjects: undefined })}>
          <T>Show all projects</T>
        </Button>
      </EmptyContent>
    </Empty>
  ) : groups.length === 0 ? (
    <Empty>
      <EmptyMedia variant="icon">
        <IssueGlyph.issue />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>
          <T>No trackers to read</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>Add a project whose remote is on a supported tracker.</T>
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  ) : (
    <div className="space-y-3">
      {groups.map((group) => {
        const presentation = issueTrackerPresentation(group.tracker.tracker);
        const showScope = new Set(group.rows.map((row) => row.scope.toLowerCase())).size > 1;
        return (
          <section key={issueTrackerKey(group.tracker)} className="space-y-0.5">
            <ListGroupHeader
              icon={presentation.Icon}
              label={presentation.providerName}
              detail={
                presentation.providerName.toLowerCase() !== group.tracker.host
                  ? group.tracker.host
                  : undefined
              }
              count={group.rows.length}
            />
            {!group.tracker.configured ? (
              <p className="px-3 text-sm text-muted-foreground">
                {group.tracker.detail === null
                  ? gt("This tracker cannot be read right now.")
                  : issueTrackerDetailText(group.tracker.detail, resolve)}
              </p>
            ) : null}
            {group.errors.map((error) => (
              <p
                key={`${error.environmentId}:${error.projectTitle}`}
                className="px-3 text-xs text-destructive"
              >
                {error.projectTitle}: {error.message}
              </p>
            ))}
            {group.tracker.configured && group.rows.length === 0 && group.errors.length === 0 ? (
              <p className="px-3 text-sm text-muted-foreground">
                {sentQuery ? <T>Nothing matches that.</T> : <T>No issues under these filters.</T>}
              </p>
            ) : null}
            {group.rows.map((row) => {
              const key = issueEntryKey(row);
              const selected =
                renderedSurface?.kind === "issue" &&
                renderedSurface.environmentId === row.environmentId &&
                issueEntryKey({
                  ...renderedSurface,
                  host: renderedSurface.host ?? "",
                  projectId: renderedSurface.projectId as ProjectId,
                }) === key;
              return (
                <IssueRow
                  key={`${row.environmentId}:${key}`}
                  entry={row}
                  selected={selected}
                  showScope={showScope}
                  showTracker={showTracker}
                  {...(capableEnvironments.length > 1 && environmentLabels.has(row.environmentId)
                    ? { environmentLabel: environmentLabels.get(row.environmentId) }
                    : {})}
                  onSelect={selectEntry}
                  onIntent={prefetchIssue}
                />
              );
            })}
            {group.more.map((environmentId) => {
              const moreFailure = held.get(environmentId)?.moreFailure ?? null;
              return (
                <Fragment key={environmentId}>
                  {moreFailure === null ? null : (
                    <p className="px-3 text-xs text-destructive">{moreFailure}</p>
                  )}
                  <ListLoadMoreFooter
                    loading={loadingMore === `${environmentId} ${group.tracker.host}`}
                    loadingLabel={gt("Loading more")}
                  >
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={loadingMore !== null}
                      onClick={() => void loadMore(environmentId, group.tracker.host)}
                    >
                      {moreFailure === null ? <T>Load more</T> : <T>Retry</T>}
                    </Button>
                  </ListLoadMoreFooter>
                </Fragment>
              );
            })}
          </section>
        );
      })}
      {list.error ? (
        <ListFailureBanner onRetry={list.retry}>
          <T>
            <Var>{list.error}</Var> Showing the issues that loaded.
          </T>
        </ListFailureBanner>
      ) : null}
    </div>
  );

  const hostLabel = gt("Filter by tracker");
  const onHost = (host: string) => updateSearch({ host: host || undefined });
  const stateOptions = resolveFilterOptions(STATE_TABS, resolve);
  const involvementOptions = resolveFilterOptions(INVOLVEMENT_TABS, resolve);
  const searchInput = (
    <PullRequestSearchInput
      value={typedQuery}
      label={gt("Search issues")}
      placeholder={gt("Search issues")}
      busy={typedQuery !== sentQuery || (sentQuery.length > 0 && list.isPending)}
      onChange={(q) => updateSearch({ q: q || undefined })}
      onSubmit={setSentQuery}
    />
  );

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="relative flex min-h-0 flex-1">
        {panelChrome.overlay}
        <WorkspaceListColumn
          area="issues"
          areaLabel={gt("Issues")}
          title={<T context="page title, list of issues">Issues</T>}
          breadcrumbLabel={gt("Issues breadcrumb")}
          condensedBreadcrumbLabel={gt("Issue scope")}
          searchLabel={gt("Search issues")}
          refreshLabel={gt("Refresh issues")}
          condensedFilters={
            <>
              <PullRequestCompactFilterMenu
                label={gt("Filter by state")}
                value={search.status}
                options={stateOptions}
                onChange={(status) => updateSearch({ status })}
                className="shrink-0"
              />
              <PullRequestCompactFilterMenu
                label={gt("Filter by involvement")}
                value={search.who}
                options={involvementOptions}
                onChange={(who) => updateSearch({ who })}
              />
              {hostOptions.length > 2 ? (
                <PullRequestCompactFilterMenu
                  label={hostLabel}
                  value={search.host ?? ""}
                  options={hostOptions}
                  onChange={onHost}
                />
              ) : null}
            </>
          }
          toolbar={
            <>
              <PullRequestCompactFilterMenu
                label={gt("Sort issues")}
                triggerIcon={<ArrowDownUpIcon aria-hidden className="size-4" />}
                triggerLabel={gt("Sort", { $context: "verb, sort a list" })}
                outlined
                value={search.order ?? "updated"}
                options={resolveFilterOptions(SORT_OPTIONS, resolve)}
                onChange={(order) =>
                  updateSearch({ order: order === "created" ? "created" : undefined })
                }
              />
              <IssueFiltersMenu
                state={search.status}
                stateOptions={stateOptions}
                onState={(status) => updateSearch({ status })}
                involvement={search.who}
                involvementOptions={involvementOptions}
                onInvolvement={(who) => updateSearch({ who })}
                scopes={filterScopes}
                labels={search.label ?? []}
                onLabels={(label) => updateSearch({ label })}
                assignee={search.assignee}
                onAssignee={(assignee) => updateSearch({ assignee })}
                projects={filterProjects}
                hiddenProjects={hiddenProjects}
                onHiddenProjects={(hideProjects) => updateSearch({ hideProjects })}
              />
              <SavedViewsMenu
                kind={ISSUE_SAVED_VIEWS}
                preferences={search}
                onApply={(view) =>
                  // Explicit clears replace the old list scope; the selected issue stays open.
                  updateSearch({
                    who: view.who,
                    status: view.status,
                    hideProjects: view.hideProjects,
                    host: view.host,
                    q: view.q,
                    label: view.label,
                    assignee: view.assignee,
                    order: view.order,
                  })
                }
              />
              <PullRequestCompactFilterMenu
                label={hostLabel}
                outlined
                iconOnly={search.host !== undefined}
                triggerIcon={<Plug2Icon aria-hidden className="size-4" />}
                triggerLabel={gt("All", { $context: "all providers" })}
                value={search.host ?? ""}
                options={hostOptions}
                onChange={onHost}
              />
            </>
          }
          refreshing={list.isPending}
          onRefresh={list.refresh}
          searchValue={typedQuery}
          searchInput={searchInput}
          rightPanelControl={panelChrome.rightPanelControl}
          titlebarControls={panelChrome.titlebarControls}
          rightPanelOpen={rightPanelState.isOpen}
          maximizedAway={rightPanelMaximized}
          listBody={listBody}
          scrollRef={scrollRef}
        />

        {presence.present &&
        renderedSurface &&
        panelEnvironmentId !== null &&
        rightPanelRef !== null ? (
          <RightPanelTabs
            ref={rightPanelTabsRef}
            mode="inline"
            open={rightPanelState.isOpen}
            maximized={rightPanelMaximized}
            keybindings={keybindings}
            getShortcutContext={getListPageShortcutContext}
            widthStorageKey="t3code:issue-panel-width"
            defaultWidth={typeof window === "undefined" ? 640 : Math.floor(window.innerWidth / 2)}
            surfaces={presence.value?.surfaces ?? []}
            environmentId={panelEnvironmentId}
            activeSurfaceId={renderedSurface.id}
            pendingSurfaceIds={EMPTY_SET}
            previewSessions={EMPTY_RECORD}
            desktopByTabId={EMPTY_RECORD}
            terminalLabelsById={EMPTY_MAP}
            onActivate={(surface) => {
              useRightPanelStore.getState().activateSurface(rightPanelRef, surface.id);
              selectSurfaceInUrl(surface);
            }}
            onCloseSurface={(surface) => closeSurfaces([surface])}
            onCloseSelectedSurfaces={closeSurfaces}
            onCloseOtherSurfaces={(surface) => {
              useRightPanelStore.getState().closeOtherSurfaces(rightPanelRef, surface.id);
              selectSurfaceInUrl(surface);
            }}
            onCloseSurfacesToRight={(surface) => {
              useRightPanelStore.getState().closeSurfacesToRight(rightPanelRef, surface.id);
              selectSurfaceInUrl(
                selectActiveRightPanelSurface(
                  useRightPanelStore.getState().byThreadKey,
                  rightPanelRef,
                ),
              );
            }}
            onCloseAllSurfaces={() => {
              useRightPanelStore.getState().closeAllSurfaces(rightPanelRef);
              selectSurfaceInUrl(null);
            }}
            onMoveSurfaces={(surfaceIds, targetId) =>
              useRightPanelStore.getState().moveSurfaces(rightPanelRef, surfaceIds, targetId)
            }
            onCopyFilePath={() => undefined}
            onAddBrowser={() => undefined}
            onAddBrowserInProfile={() => undefined}
            onAddTerminal={() => undefined}
            onAddDiff={() => undefined}
            onAddFiles={() => undefined}
            onAddPullRequest={() => undefined}
            onAddPullRequests={() => undefined}
            onAddDevice={() => undefined}
            browserAvailable={false}
            terminalAvailable={false}
            diffAvailable={false}
            filesAvailable={false}
            pullRequestAvailable={false}
            pullRequestsAvailable={false}
            deviceAvailable={false}
          >
            <PullRequestMarkdownPanelContext value={rightPanelRef}>
              {renderedSurface.kind === "issue" ? (
                <IssueDetailPanel
                  key={`${panelEnvironmentId}:${renderedSurface.id}`}
                  environmentId={panelEnvironmentId}
                  listEntry={panelListEntry}
                  url={renderedSurface.url}
                  shortcutsEnabled={activeSurfaceId === renderedSurface.id}
                  getShortcutContext={getListPageShortcutContext}
                  reference={issueDetailReference(renderedSurface)}
                  onSelectPullRequest={openPullRequestBeside}
                  onSelectIssue={({ host, ...reference }) =>
                    selectEntry({
                      ...reference,
                      ...(host === undefined ? {} : { host }),
                      environmentId: panelEnvironmentId,
                    })
                  }
                />
              ) : (
                <PullRequestDetailPanel
                  key={renderedSurface.id}
                  getShortcutContext={getListPageShortcutContext}
                  shortcutsEnabled={activeSurfaceId === renderedSurface.id}
                  environmentId={panelEnvironmentId}
                  onSelectPullRequest={openPullRequestBeside}
                  reference={{
                    projectId: (renderedSurface as PullRequestSurface).projectId as ProjectId,
                    repository: (renderedSurface as PullRequestSurface).repository,
                    number: (renderedSurface as PullRequestSurface).number,
                    ...((renderedSurface as PullRequestSurface).host
                      ? { host: (renderedSurface as PullRequestSurface).host }
                      : {}),
                  }}
                />
              )}
            </PullRequestMarkdownPanelContext>
          </RightPanelTabs>
        ) : null}
      </div>
    </SidebarInset>
  );
}
