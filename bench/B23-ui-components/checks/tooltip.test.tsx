import { describe, it, expect } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Tooltip } from "../src/components/Tooltip";

function setup() {
  render(
    <>
      <Tooltip content="Save your work">
        <button>Save</button>
      </Tooltip>
      <button>Other</button>
    </>,
  );
  return screen.getByRole("button", { name: "Save" });
}

describe("Tooltip", () => {
  it("shows on hover and hides on pointer leave", async () => {
    const user = userEvent.setup();
    const trigger = setup();
    expect(screen.queryByRole("tooltip")).toBeNull();
    await user.hover(trigger);
    const tip = await screen.findByRole("tooltip");
    expect(tip).toHaveTextContent("Save your work");
    expect(trigger).toHaveAccessibleDescription("Save your work");
    await user.unhover(trigger);
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  });

  it("shows on keyboard focus, hides on Escape and on blur", async () => {
    const user = userEvent.setup();
    const trigger = setup();
    await user.tab();
    expect(trigger).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Save your work");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    await user.tab({ shift: true });
    await user.tab();
    await screen.findByRole("tooltip");
    await user.tab();
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  });
});
