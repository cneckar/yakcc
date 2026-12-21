// Alternate: a form whose submit adds the tag; tags rendered as <ul> of chips.
import { useState } from "react";

export function TagInput({ label, tags, onChange }: { label: string; tags: string[]; onChange: (t: string[]) => void }) {
  const [draft, setDraft] = useState("");
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      const t = draft.trim();
      if (!t || tags.includes(t)) return;
      onChange(tags.concat(t));
      setDraft("");
    }}>
      <ul aria-label="Tags">
        {tags.map((t, i) => (
          <li key={t}>{t} <button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(tags.filter((_, j) => j !== i))}>x</button></li>
        ))}
      </ul>
      <label>{label}<input value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Backspace" && draft === "" && tags.length) onChange(tags.slice(0, -1)); }} /></label>
    </form>
  );
}
