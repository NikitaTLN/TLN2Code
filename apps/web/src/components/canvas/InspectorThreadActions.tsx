import type { ContextMenuItem, ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";

import type { ThreadActionMenuId } from "../threadActionMenu.logic";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";

const INSPECTOR_ACTIONS = new Set<ThreadActionMenuId>([
  "pin",
  "unpin",
  "settle",
  "unsettle",
  "snooze",
  "unsnooze",
  "auto-settle",
  "regenerate-title",
  "mark-unread",
  "archive",
  "delete",
]);

function InspectorActionItem({
  item,
  run,
}: {
  readonly item: ContextMenuItem<ThreadActionMenuId>;
  readonly run: (action: ThreadActionMenuId) => Promise<void>;
}) {
  const invoke = () => void run(item.id);
  return (
    <>
      {item.separatorBefore ? <MenuSeparator /> : null}
      {item.children ? (
        <MenuSub>
          <MenuSubTrigger disabled={item.disabled}>{item.label}</MenuSubTrigger>
          <MenuSubPopup>
            {item.children.map((child) => (
              <InspectorActionItem key={child.id} item={child} run={run} />
            ))}
          </MenuSubPopup>
        </MenuSub>
      ) : item.checked !== undefined ? (
        <MenuCheckboxItem checked={item.checked} disabled={item.disabled} onClick={invoke}>
          {item.label}
        </MenuCheckboxItem>
      ) : (
        <MenuItem
          disabled={item.disabled}
          variant={item.destructive ? "destructive" : "default"}
          onClick={invoke}
        >
          {item.label}
          {item.detail ? <MenuItemDetail>{item.detail}</MenuItemDetail> : null}
        </MenuItem>
      )}
    </>
  );
}

export function InspectorThreadActions({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { readMenu } = useThreadActionMenu({
    threadRef,
    projectCwd: null,
    canShareWithGuest: false,
  });
  const menu = open ? readMenu() : null;

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger render={<Button size="sm" variant="outline" />}>
        <T>Thread actions</T>
        <ChevronDownIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="start" width="content">
        {menu ? (
          menu.items
            .filter((item) => INSPECTOR_ACTIONS.has(item.id))
            .map((item) => <InspectorActionItem key={item.id} item={item} run={menu.run} />)
        ) : (
          <MenuItem disabled>{gt("This thread has not loaded yet.")}</MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
}
