//# source: radix-ui@1.9.1
//# DIAGNOSTIC ONLY, not counted: adds a no-op ResizeObserver, a browser API jsdom lacks and the template does not fill.
//# result: 2/2 passed, 11 wrapper lines (run with run-wrapper.mjs, 12-21); failing: none
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
import { Slider as S } from "radix-ui";
type Props = { label: string; min: number; max: number; step?: number; value: number; onChange: (value: number) => void };
export function Slider({ label, min, max, step = 1, value, onChange }: Props) {
  return (
    <S.Root min={min} max={max} step={step} value={[value]} onValueChange={([v]) => onChange(v)}>
      <S.Track><S.Range /></S.Track>
      <S.Thumb aria-label={label} />
    </S.Root>
  );
}
