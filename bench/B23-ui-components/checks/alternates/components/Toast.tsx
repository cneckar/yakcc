// Alternate: toasts render in a portal on document.body; each toast is its own role="status".
import { createContext, useContext, useState, useCallback, type ReactNode } from "react";
import { createPortal } from "react-dom";

type Api = { show: (message: string, options?: { duration?: number }) => void };
const Ctx = createContext<Api>({ show: () => {} });
let seq = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ key: number; message: string }[]>([]);
  const remove = useCallback((key: number) => setItems((xs) => xs.filter((x) => x.key !== key)), []);
  const show = useCallback((message: string, options?: { duration?: number }) => {
    const key = ++seq;
    setItems((xs) => [...xs, { key, message }]);
    window.setTimeout(() => remove(key), options?.duration ?? 5000);
  }, [remove]);
  return (
    <Ctx.Provider value={{ show }}>
      {children}
      {createPortal(
        <div className="toasts">
          {items.map((t) => (
            <div key={t.key} role="status">
              <p>{t.message}</p>
              <button onClick={() => remove(t.key)}>Dismiss</button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);
