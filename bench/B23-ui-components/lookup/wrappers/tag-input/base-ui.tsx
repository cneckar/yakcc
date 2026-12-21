//# source: @base-ui/react@1.10.0
//# Combobox in multiple mode with chips: selection only from given items, no free-text creation.
//# result: 0/3 passed, 13 wrapper lines (run with run-wrapper.mjs, 12-21); failing: lists the tags and adds a trimmed tag on Enter; ignores blank and duplicate tags; removes tags with Backspace and with remove buttons
import { Combobox as C } from "@base-ui/react/combobox";
type Props = { label: string; tags: string[]; onChange: (tags: string[]) => void };
export function TagInput({ label, tags, onChange }: Props) {
  return (
    <C.Root multiple items={tags} value={tags} onValueChange={(v) => onChange(v as string[])}>
      <label>{label}</label>
      <C.Chips>
        {tags.map((t) => <C.Chip key={t}>{t}<C.ChipRemove aria-label={`Remove ${t}`}>×</C.ChipRemove></C.Chip>)}
        <C.Input aria-label={label} />
      </C.Chips>
    </C.Root>
  );
}
