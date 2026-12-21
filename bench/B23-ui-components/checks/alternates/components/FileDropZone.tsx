// Alternate: a native <button> that calls showPicker(); the drop handlers live on a wrapper div.
import { useRef } from "react";

export function FileDropZone({ label, accept, multiple = false, onFiles }: {
  label: string; accept?: string; multiple?: boolean; onFiles: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const rules = (accept ?? "").split(",").map((r) => r.trim()).filter(Boolean);
  const ok = (f: File) =>
    rules.length === 0 ||
    rules.some((r) => (r.startsWith(".") ? f.name.toLowerCase().endsWith(r.toLowerCase()) : r.endsWith("/*") ? f.type.startsWith(r.slice(0, -1)) : f.type === r));
  const take = (files: File[]) => {
    const good = files.filter(ok);
    if (good.length) onFiles(multiple ? good : [good[0]]);
  };
  return (
    <div onDragEnter={(e) => e.preventDefault()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); take(Array.from(e.dataTransfer.files)); }}>
      <button type="button" onClick={() => input.current?.showPicker()}>{label}</button>
      <input ref={input} type="file" style={{ display: "none" }} accept={accept} multiple={multiple} onChange={(e) => take(Array.from(e.currentTarget.files ?? []))} />
    </div>
  );
}
