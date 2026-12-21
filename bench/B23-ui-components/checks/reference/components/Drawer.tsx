import { useEffect, useId, useRef, type ReactNode } from "react";
import { trapTab } from "./focusTrap";

export interface DrawerProps {
  open: boolean;
  title: string;
  side?: "left" | "right";
  onClose: () => void;
  children: ReactNode;
}

export function Drawer({ open, title, side = "right", onClose, children }: DrawerProps) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const restore = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    restore.current = document.activeElement as HTMLElement | null;
    closeBtn.current?.focus();
    return () => {
      restore.current?.focus();
    };
  }, [open]);

  if (!open) return null;
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={{ position: "fixed", top: 0, bottom: 0, [side]: 0 }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); onClose(); }
          trapTab(e, panel.current);
        }}
      >
        <h2 id={titleId}>{title}</h2>
        <button ref={closeBtn} type="button" onClick={onClose}>Close</button>
        <div>{children}</div>
      </div>
    </div>
  );
}
