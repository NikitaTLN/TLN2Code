import type { ScopedThreadRef } from "@t3tools/contracts";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, ExternalLinkIcon } from "lucide-react";
import type { ReactNode, MouseEvent as ReactMouseEvent } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { showPullRequestLinkContextMenu } from "./pullRequestLinkContextMenu";

import { changeRequestTermKind } from "./changeRequestTerm";

/** What the crumb row shows of a pull request or an issue. */
export interface DetailCrumbsItem {
  readonly url: string;
  /** `#12` for a change request, the tracker's own key for an issue. */
  readonly displayKey: string;
  readonly scope: string;
  readonly title: string;
}

interface DetailCrumbsBack {
  readonly onBack: () => void;
  readonly label: string;
  readonly tooltip: ReactNode;
}

const openKeyContextMenu = (event: ReactMouseEvent, url: string, openLabel: string): void => {
  event.preventDefault();
  event.stopPropagation();
  void showPullRequestLinkContextMenu({
    url,
    openLabel,
    position: { x: event.clientX, y: event.clientY },
    source: contextMenuSourceOf(event),
  });
};

const ROW_CLASS_NAME =
  "col-start-1 row-start-1 flex min-w-0 items-center gap-1 text-sm text-muted-foreground transition-[opacity,transform] ease-out motion-reduce:transform-none motion-reduce:transition-none sm:text-xs";

function BackButton({ back, focusable }: { back: DetailCrumbsBack; focusable: boolean }) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-micro"
          variant="ghost-muted"
          {...(focusable ? {} : { tabIndex: -1 })}
          onClick={back.onBack}
          className="-ml-1.5"
          aria-label={back.label}
        >
          <ArrowLeftIcon aria-hidden className="size-3.5" />
        </Button>
      }
      label={back.tooltip}
    />
  );
}

function KeyLink({
  item,
  threadRef,
  toneClassName,
  keyLabel,
  openOnHostText,
  focusable,
}: {
  item: DetailCrumbsItem;
  threadRef: ScopedThreadRef | null;
  toneClassName: string;
  keyLabel: string;
  openOnHostText: string;
  focusable: boolean;
}) {
  const openLink = useOpenLink(threadRef);
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          {...(focusable ? {} : { tabIndex: -1 })}
          onClick={(event) => void openLink(item.url, { event }).catch(console.error)}
          onAuxClick={(event) => {
            if (event.button === 1) void openLink(item.url, { event }).catch(console.error);
          }}
          onContextMenu={(event) => openKeyContextMenu(event, item.url, openOnHostText)}
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center gap-0.5 font-medium underline-offset-2 hover:underline",
            toneClassName,
          )}
          aria-label={keyLabel}
        >
          {item.displayKey}
          <ExternalLinkIcon aria-hidden className="size-2.5" />
        </button>
      }
      label={openOnHostText}
    />
  );
}

/**
 * The scope and key above the title, swapped for the key and title once the reader has scrolled
 * the title away. Pull requests and issues share it.
 */
export function DetailCrumbs({
  item,
  threadRef,
  toneClassName,
  condensed,
  scopeLink,
  keyLabel,
  openOnHostText,
  back,
}: {
  item: DetailCrumbsItem | null;
  threadRef: ScopedThreadRef | null;
  toneClassName: string | null;
  condensed: boolean;
  /** Where the scope opens, with its tooltip; null leaves the scope as text. */
  scopeLink: { readonly url: string; readonly label: string } | null;
  /** The key link's accessible name. */
  keyLabel: string;
  openOnHostText: string;
  back: DetailCrumbsBack | undefined;
}) {
  const openLink = useOpenLink(threadRef);
  const ready = item !== null && toneClassName !== null;
  return (
    <div className="pl-4 grid h-7 min-w-0 items-center overflow-hidden">
      <div
        aria-hidden={condensed}
        inert={condensed}
        data-workspace-scroll-swap
        className={cn(
          ROW_CLASS_NAME,
          condensed
            ? "pointer-events-none -translate-y-1 opacity-0 duration-100"
            : "translate-y-0 opacity-100 delay-50 duration-150",
        )}
      >
        {ready ? (
          <>
            {back ? <BackButton back={back} focusable /> : null}
            <SharedTooltipTrigger
              render={
                scopeLink ? (
                  <button
                    type="button"
                    onClick={(event) =>
                      void openLink(scopeLink.url, { event }).catch(console.error)
                    }
                    onAuxClick={(event) => {
                      if (event.button === 1)
                        void openLink(scopeLink.url, { event }).catch(console.error);
                    }}
                    className="min-w-0 cursor-pointer truncate text-left font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  >
                    {item.scope}
                  </button>
                ) : (
                  <span className="min-w-0 truncate font-medium text-muted-foreground">
                    {item.scope}
                  </span>
                )
              }
              label={scopeLink ? scopeLink.label : item.scope}
            />
            <KeyLink
              item={item}
              threadRef={threadRef}
              toneClassName={toneClassName}
              keyLabel={keyLabel}
              openOnHostText={openOnHostText}
              focusable
            />
          </>
        ) : null}
      </div>
      <div
        aria-hidden={!condensed}
        inert={!condensed}
        data-workspace-scroll-swap
        className={cn(
          ROW_CLASS_NAME,
          condensed
            ? "translate-y-0 opacity-100 delay-50 duration-150"
            : "pointer-events-none translate-y-1 opacity-0 duration-100",
        )}
      >
        {ready ? (
          <>
            {back ? <BackButton back={back} focusable={condensed} /> : null}
            <KeyLink
              item={item}
              threadRef={threadRef}
              toneClassName={toneClassName}
              keyLabel={keyLabel}
              openOnHostText={openOnHostText}
              focusable={condensed}
            />
            <SharedTooltipTrigger
              render={
                <span className="min-w-0 truncate font-medium text-foreground">{item.title}</span>
              }
              label={item.title}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}

interface CrumbsPullRequest {
  readonly url: string;
  readonly provider: string;
  readonly number: number;
  readonly repository: string;
  readonly title: string;
}

export function PullRequestDetailCrumbs({
  detail,
  threadRef,
  toneClassName,
  condensed,
  repositoryUrl,
  openOnHostText,
  onBack,
}: {
  detail: CrumbsPullRequest | null;
  threadRef: ScopedThreadRef | null;
  toneClassName: string | null;
  condensed: boolean;
  repositoryUrl: string | null;
  openOnHostText: string;
  onBack: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <DetailCrumbs
      item={
        detail && {
          url: detail.url,
          displayKey: `#${detail.number}`,
          scope: detail.repository,
          title: detail.title,
        }
      }
      threadRef={threadRef}
      toneClassName={toneClassName}
      condensed={condensed}
      scopeLink={
        detail && repositoryUrl
          ? {
              url: repositoryUrl,
              label: gt("Open {repository} repository", { repository: detail.repository }),
            }
          : null
      }
      keyLabel={
        detail
          ? gt(
              "Open {term, select, mr {merge request} cr {change request} other {pull request}} #{number} on host",
              {
                term: changeRequestTermKind(
                  sourceControlClients.get(detail.provider).changeRequest,
                ),
                number: detail.number,
              },
            )
          : ""
      }
      openOnHostText={openOnHostText}
      back={
        onBack
          ? {
              onBack,
              label: gt("Back to this thread's pull requests"),
              tooltip: (
                <>
                  <T>Back to pull requests</T>
                </>
              ),
            }
          : undefined
      }
    />
  );
}
