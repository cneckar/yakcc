import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MenuButton } from "../src/components/MenuButton";

const items = [
  { id: "edit", label: "Edit" },
  { id: "copy", label: "Duplicate" },
  { id: "del", label: "Delete" },
];

describe("MenuButton", () => {
  it("opens with a click, focuses the first item, and selects by click", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<MenuButton label="Actions" items={items} onSelect={onSelect} />);
    const button = screen.getByRole("button", { name: "Actions" });
    expect(button).toHaveAttribute("aria-haspopup", "menu");
    expect(button).toHaveAttribute("aria-expanded", "false");
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menuitem", { name: "Edit" })).toHaveFocus();
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(onSelect).toHaveBeenCalledWith("del");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("is driven fully by keyboard", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<MenuButton label="Actions" items={items} onSelect={onSelect} />);
    const button = screen.getByRole("button", { name: "Actions" });
    button.focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("menuitem", { name: "Delete" })).toHaveFocus();
    await user.keyboard("{Home}{ArrowDown}{Enter}");
    expect(onSelect).toHaveBeenCalledWith("copy");
    expect(button).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.keyboard("{End}");
    expect(screen.getByRole("menuitem", { name: "Delete" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
