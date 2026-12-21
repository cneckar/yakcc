import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Accordion } from "../src/components/Accordion";

const items = [
  { id: "a", title: "Shipping", content: <p>Ships in 2 days</p> },
  { id: "b", title: "Returns", content: <p>30 day returns</p> },
  { id: "c", title: "Warranty", content: <p>One year warranty</p> },
];
const btn = (name: string) => screen.getByRole("button", { name });

describe("Accordion", () => {
  it("starts collapsed and toggles one item at a time", async () => {
    const user = userEvent.setup();
    render(<Accordion items={items} />);
    expect(btn("Shipping")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "Shipping" })).toBeNull();
    await user.click(btn("Shipping"));
    expect(btn("Shipping")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("region", { name: "Shipping" })).toHaveTextContent("Ships in 2 days");
    await user.click(btn("Returns"));
    expect(btn("Shipping")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "Shipping" })).toBeNull();
  });

  it("allows several open items with allowMultiple and toggles with Enter and Space", async () => {
    const user = userEvent.setup();
    render(<Accordion items={items} allowMultiple />);
    btn("Shipping").focus();
    await user.keyboard("{Enter}");
    btn("Returns").focus();
    await user.keyboard(" ");
    expect(screen.getAllByRole("region")).toHaveLength(2);
    await user.keyboard(" ");
    expect(btn("Returns")).toHaveAttribute("aria-expanded", "false");
  });

  it("moves focus between headers with arrows, Home and End", async () => {
    const user = userEvent.setup();
    render(<Accordion items={items} />);
    btn("Shipping").focus();
    await user.keyboard("{ArrowDown}");
    expect(btn("Returns")).toHaveFocus();
    await user.keyboard("{End}");
    expect(btn("Warranty")).toHaveFocus();
    await user.keyboard("{Home}");
    expect(btn("Shipping")).toHaveFocus();
  });
});
