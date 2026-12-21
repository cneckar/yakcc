//# source: react-aria-components@1.23.0
//# result: 1/4 passed, 12 wrapper lines (run with run-wrapper.mjs, 12-21); failing: accepts dropped files that match accept, in order; passes only the first matching file when multiple is false, nothing when none match; opens the file picker with Enter and Space
import { Button, DropZone, FileTrigger, isFileDropItem } from "react-aria-components";
type Props = { label: string; accept?: string; multiple?: boolean; onFiles: (files: File[]) => void };
export function FileDropZone({ label, accept, multiple = false, onFiles }: Props) {
  const types = accept?.split(",").map((s) => s.trim());
  return (
    <DropZone aria-label={label} onDrop={async (e) => onFiles(await Promise.all(e.items.filter(isFileDropItem).map((i) => i.getFile())))}>
      <FileTrigger acceptedFileTypes={types} allowsMultiple={multiple} onSelect={(l) => l && onFiles(Array.from(l))}>
        <Button>{label}</Button>
      </FileTrigger>
    </DropZone>
  );
}
