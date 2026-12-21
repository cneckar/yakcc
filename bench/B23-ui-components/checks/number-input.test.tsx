import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NumberInput } from "../src/components/NumberInput";

function Harness({ spy, initial = 5 }: { spy: (v: number) => void; initial?: number }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <NumberInput label="Quantity" value={value} min={0} max={10} step={2} onChange={(v) => { spy(v); setValue(v); }} />
      <button>elsewhere</button>
    </>
  );
}

describe("NumberInput", () => {
  it("is a labelled spinbutton with value attributes", () => {
    render(<Harness spy={() => {}} />);
    const field = screen.getByRole("spinbutton", { name: "Quantity" });
    expect(field).toHaveAttribute("aria-valuenow", "5");
    expect(field).toHaveAttribute("aria-valuemin", "0");
    expect(field).toHaveAttribute("aria-valuemax", "10");
  });

  it("steps with buttons and arrow keys, clamped, disabling at the bounds", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    await user.click(screen.getByRole("button", { name: "Increase" }));
    expect(spy).toHaveBeenLastCalledWith(7);
    await user.click(screen.getByRole("button", { name: "Decrease" }));
    expect(spy).toHaveBeenLastCalledWith(5);
    await user.click(screen.getByRole("spinbutton", { name: "Quantity" }));
    await user.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}");
    expect(spy).toHaveBeenLastCalledWith(10);
    expect(screen.getByRole("button", { name: "Increase" })).toBeDisabled();
    await user.keyboard("{ArrowDown}");
    expect(spy).toHaveBeenLastCalledWith(8);
  });

  it("commits a typed value on blur, clamped to the range", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    const field = screen.getByRole("spinbutton", { name: "Quantity" });
    await user.clear(field);
    await user.type(field, "42");
    await user.click(screen.getByRole("button", { name: "elsewhere" }));
    expect(spy).toHaveBeenLastCalledWith(10);
    expect(field).toHaveAttribute("aria-valuenow", "10");
  });
});
