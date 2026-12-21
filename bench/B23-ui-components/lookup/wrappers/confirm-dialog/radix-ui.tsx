//# source: radix-ui@1.9.1
//# result: 7/7 passed, 15 wrapper lines (run with run-wrapper.mjs, 12-21); failing: none
import { AlertDialog as A } from "radix-ui";
type Props = { open: boolean; title: string; message: string; confirmLabel?: string; cancelLabel?: string; onConfirm: () => void; onCancel: () => void };
export function ConfirmDialog({ open, title, message, confirmLabel = "Confirm", cancelLabel = "Cancel", onConfirm, onCancel }: Props) {
  return (
    <A.Root open={open}>
      <A.Portal>
        <A.Content onEscapeKeyDown={onCancel}>
          <A.Title>{title}</A.Title><A.Description>{message}</A.Description>
          <A.Cancel onClick={onCancel}>{cancelLabel}</A.Cancel>
          <A.Action onClick={onConfirm}>{confirmLabel}</A.Action>
        </A.Content>
      </A.Portal>
    </A.Root>
  );
}
