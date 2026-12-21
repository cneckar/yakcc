import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SortableTable } from "../src/components/SortableTable";

const columns = [
  { key: "name", label: "Name", sortable: true },
  { key: "age", label: "Age", sortable: true },
  { key: "city", label: "City" },
];
const rows = [
  { name: "Carol", age: 9, city: "Oslo" },
  { name: "Alice", age: 30, city: "Rome" },
  { name: "Bob", age: 100, city: "Lima" },
];

function bodyColumn(colIndex: number) {
  const table = screen.getByRole("table");
  return within(table)
    .getAllByRole("row")
    .filter((r) => within(r).queryAllByRole("cell").length > 0)
    .map((r) => within(r).getAllByRole("cell")[colIndex].textContent?.trim());
}
const header = (label: string) =>
  screen.getAllByRole("columnheader").find((h) => h.textContent?.includes(label))!;

describe("SortableTable", () => {
  it("renders a table named by its caption with rows in the given order", () => {
    render(<SortableTable caption="People" columns={columns} rows={rows} />);
    expect(screen.getByRole("table", { name: "People" })).toBeInTheDocument();
    expect(bodyColumn(0)).toEqual(["Carol", "Alice", "Bob"]);
    expect(header("Age")).toHaveAttribute("aria-sort", "none");
  });

  it("sorts numbers ascending then descending and reports it", async () => {
    const user = userEvent.setup();
    const onSortChange = vi.fn();
    render(<SortableTable caption="People" columns={columns} rows={rows} onSortChange={onSortChange} />);
    await user.click(screen.getByRole("button", { name: /Age/ }));
    expect(bodyColumn(1)).toEqual(["9", "30", "100"]);
    expect(header("Age")).toHaveAttribute("aria-sort", "ascending");
    expect(header("Name")).toHaveAttribute("aria-sort", "none");
    expect(onSortChange).toHaveBeenLastCalledWith("age", "ascending");
    await user.click(screen.getByRole("button", { name: /Age/ }));
    expect(bodyColumn(1)).toEqual(["100", "30", "9"]);
    expect(header("Age")).toHaveAttribute("aria-sort", "descending");
    expect(onSortChange).toHaveBeenLastCalledWith("age", "descending");
  });

  it("sorts strings alphabetically with the keyboard", async () => {
    const user = userEvent.setup();
    render(<SortableTable caption="People" columns={columns} rows={rows} />);
    screen.getByRole("button", { name: /Name/ }).focus();
    await user.keyboard("{Enter}");
    expect(bodyColumn(0)).toEqual(["Alice", "Bob", "Carol"]);
  });
});
