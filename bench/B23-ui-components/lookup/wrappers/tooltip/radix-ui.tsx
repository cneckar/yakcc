//# source: radix-ui@1.9.1
//# result: 2/2 passed, 12 wrapper lines (run with run-wrapper.mjs, 12-21); failing: none
import type { ReactElement } from "react";
import { Tooltip as T } from "radix-ui";
export function Tooltip({ content, children }: { content: string; children: ReactElement }) {
  return (
    <T.Provider delayDuration={0} disableHoverableContent>
      <T.Root>
        <T.Trigger asChild>{children}</T.Trigger>
        <T.Portal><T.Content>{content}</T.Content></T.Portal>
      </T.Root>
    </T.Provider>
  );
}
