//# source: radix-ui@1.9.1
//# result: 1/2 passed, 16 wrapper lines (run with run-wrapper.mjs, 12-21); failing: shows toasts in order, announced politely, dismissable
import { createContext, useContext, useState, type ReactNode } from "react";
import { Toast as T } from "radix-ui";
type Item = { id: number; message: string; duration?: number };
const Ctx = createContext({ show: (_m: string, _o?: { duration?: number }) => {} });
export const useToast = () => useContext(Ctx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Item[]>([]);
  const show = (message: string, o?: { duration?: number }) => setItems((l) => [...l, { id: Math.random(), message, duration: o?.duration }]);
  const drop = (id: number) => setItems((l) => l.filter((t) => t.id !== id));
  return (
    <T.Provider duration={5000}><Ctx.Provider value={{ show }}>{children}</Ctx.Provider>
      {items.map((t) => <T.Root key={t.id} duration={t.duration} onOpenChange={(o) => !o && drop(t.id)}><T.Description>{t.message}</T.Description><T.Close>Dismiss</T.Close></T.Root>)}
      <T.Viewport />
    </T.Provider>
  );
}
