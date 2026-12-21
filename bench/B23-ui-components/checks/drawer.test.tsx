import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Drawer } from "../src/components/Drawer";

function Page({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <>
      <button>Open settings</button>
      <Drawer open={open} title="Settings" onClose={onClose}>
        <label>
          Name <input />
        </label>
      </Drawer>
    </>
  );
}

describe("Drawer", () => {
  it("shows nothing when closed", () => {
    render(<Page open={false} onClose={() => {}} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is a labelled dialog that focuses Close, traps focus and restores it", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { rerender } = render(<Page open={false} onClose={onClose} />);
    const opener = screen.getByRole("button", { name: "Open settings" });
    opener.focus();
    rerender(<Page open onClose={onClose} />);
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    expect(dialog).toContainElement(screen.getByRole("textbox", { name: "Name" }));
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    await user.tab();
    await user.tab();
    await user.tab();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    rerender(<Page open={false} onClose={onClose} />);
    expect(opener).toHaveFocus();
  });

  it("calls onClose from the Close button and Escape", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Page open onClose={onClose} />);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
