//# source: react-aria-components@1.23.0
//# result: 1/2 passed, 15 wrapper lines (run with run-wrapper.mjs, 12-21); failing: opens on the value's month with focus on the selected day, and selects with the keyboard
import { parseDate } from "@internationalized/date";
import { Button, Calendar, CalendarCell, CalendarGrid, DateInput, DatePicker as DP, DateSegment, Dialog, Group, Heading, Label, Popover } from "react-aria-components";
type Props = { label: string; value: string | null; onChange: (date: string) => void; defaultMonth?: string };
export function DatePicker({ label, value, onChange, defaultMonth }: Props) {
  return (
    <DP value={value ? parseDate(value) : null} placeholderValue={defaultMonth ? parseDate(`${defaultMonth}-01`) : undefined} onChange={(d) => d && onChange(d.toString())}>
      <Label>{label}</Label>
      <Group><DateInput>{(s) => <DateSegment segment={s} />}</DateInput><Button>▼</Button></Group>
      <Popover><Dialog><Calendar>
        <Button slot="previous" aria-label="Previous month">◀</Button><Heading /><Button slot="next" aria-label="Next month">▶</Button>
        <CalendarGrid>{(date) => <CalendarCell date={date} />}</CalendarGrid>
      </Calendar></Dialog></Popover>
    </DP>
  );
}
