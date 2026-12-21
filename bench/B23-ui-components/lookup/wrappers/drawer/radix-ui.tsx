//# source: radix-ui@1.9.1
//# result: 2/3 passed, 15 wrapper lines (run with run-wrapper.mjs, 12-21); failing: is a labelled dialog that focuses Close, traps focus and restores it
import type { ReactNode } from "react";
import { Dialog as D } from "radix-ui";
type Props = { open: boolean; title: string; side?: "left" | "right"; onClose: () => void; children: ReactNode };
export function Drawer({ open, title, side = "right", onClose, children }: Props) {
  return (
    <D.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <D.Portal>
        <D.Content aria-describedby={undefined} data-side={side}>
          <D.Title>{title}</D.Title><D.Close>Close</D.Close>
          {children}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
