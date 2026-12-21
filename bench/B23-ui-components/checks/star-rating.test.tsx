import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StarRating } from "../src/components/StarRating";

function Harness({ initial, spy }: { initial: number; spy: (v: number) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <button>before</button>
      <StarRating label="Rate this recipe" value={value} onChange={(v) => { spy(v); setValue(v); }} />
    </>
  );
}

describe("StarRating", () => {
  it("is a labelled radio group with one radio per star", () => {
    render(<StarRating label="Rate this recipe" value={3} onChange={() => {}} />);
    expect(screen.getByRole("radiogroup", { name: "Rate this recipe" })).toBeInTheDocument();
    expect(screen.getAllByRole("radio")).toHaveLength(5);
    expect(screen.getByRole("radio", { name: "3 stars" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "1 star" })).not.toBeChecked();
  });

  it("honours max", () => {
    render(<StarRating label="Rate" value={0} max={10} onChange={() => {}} />);
    expect(screen.getByRole("radio", { name: "10 stars" })).toBeInTheDocument();
  });

  it("changes by click and arrow keys", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness initial={2} spy={spy} />);
    await user.click(screen.getByRole("button", { name: "before" }));
    await user.tab();
    expect(screen.getByRole("radio", { name: "2 stars" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(spy).toHaveBeenLastCalledWith(3);
    await user.keyboard("{ArrowDown}");
    expect(spy).toHaveBeenLastCalledWith(4);
    await user.keyboard("{ArrowLeft}{ArrowUp}");
    expect(spy).toHaveBeenLastCalledWith(2);
    await user.click(screen.getByRole("radio", { name: "5 stars" }));
    expect(spy).toHaveBeenLastCalledWith(5);
    expect(screen.getByRole("radio", { name: "5 stars" })).toBeChecked();
  });
});
