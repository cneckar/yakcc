//# source: react-aria-components@1.23.0
//# NOTE: adding on submit (trim, de-duplicate) is the wrapper's own logic; Backspace-removes-last is not provided by the library and is not added.
//# result: 0/3 passed, 13 wrapper lines (run with run-wrapper.mjs, 12-21); failing: lists the tags and adds a trimmed tag on Enter; ignores blank and duplicate tags; removes tags with Backspace and with remove buttons
import { Button, Input, Label, SearchField, Tag, TagGroup, TagList } from "react-aria-components";
type Props = { label: string; tags: string[]; onChange: (tags: string[]) => void };
export function TagInput({ label, tags, onChange }: Props) {
  const add = (v: string) => v.trim() && !tags.includes(v.trim()) && onChange([...tags, v.trim()]);
  return (
    <>
      <TagGroup aria-label="Tags" onRemove={(keys) => onChange(tags.filter((t) => !keys.has(t)))}>
        <TagList>{tags.map((t) => <Tag key={t} id={t}>{t}<Button slot="remove" aria-label={`Remove ${t}`}>×</Button></Tag>)}</TagList>
      </TagGroup>
      <SearchField onSubmit={add}><Label>{label}</Label><Input /></SearchField>
    </>
  );
}
