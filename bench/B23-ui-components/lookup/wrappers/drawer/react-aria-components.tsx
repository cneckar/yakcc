//# source: react-aria-components@1.23.0
//# result: 2/3 passed, 14 wrapper lines (run with run-wrapper.mjs, 12-21); failing: is a labelled dialog that focuses Close, traps focus and restores it
import type { ReactNode } from "react";
import { Button, Dialog, Heading, Modal } from "react-aria-components";
type Props = { open: boolean; title: string; side?: "left" | "right"; onClose: () => void; children: ReactNode };
export function Drawer({ open, title, side = "right", onClose, children }: Props) {
  return (
    <Modal isOpen={open} onOpenChange={(o) => !o && onClose()} isDismissable data-side={side}>
      <Dialog>
        <Heading slot="title">{title}</Heading>
        <Button slot="close" autoFocus>Close</Button>
        {children}
      </Dialog>
    </Modal>
  );
}
