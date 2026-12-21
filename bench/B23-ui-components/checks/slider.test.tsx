import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Slider } from "../src/components/Slider";

function Harness({ spy }: { spy: (v: number) => void }) {
  const [value, setValue] = useState(50);
  return <Slider label="Volume" min={0} max={100} step={5} value={value} onChange={(v) => { spy(v); setValue(v); }} />;
}

describe("Slider", () => {
  it("exposes role, name and value attributes", () => {
    render(<Slider label="Volume" min={0} max={100} value={40} onChange={() => {}} />);
    const s = screen.getByRole("slider", { name: "Volume" });
    expect(s).toHaveAttribute("aria-valuemin", "0");
    expect(s).toHaveAttribute("aria-valuemax", "100");
    expect(s).toHaveAttribute("aria-valuenow", "40");
  });

  it("changes by step with arrows and jumps with Home and End, staying in range", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    await user.tab();
    const s = screen.getByRole("slider", { name: "Volume" });
    expect(s).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(spy).toHaveBeenLastCalledWith(55);
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(spy).toHaveBeenLastCalledWith(45);
    await user.keyboard("{End}");
    expect(s).toHaveAttribute("aria-valuenow", "100");
    await user.keyboard("{ArrowUp}");
    await user.keyboard("{Home}");
    expect(spy).toHaveBeenLastCalledWith(0);
    await user.keyboard("{ArrowLeft}");
    expect(spy.mock.calls.every(([v]) => v >= 0 && v <= 100)).toBe(true);
  });
});
