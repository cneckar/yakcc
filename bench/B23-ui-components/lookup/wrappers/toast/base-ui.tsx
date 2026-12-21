//# source: @base-ui/react@1.10.0
//# result: 1/2 passed, 14 wrapper lines (run with run-wrapper.mjs, 12-21); failing: shows toasts in order, announced politely, dismissable
import type { ReactNode } from "react";
import { Toast } from "@base-ui/react/toast";
export function useToast() {
  const m = Toast.useToastManager();
  return { show: (message: string, o?: { duration?: number }) => void m.add({ description: message, timeout: o?.duration }) };
}
function List() {
  return Toast.useToastManager().toasts.map((t) => (
    <Toast.Root key={t.id} toast={t}><Toast.Description /><Toast.Close>Dismiss</Toast.Close></Toast.Root>
  ));
}
export function ToastProvider({ children }: { children: ReactNode }) {
  return <Toast.Provider>{children}<Toast.Portal><Toast.Viewport><List /></Toast.Viewport></Toast.Portal></Toast.Provider>;
}
