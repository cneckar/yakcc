import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Combobox } from "../src/components/Combobox";

const options = ["Apple", "Banana", "Mango", "Orange", "Grape"];

describe("Combobox", () => {
  it("filters, navigates with arrows and selects with Enter", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Combobox label="Fruit" options={options} onSelect={onSelect} />);
    const input = screen.getByRole("combobox", { name: "Fruit" });
    expect(input).toHaveAttribute("aria-expanded", "false");

    await user.type(input, "AN");
    expect(input).toHaveAttribute("aria-expanded", "true");
    const names = within(screen.getByRole("listbox")).getAllByRole("option").map((o) => o.textContent?.trim());
    expect(names).toEqual(["Banana", "Mango", "Orange"]);

    await user.keyboard("{ArrowDown}{ArrowDown}");
    const mango = screen.getByRole("option", { name: "Mango" });
    expect(input).toHaveAttribute("aria-activedescendant", mango.id);
    expect(input).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith("Mango");
    expect(input).toHaveValue("Mango");
    expect(input).toHaveAttribute("aria-expanded", "false");
  });

  it("closes with Escape and selects by click", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Combobox label="Fruit" options={options} onSelect={onSelect} />);
    const input = screen.getByRole("combobox", { name: "Fruit" });
    await user.type(input, "gr");
    await user.keyboard("{Escape}");
    expect(input).toHaveAttribute("aria-expanded", "false");
    await user.keyboard("{ArrowDown}");
    expect(input).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("option", { name: "Grape" }));
    expect(onSelect).toHaveBeenCalledWith("Grape");
  });
});
