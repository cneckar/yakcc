//# source: radix-ui@1.9.1
//# result: 3/3 passed, 12 wrapper lines (run with run-wrapper.mjs, 12-21); failing: none
import type { ReactNode } from "react";
import { Accordion as A } from "radix-ui";
type Props = { items: { id: string; title: string; content: ReactNode }[]; allowMultiple?: boolean };
export function Accordion({ items, allowMultiple = false }: Props) {
  const body = items.map((i) => (
    <A.Item key={i.id} value={i.id}>
      <A.Header><A.Trigger>{i.title}</A.Trigger></A.Header>
      <A.Content>{i.content}</A.Content>
    </A.Item>
  ));
  return allowMultiple ? <A.Root type="multiple">{body}</A.Root> : <A.Root type="single" collapsible>{body}</A.Root>;
}
