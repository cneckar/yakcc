//# source: radix-ui@1.9.1
//# source: react-day-picker@10.0.3
//# source: lucide-react@0.474.0
//# source: cn@0.2.4
//# source: class-variance-authority@0.7.1
//# file: ../_shadcn-registry/popover.tsx => src/components/ui/popover.tsx
//# file: ../_shadcn-registry/button.tsx => src/components/ui/button.tsx
//# file: ../_shadcn-registry/calendar.local-import.tsx => src/components/ui/calendar.tsx
//# extra-lines: 1  (the calendar copy changes its "@/registry/new-york-v4/ui/button" import to "./button", as the template has no path alias)
//# result: 1/2 passed, 14 wrapper lines (run with run-wrapper.mjs, 12-21); failing: opens on the value's month with focus on the selected day, and selects with the keyboard
import { useState } from "react";
import { Calendar } from "./ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
type Props = { label: string; value: string | null; onChange: (date: string) => void; defaultMonth?: string };
const day = (s: string) => new Date(`${s}T00:00`);
export function DatePicker({ label, value, onChange, defaultMonth }: Props) {
  const [open, setOpen] = useState(false);
  return (<Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>{label}</PopoverTrigger>
      <PopoverContent><Calendar mode="single" autoFocus selected={value ? day(value) : undefined} defaultMonth={value ? day(value) : defaultMonth ? day(`${defaultMonth}-01`) : undefined}
        labels={{ labelPrevious: () => "Previous month", labelNext: () => "Next month" }} onSelect={(d) => { if (d) { onChange(d.toLocaleDateString("en-CA")); setOpen(false); } }} /></PopoverContent>
    </Popover>);
}
