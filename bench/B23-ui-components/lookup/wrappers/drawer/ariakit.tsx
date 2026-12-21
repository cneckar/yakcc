//# source: @ariakit/react@0.4.44
//# result: 2/3 passed, 12 wrapper lines (run with run-wrapper.mjs, 12-21); failing: is a labelled dialog that focuses Close, traps focus and restores it
import type { ReactNode } from "react";
import { Dialog, DialogDismiss, DialogHeading } from "@ariakit/react";
type Props = { open: boolean; title: string; side?: "left" | "right"; onClose: () => void; children: ReactNode };
export function Drawer({ open, title, side = "right", onClose, children }: Props) {
  return (
    <Dialog open={open} onClose={onClose} data-side={side}>
      <DialogHeading>{title}</DialogHeading>
      <DialogDismiss>Close</DialogDismiss>
      {children}
    </Dialog>
  );
}
