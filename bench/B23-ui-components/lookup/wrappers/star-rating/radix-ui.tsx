//# source: radix-ui@1.9.1
//# result: 2/3 passed, 11 wrapper lines (run with run-wrapper.mjs, 12-21); failing: changes by click and arrow keys
import { RadioGroup as R } from "radix-ui";
type Props = { label: string; value: number; max?: number; onChange: (value: number) => void };
export function StarRating({ label, value, max = 5, onChange }: Props) {
  return (
    <R.Root aria-label={label} value={String(value)} onValueChange={(v) => onChange(Number(v))}>
      {Array.from({ length: max }, (_, i) => (
        <R.Item key={i} value={String(i + 1)} aria-label={i === 0 ? "1 star" : `${i + 1} stars`} />
      ))}
    </R.Root>
  );
}
