import { cloneElement, useId, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactElement } from "react";

type TriggerProps = {
  onMouseEnter?: (e: MouseEvent) => void;
  onMouseLeave?: (e: MouseEvent) => void;
  onFocus?: (e: FocusEvent) => void;
  onBlur?: (e: FocusEvent) => void;
  onKeyDown?: (e: KeyboardEvent) => void;
  "aria-describedby"?: string;
};

export interface TooltipProps {
  content: string;
  children: ReactElement<TriggerProps>;
}

export function Tooltip({ content, children }: TooltipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const p = children.props;
  const trigger = cloneElement(children, {
    "aria-describedby": open ? [p["aria-describedby"], id].filter(Boolean).join(" ") : p["aria-describedby"],
    onMouseEnter: (e: MouseEvent) => { p.onMouseEnter?.(e); setOpen(true); },
    onMouseLeave: (e: MouseEvent) => { p.onMouseLeave?.(e); setOpen(false); },
    onFocus: (e: FocusEvent) => { p.onFocus?.(e); setOpen(true); },
    onBlur: (e: FocusEvent) => { p.onBlur?.(e); setOpen(false); },
    onKeyDown: (e: KeyboardEvent) => { p.onKeyDown?.(e); if (e.key === "Escape") setOpen(false); },
  });
  return (
    <span style={{ position: "relative", display: "inline-block" }}>
      {trigger}
      {open && (
        <span role="tooltip" id={id} style={{ position: "absolute", top: "100%", left: 0 }}>
          {content}
        </span>
      )}
    </span>
  );
}
