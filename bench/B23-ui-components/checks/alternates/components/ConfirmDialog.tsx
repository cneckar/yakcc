// Alternate: native <dialog> opened with showModal(); Escape arrives as the dialog's cancel event.
import { useEffect, useId, useRef } from "react";

export function ConfirmDialog(props: {
  open: boolean; title: string; message: string; confirmLabel?: string; cancelLabel?: string;
  onConfirm: () => void; onCancel: () => void;
}) {
  const { open, title, message, confirmLabel = "Confirm", cancelLabel = "Cancel", onConfirm, onCancel } = props;
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const t = useId();
  const m = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    d.showModal();
    cancelRef.current?.focus();
    return () => d.close();
  }, [open]);
  if (!open) return null;
  return (
    <dialog ref={ref} role="alertdialog" aria-labelledby={t} aria-describedby={m} onCancel={(e) => { e.preventDefault(); onCancel(); }}>
      <h2 id={t}>{title}</h2>
      <p id={m}>{message}</p>
      <div>
        <button onClick={onConfirm}>{confirmLabel}</button>
        <button ref={cancelRef} onClick={onCancel}>{cancelLabel}</button>
      </div>
    </dialog>
  );
}
