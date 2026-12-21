import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Switch } from "../src/components/Switch";

function Harness({ spy }: { spy: (v: boolean) => void }) {
  const [on, setOn] = useState(false);
  return <Switch label="Dark mode" checked={on} onChange={(v) => { spy(v); setOn(v); }} />;
}

describe("Switch", () => {
  it("toggles by click and Space", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    const sw = screen.getByRole("switch", { name: "Dark mode" });
    expect(sw).not.toBeChecked();
    await user.click(sw);
    expect(spy).toHaveBeenLastCalledWith(true);
    expect(sw).toBeChecked();
    await user.keyboard(" ");
    expect(spy).toHaveBeenLastCalledWith(false);
    expect(sw).not.toBeChecked();
  });

  it("reflects a checked prop", () => {
    render(<Switch label="Wifi" checked onChange={() => {}} />);
    expect(screen.getByRole("switch", { name: "Wifi" })).toBeChecked();
  });

  it("does nothing when disabled", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onChange = vi.fn();
    render(<Switch label="Wifi" checked={false} disabled onChange={onChange} />);
    const sw = screen.getByRole("switch", { name: "Wifi" });
    expect(sw.hasAttribute("disabled") || sw.getAttribute("aria-disabled") === "true").toBe(true);
    await user.click(sw);
    sw.focus();
    await user.keyboard(" ");
    expect(onChange).not.toHaveBeenCalled();
  });
});
