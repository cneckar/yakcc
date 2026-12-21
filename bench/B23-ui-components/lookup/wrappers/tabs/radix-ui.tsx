//# source: radix-ui@1.9.1
//# result: 2/2 passed, 13 wrapper lines (run with run-wrapper.mjs, 12-21); failing: none
import type { ReactNode } from "react";
import { Tabs as T } from "radix-ui";
type Props = { label: string; tabs: { id: string; label: string; content: ReactNode }[]; defaultSelectedId?: string; onChange?: (id: string) => void };
export function Tabs({ label, tabs, defaultSelectedId, onChange }: Props) {
  return (
    <T.Root defaultValue={defaultSelectedId ?? tabs[0]?.id} onValueChange={onChange}>
      <T.List aria-label={label}>
        {tabs.map((t) => <T.Trigger key={t.id} value={t.id}>{t.label}</T.Trigger>)}
      </T.List>
      {tabs.map((t) => <T.Content key={t.id} value={t.id}>{t.content}</T.Content>)}
    </T.Root>
  );
}
