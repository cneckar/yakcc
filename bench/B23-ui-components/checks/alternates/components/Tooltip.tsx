// Alternate: a wrapper span listens for hover and (bubbling) focus; the tooltip shows after 200 ms.
import { cloneElement, useEffect, useId, useRef, useState, type ReactElement } from "react";

export function Tooltip({ content, children }: { content: string; children: ReactElement<{ "aria-describedby"?: string }> }) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const show = () => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setShown(true), 200); };
  const hide = () => { window.clearTimeout(timer.current); setShown(false); };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <span onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide} onKeyDown={(e) => { if (e.key === "Escape") hide(); }}>
      {cloneElement(children, { "aria-describedby": shown ? id : undefined })}
      {shown && <span role="tooltip" id={id}>{content}</span>}
    </span>
  );
}
