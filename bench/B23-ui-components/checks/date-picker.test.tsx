import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DatePicker } from "../src/components/DatePicker";

// A day cell "shows its day number": match on the cell's number tokens, so extra
// visually hidden text such as "Saturday, March 14, 2026" inside the cell still matches.
const numbers = (el: Element | null | undefined): string[] => (el?.textContent ?? "").match(/\d+/g) ?? [];
const showsDay = (el: Element | null | undefined, day: string) => numbers(el).includes(day);
const focusedDay = (day: string) => showsDay(document.activeElement?.closest('[role="gridcell"]'), day);
const dayCell = (grid: HTMLElement, day: string) =>
  within(grid).getAllByRole("gridcell").find((c) => showsDay(c, day))!;

describe("DatePicker", () => {
  it("opens on the value's month with focus on the selected day, and selects with the keyboard", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<DatePicker label="Start date" value="2026-03-14" onChange={onChange} />);
    const toggle = screen.getByRole("button", { name: /Start date/ });
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const grid = within(screen.getByRole("dialog")).getByRole("grid", { name: "March 2026" });
    expect(within(grid).getAllByRole("columnheader")).toHaveLength(7);
    expect(focusedDay("14")).toBe(true);
    expect(dayCell(grid, "14")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowRight}{ArrowDown}");
    expect(focusedDay("22")).toBe(true);
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("2026-03-22");
    expect(toggle).toHaveFocus();
  });

  it("navigates months, selects by click, and closes with Escape", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<DatePicker label="Start date" value={null} defaultMonth="2026-01" onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: /Start date/ }));
    expect(focusedDay("1")).toBe(true);
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("grid", { name: "December 2025" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next month" }));
    await user.click(screen.getByRole("button", { name: "Next month" }));
    const grid = screen.getByRole("grid", { name: "February 2026" });
    await user.click(within(dayCell(grid, "20")).queryByRole("button") ?? dayCell(grid, "20"));
    expect(onChange).toHaveBeenCalledWith("2026-02-20");
    await user.click(screen.getByRole("button", { name: /Start date/ }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
