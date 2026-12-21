//# source: radix-ui@1.9.1
//# result: 1/2 passed, 14 wrapper lines (run with run-wrapper.mjs, 12-21); failing: opens with a click, focuses the first item, and selects by click
import { DropdownMenu as M } from "radix-ui";
type Props = { label: string; items: { id: string; label: string }[]; onSelect: (id: string) => void };
export function MenuButton({ label, items, onSelect }: Props) {
  return (
    <M.Root>
      <M.Trigger>{label}</M.Trigger>
      <M.Portal>
        <M.Content loop>
          {items.map((i) => <M.Item key={i.id} onSelect={() => onSelect(i.id)}>{i.label}</M.Item>)}
        </M.Content>
      </M.Portal>
    </M.Root>
  );
}
