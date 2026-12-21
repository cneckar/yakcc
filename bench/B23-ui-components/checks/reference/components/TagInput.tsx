import { useId, useState } from "react";

export interface TagInputProps {
  label: string;
  tags: string[];
  onChange: (tags: string[]) => void;
}

export function TagInput({ label, tags, onChange }: TagInputProps) {
  const id = useId();
  const [text, setText] = useState("");
  return (
    <div>
      <ul>
        {tags.map((t) => (
          <li key={t}>
            {t}
            <button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(tags.filter((x) => x !== t))}>×</button>
          </li>
        ))}
      </ul>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            const v = text.trim();
            if (v && !tags.includes(v)) {
              onChange([...tags, v]);
              setText("");
            }
          } else if (e.key === "Backspace" && text === "" && tags.length > 0) {
            onChange(tags.slice(0, -1));
          }
        }}
      />
    </div>
  );
}
