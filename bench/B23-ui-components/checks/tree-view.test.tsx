import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TreeView } from "../src/components/TreeView";

const nodes = [
  { id: "fruit", label: "Fruit", children: [{ id: "apple", label: "Apple" }, { id: "pear", label: "Pear" }] },
  { id: "veg", label: "Vegetables", children: [{ id: "kale", label: "Kale" }] },
  { id: "nuts", label: "Nuts" },
];
const item = (label: string) => screen.getByRole("treeitem", { name: new RegExp(`^${label}`) });

describe("TreeView", () => {
  it("starts collapsed and expands with the keyboard", async () => {
    const user = userEvent.setup();
    render(<TreeView label="Food" nodes={nodes} />);
    expect(screen.getByRole("tree", { name: "Food" })).toBeInTheDocument();
    expect(item("Fruit")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("treeitem", { name: "Apple" })).toBeNull();
    await user.tab();
    expect(item("Fruit")).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(item("Fruit")).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{ArrowRight}");
    expect(item("Apple")).toHaveFocus();
    await user.keyboard("{End}");
    expect(item("Nuts")).toHaveFocus();
  });

  it("moves to parent and collapses with ArrowLeft, selects with Enter and click", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<TreeView label="Food" nodes={nodes} onSelect={onSelect} />);
    await user.tab();
    await user.keyboard("{ArrowRight}{ArrowRight}{ArrowDown}{Enter}");
    expect(onSelect).toHaveBeenLastCalledWith("pear");
    expect(item("Pear")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowLeft}");
    expect(item("Fruit")).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(item("Fruit")).toHaveAttribute("aria-expanded", "false");
    await user.click(item("Nuts"));
    expect(onSelect).toHaveBeenLastCalledWith("nuts");
  });
});
