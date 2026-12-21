// Alternate: native modal <dialog>; restores focus itself when it closes.
import { useLayoutEffect, useRef, type ReactNode } from "react";

export function Drawer({ open, title, side = "right", onClose, children }: {
  open: boolean; title: string; side?: "left" | "right"; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const previous = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    previous.current = document.activeElement;
    ref.current?.showModal();
    closeRef.current?.focus();
    return () => {
      ref.current?.close();
      (previous.current as HTMLElement | null)?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  return (
    <dialog ref={ref} aria-label={title} data-side={side} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <header>
        <h2>{title}</h2>
        <button ref={closeRef} onClick={onClose}>Close</button>
      </header>
      {children}
    </dialog>
  );
}
