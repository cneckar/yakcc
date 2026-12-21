import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

type ToastItem = { id: number; message: string; duration: number };
type ToastApi = { show: (message: string, options?: { duration?: number }) => void };
const ToastContext = createContext<ToastApi | null>(null);

function ToastView({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  useEffect(() => {
    const t = setTimeout(() => onDismiss(item.id), item.duration);
    return () => clearTimeout(t);
  }, [item.id, item.duration, onDismiss]);
  return (
    <li>
      <span>{item.message}</span>
      <button type="button" aria-label="Dismiss" onClick={() => onDismiss(item.id)}>×</button>
    </li>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const next = useRef(0);
  const dismiss = useCallback((id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)), []);
  const show = useCallback((message: string, options?: { duration?: number }) => {
    const id = next.current++;
    setToasts((ts) => [...ts, { id, message, duration: options?.duration ?? 5000 }]);
  }, []);
  return (
    <ToastContext.Provider value={{ show }}>
      {children}
      <ol role="status" aria-live="polite">
        {toasts.map((t) => (
          <ToastView key={t.id} item={t} onDismiss={dismiss} />
        ))}
      </ol>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside ToastProvider");
  return ctx;
}
