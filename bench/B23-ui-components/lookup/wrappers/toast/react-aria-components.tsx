//# source: react-aria-components@1.23.0
//# result: 1/2 passed, 12 wrapper lines (run with run-wrapper.mjs, 12-21); failing: shows toasts in order, announced politely, dismissable
import { createContext, useContext, useState, type ReactNode } from "react";
import { Button, UNSTABLE_Toast as Toast, UNSTABLE_ToastContent as ToastContent, UNSTABLE_ToastQueue as ToastQueue, UNSTABLE_ToastRegion as ToastRegion, Text } from "react-aria-components";
const Ctx = createContext<ToastQueue<string> | null>(null);
export const useToast = () => { const q = useContext(Ctx)!; return { show: (m: string, o?: { duration?: number }) => void q.add(m, { timeout: o?.duration ?? 5000 }) }; };
export function ToastProvider({ children }: { children: ReactNode }) {
  const [queue] = useState(() => new ToastQueue<string>());
  return (
    <Ctx.Provider value={queue}>{children}
      <ToastRegion queue={queue}>{({ toast }) => <Toast toast={toast}><ToastContent><Text slot="title">{toast.content}</Text></ToastContent><Button slot="close">Dismiss</Button></Toast>}</ToastRegion>
    </Ctx.Provider>
  );
}
