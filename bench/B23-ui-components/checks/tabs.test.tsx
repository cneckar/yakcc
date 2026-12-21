import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Tabs } from "../src/components/Tabs";

const tabs = [
  { id: "one", label: "One", content: <p>First content</p> },
  { id: "two", label: "Two", content: <p>Second content</p> },
  { id: "three", label: "Three", content: <p>Third content</p> },
];

describe("Tabs", () => {
  it("selects the first tab by default and shows only its panel", () => {
    render(<Tabs label="Sections" tabs={tabs} />);
    expect(screen.getByRole("tablist", { name: "Sections" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "One" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Two" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tabpanel", { name: "One" })).toHaveTextContent("First content");
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
  });

  it("selects with click and with arrow, Home and End keys", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Tabs label="Sections" tabs={tabs} defaultSelectedId="two" onChange={onChange} />);
    expect(screen.getByRole("tabpanel", { name: "Two" })).toHaveTextContent("Second content");
    await user.click(screen.getByRole("tab", { name: "Three" }));
    expect(onChange).toHaveBeenLastCalledWith("three");
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "One" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "One" })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "Three" })).toHaveFocus();
    await user.keyboard("{Home}");
    expect(screen.getByRole("tabpanel", { name: "One" })).toHaveTextContent("First content");
    await user.keyboard("{End}");
    expect(onChange).toHaveBeenLastCalledWith("three");
  });
});
