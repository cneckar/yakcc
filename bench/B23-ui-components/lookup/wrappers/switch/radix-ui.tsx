//# source: radix-ui@1.9.1
//# result: 3/3 passed, 9 wrapper lines (run with run-wrapper.mjs, 12-21); failing: none
import { Switch as S } from "radix-ui";
type Props = { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean };
export function Switch({ label, checked, onChange, disabled }: Props) {
  return (
    <S.Root aria-label={label} checked={checked} onCheckedChange={onChange} disabled={disabled}>
      <S.Thumb />
    </S.Root>
  );
}
