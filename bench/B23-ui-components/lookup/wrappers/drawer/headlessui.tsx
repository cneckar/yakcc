//# source: @headlessui/react@2.2.10
//# result: 2/3 passed, 14 wrapper lines (run with run-wrapper.mjs, 12-21); failing: is a labelled dialog that focuses Close, traps focus and restores it
import type { ReactNode } from "react";
import { Dialog, DialogPanel, DialogTitle } from "@headlessui/react";
type Props = { open: boolean; title: string; side?: "left" | "right"; onClose: () => void; children: ReactNode };
export function Drawer({ open, title, side = "right", onClose, children }: Props) {
  return (
    <Dialog open={open} onClose={onClose}>
      <DialogPanel data-side={side}>
        <DialogTitle>{title}</DialogTitle>
        <button onClick={onClose}>Close</button>
        {children}
      </DialogPanel>
    </Dialog>
  );
}
