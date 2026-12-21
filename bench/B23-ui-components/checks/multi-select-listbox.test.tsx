import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MultiSelectListbox } from "../src/components/MultiSelectListbox";

const options = [
  { value: "red", label: "Red" },
  { value: "green", label: "Green" },
  { value: "blue", label: "Blue" },
  { value: "black", label: "Black" },
];

function Harness({ spy, initial = ["blue"] }: { spy: (v: string[]) => void; initial?: string[] }) {
  const [selected, setSelected] = useState(initial);
  return <MultiSelectListbox label="Colours" options={options} selected={selected} onChange={(v) => { spy(v); setSelected(v); }} />;
}

describe("MultiSelectListbox", () => {
  it("is a labelled multi-select listbox reflecting selection", () => {
    render(<Harness spy={() => {}} />);
    const lb = screen.getByRole("listbox", { name: "Colours" });
    expect(lb).toHaveAttribute("aria-multiselectable", "true");
    expect(screen.getByRole("option", { name: "Blue" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("option", { name: "Red" })).toHaveAttribute("aria-selected", "false");
  });

  it("toggles by click, keeping option order", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    await user.click(screen.getByRole("option", { name: "Red" }));
    expect(spy).toHaveBeenLastCalledWith(["red", "blue"]);
    expect(screen.getByRole("option", { name: "Red" })).toHaveAttribute("aria-selected", "true");
  });

  it("works with the keyboard", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    await user.tab();
    await user.keyboard("{ArrowDown} ");
    expect(spy).toHaveBeenLastCalledWith(["green", "blue"]);
    await user.keyboard("{End} ");
    expect(spy).toHaveBeenLastCalledWith(["green", "blue", "black"]);
    await user.keyboard("{Home} ");
    expect(spy).toHaveBeenLastCalledWith(["red", "green", "blue", "black"]);
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowUp} ");
    expect(spy).toHaveBeenLastCalledWith(["red", "blue", "black"]);
    await user.keyboard("{Control>}a{/Control}");
    expect(spy).toHaveBeenLastCalledWith(["red", "green", "blue", "black"]);
  });
});
