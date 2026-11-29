import type { PullRequestInvolvement, PullRequestListState } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { Plug2Icon } from "lucide-react";
import type { ReactNode, RefObject } from "react";

import { WorkspaceListColumn } from "../WorkspaceListColumn";
import { PullRequestCompactFilterMenu } from "./PullRequestCompactFilterMenu";
import type { PullRequestFilterOption } from "./PullRequestListFilters";
import { INVOLVEMENT_TABS, resolveFilterOptions, STATE_TABS } from "./pullRequestListOptions";

export function PullRequestsColumn({
  refreshing,
  onRefresh,
  searchValue,
  involvement,
  state,
  host,
  hostMenuOptions,
  onInvolvement,
  onState,
  onHost,
  searchInput,
  sortMenu,
  filtersMenu,
  savedViewsMenu,
  rightPanelControl,
  titlebarControls,
  rightPanelOpen,
  maximizedAway,
  listBody,
  scrollRef,
}: {
  refreshing: boolean;
  onRefresh: () => void;
  searchValue: string;
  involvement: PullRequestInvolvement;
  state: PullRequestListState;
  host: string | undefined;
  hostMenuOptions: ReadonlyArray<PullRequestFilterOption<string>>;
  onInvolvement: (involvement: PullRequestInvolvement) => void;
  onState: (state: PullRequestListState) => void;
  onHost: (host: string | undefined) => void;
  searchInput: ReactNode;
  sortMenu: ReactNode;
  filtersMenu: ReactNode;
  savedViewsMenu: ReactNode;
  rightPanelControl: ReactNode;
  titlebarControls: ReactNode;
  rightPanelOpen: boolean;
  maximizedAway: boolean;
  listBody: ReactNode;
  scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const gt = useGT();
  const resolve = useMessages();
  return (
    <WorkspaceListColumn
      area="pull-requests"
      areaLabel={gt("Pull requests")}
      title={<T>Pull requests</T>}
      breadcrumbLabel={gt("Pull requests breadcrumb")}
      condensedBreadcrumbLabel={gt("Pull request scope")}
      searchLabel={gt("Search pull requests")}
      refreshLabel={gt("Refresh pull requests")}
      condensedFilters={
        <>
          <PullRequestCompactFilterMenu
            label={gt("Filter by state")}
            value={state}
            options={resolveFilterOptions(STATE_TABS, resolve)}
            onChange={onState}
            className="shrink-0"
          />
          <PullRequestCompactFilterMenu
            label={gt("Filter by involvement")}
            value={involvement}
            options={resolveFilterOptions(INVOLVEMENT_TABS, resolve)}
            onChange={onInvolvement}
          />
          {hostMenuOptions.length > 2 ? (
            <PullRequestCompactFilterMenu
              label={gt("Filter by host")}
              value={host ?? ""}
              options={hostMenuOptions}
              onChange={(next) => onHost(next === "" ? undefined : next)}
            />
          ) : null}
        </>
      }
      toolbar={
        <>
          {sortMenu}
          {filtersMenu}
          {savedViewsMenu}
          <PullRequestCompactFilterMenu
            label={gt("Filter by provider")}
            outlined
            iconOnly={host !== undefined}
            triggerIcon={<Plug2Icon aria-hidden className="size-4" />}
            triggerLabel={gt("All", { $context: "all providers" })}
            value={host ?? ""}
            options={hostMenuOptions}
            onChange={(next) => onHost(next === "" ? undefined : next)}
          />
        </>
      }
      refreshing={refreshing}
      onRefresh={onRefresh}
      searchValue={searchValue}
      searchInput={searchInput}
      rightPanelControl={rightPanelControl}
      titlebarControls={titlebarControls}
      rightPanelOpen={rightPanelOpen}
      maximizedAway={maximizedAway}
      listBody={listBody}
      scrollRef={scrollRef}
    />
  );
}
