//# source: lucide-react@0.474.0
//# source: next-themes@0.4.6
//# source: sonner@2.0.7
//# file: ../_shadcn-registry/sonner.tsx => src/components/ui/sonner.tsx
//# sonner and next-themes versions are the ones shadcn's pnpm-lock.yaml locks at the pinned commit (apps/v4).
//# result: 1/2 passed, 7 wrapper lines (run with run-wrapper.mjs, 12-21); failing: shows toasts in order, announced politely, dismissable
import type { ReactNode } from "react";
import { toast } from "sonner";
import { Toaster } from "./ui/sonner";
export const useToast = () => ({ show: (m: string, o?: { duration?: number }) => void toast(m, { duration: o?.duration ?? 5000 }) });
export function ToastProvider({ children }: { children: ReactNode }) {
  return <>{children}<Toaster closeButton toastOptions={{ closeButtonAriaLabel: "Dismiss" }} /></>;
}
