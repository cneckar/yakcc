//# source: @base-ui/react@1.10.0
//# result: 2/3 passed, 14 wrapper lines (run with run-wrapper.mjs, 12-21); failing: is a labelled dialog that focuses Close, traps focus and restores it
import type { ReactNode } from "react";
import { Drawer as D } from "@base-ui/react/drawer";
type Props = { open: boolean; title: string; side?: "left" | "right"; onClose: () => void; children: ReactNode };
export function Drawer({ open, title, side = "right", onClose, children }: Props) {
  return (
    <D.Root open={open} onOpenChange={(o) => !o && onClose()} swipeDirection={side}>
      <D.Portal><D.Viewport><D.Popup>
        <D.Title>{title}</D.Title>
        <D.Close>Close</D.Close>
        {children}
      </D.Popup></D.Viewport></D.Portal>
    </D.Root>
  );
}
