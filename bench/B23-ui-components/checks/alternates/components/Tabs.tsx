// Alternate: every panel stays mounted and inactive ones use the hidden attribute.
import { useState, type ReactNode, type KeyboardEvent } from "react";

export function Tabs({ label, tabs, defaultSelectedId, onChange }: { label: string; tabs: { id: string; label: string; content: ReactNode }[]; defaultSelectedId?: string; onChange?: (id: string) => void }) {
  const [sel, setSel] = useState(defaultSelectedId ?? tabs[0].id);
  const choose = (id: string) => { if (id !== sel) { setSel(id); onChange?.(id); } document.getElementById(`tab-${id}`)?.focus(); };
  const onKey = (e: KeyboardEvent, i: number) => {
    const n = tabs.length;
    let j: number | null = null;
    if (e.key === "ArrowRight") j = (i + 1) % n;
    if (e.key === "ArrowLeft") j = (i + n - 1) % n;
    if (e.key === "Home") j = 0;
    if (e.key === "End") j = n - 1;
    if (j !== null) { e.preventDefault(); choose(tabs[j].id); }
  };
  return (
    <>
      <div role="tablist" aria-label={label}>
        {tabs.map((t, i) => (
          <div key={t.id} id={`tab-${t.id}`} role="tab" tabIndex={t.id === sel ? 0 : -1} aria-selected={t.id === sel ? "true" : "false"} aria-controls={`panel-${t.id}`} onClick={() => choose(t.id)} onKeyDown={(e) => onKey(e, i)}>
            {t.label}
          </div>
        ))}
      </div>
      {tabs.map((t) => (
        <section key={t.id} id={`panel-${t.id}`} role="tabpanel" aria-labelledby={`tab-${t.id}`} hidden={t.id !== sel}>
          {t.content}
        </section>
      ))}
    </>
  );
}
