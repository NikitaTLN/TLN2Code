import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { msg } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { isElectron } from "~/env";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { m } from "~/i18n/messages";
import { resolveShortcutCommand, shortcutLabelForCommand } from "~/keybindings";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { cn } from "~/lib/utils";
import { usePanelAnimationSettings } from "~/panelAnimations";
import { PanelLayoutControls, RightPanelMaximizeControl } from "./chat/PanelLayoutControls";
import { changeRequestTermKind } from "./pullRequest/changeRequestTerm";
import { useMobileSidebarSheetMounted } from "./ui/sidebar";
import { toastManager } from "./ui/toast";

export function getListPageShortcutContext() {
  return {
    terminalFocus: isTerminalFocused(),
    terminalOpen: false,
    previewFocus: false,
    previewOpen: false,
    modelPickerOpen: false,
    isWeb: !isElectron,
    isDesktop: isElectron,
  };
}

/**
 * The right panel's window controls on a list page. While the panel is closed they sit in the
 * list header; once it shows they float in the page's top-right corner, outside the list column,
 * which turns inert while the panel is maximized.
 */
export function useListPagePanelChrome({
  supported,
  present,
  open,
  available,
  maximized,
  unavailableLabel,
  keybindings,
  onToggle,
  onToggleMaximized,
}: {
  /** False while no server can serve the page, which shows no panel controls at all. */
  supported: boolean;
  present: boolean;
  open: boolean;
  available: boolean;
  maximized: boolean;
  unavailableLabel: string;
  keybindings: ResolvedKeybindingsConfig;
  onToggle: () => void;
  onToggleMaximized: () => void;
}) {
  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  const { active: animationsActive, durationMs } = usePanelAnimationSettings();
  const controls = (
    <div
      className={cn(
        "absolute top-[var(--workspace-controls-top)] right-[var(--workspace-controls-right)] z-50 mr-px flex h-[var(--workspace-topbar-height)] items-center gap-1 [-webkit-app-region:no-drag]",
        mobileSidebarSheetMounted && "hidden",
      )}
      data-workspace-titlebar-controls
    >
      {open ? (
        <RightPanelMaximizeControl
          maximized={maximized}
          onToggle={onToggleMaximized}
          shortcutLabel={shortcutLabelForCommand(keybindings, "rightPanel.toggleMaximized")}
        />
      ) : null}
      <PanelLayoutControls
        showTerminalControl={false}
        showThreadPanelControl={false}
        terminalAvailable={false}
        terminalOpen={false}
        terminalShortcutLabel={null}
        threadPanelOpen={false}
        threadPanelPresentation="inline"
        threadPanelShortcutLabel={null}
        onToggleThreadPanel={() => undefined}
        rightPanelAvailable={available}
        rightPanelOpen={open}
        rightPanelShortcutLabel={shortcutLabelForCommand(keybindings, "rightPanel.toggle")}
        rightPanelUnavailableLabel={unavailableLabel}
        onToggleTerminal={() => undefined}
        onToggleRightPanel={onToggle}
      />
    </div>
  );
  return {
    overlay: supported && present ? controls : null,
    titlebarControls:
      // While the panel is closed the strip lives inside the header: a no-drag
      // descendant beats the header's desktop drag-region, where a floating
      // sibling loses (app-region hit-testing ignores z-index).
      supported ? (
        present ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-full w-7 [-webkit-app-region:no-drag]"
          />
        ) : (
          controls
        )
      ) : null,
    rightPanelControl: !supported ? null : (
      <span
        aria-hidden
        className={cn(
          "shrink-0",
          open ? "-ml-3 w-0" : "w-7 sm:w-5",
          animationsActive && "transition-[width,margin] ease-out",
        )}
        style={animationsActive ? { transitionDuration: `${durationMs}ms` } : undefined}
      />
    ),
  };
}

type ListPageShortcut = Extract<
  KeybindingCommand,
  | "rightPanel.close"
  | "rightPanel.toggle"
  | "rightPanel.toggleMaximized"
  | "thread.copyReference"
  | "pullRequest.copyNumber"
>;

/**
 * The list page's document shortcuts. A command whose action is null is left to other scopes;
 * one with an action is consumed, and a held key runs it once.
 */
export function useListPageShortcuts(
  keybindings: ResolvedKeybindingsConfig,
  actions: Partial<Record<ListPageShortcut, (() => void) | null>>,
) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isCommandPaletteOpen()) return;
    const command = resolveShortcutCommand(event, keybindings, {
      context: getListPageShortcutContext(),
    });
    const action = command === null ? undefined : actions[command as ListPageShortcut];
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) action();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- document keydown listener for the list page's panel and copy shortcuts
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);
}

export function copyChangeRequestLink(url: string) {
  const terminology = (
    sourceControlClients.findByChangeRequestUrl(url) ?? sourceControlClients.get(undefined)
  ).changeRequest;
  void writeTextToClipboard(url, {
    target: `${terminology.singular} link`,
    unavailableMessage: msg(
      "Clipboard API is unavailable while copying {term, select, mr {merge request} cr {change request} other {pull request}} link.",
      { term: changeRequestTermKind(terminology) },
    ),
    failureMessage: msg(
      "Failed to copy {term, select, mr {merge request} cr {change request} other {pull request}} link to the clipboard.",
      { term: changeRequestTermKind(terminology) },
    ),
  }).then(undefined, (error) => {
    toastManager.add({
      type: "error",
      title: m(
        msg("Failed to copy {term, select, mr {MR} cr {change request} other {PR}} link", {
          term: changeRequestTermKind(terminology),
        }),
      ),
      description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
    });
  });
}
