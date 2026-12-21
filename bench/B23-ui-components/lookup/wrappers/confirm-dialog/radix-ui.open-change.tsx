//# source: radix-ui@1.9.1
//# Variant with no key-event prop: every close request (Cancel, Escape) arrives as onOpenChange(false) -> onCancel; confirm is a plain button.
//# result: 7/7 passed, 15 wrapper lines (run with run-wrapper.mjs, 12-21); failing: none
import { AlertDialog as A } from "radix-ui";
type Props = { open: boolean; title: string; message: string; confirmLabel?: string; cancelLabel?: string; onConfirm: () => void; onCancel: () => void };
export function ConfirmDialog({ open, title, message, confirmLabel = "Confirm", cancelLabel = "Cancel", onConfirm, onCancel }: Props) {
  return (
    <A.Root open={open} onOpenChange={(o) => !o && onCancel()}>
      <A.Portal>
        <A.Content>
          <A.Title>{title}</A.Title><A.Description>{message}</A.Description>
          <A.Cancel>{cancelLabel}</A.Cancel>
          <button onClick={onConfirm}>{confirmLabel}</button>
        </A.Content>
      </A.Portal>
    </A.Root>
  );
}
