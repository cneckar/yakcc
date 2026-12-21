import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfirmDialog } from "../src/components/ConfirmDialog";

function setup(extra: Record<string, unknown> = {}) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const utils = render(
    <ConfirmDialog open title="Delete file?" message="This cannot be undone." onConfirm={onConfirm} onCancel={onCancel} {...extra} />,
  );
  return { onConfirm, onCancel, ...utils };
}

describe("ConfirmDialog", () => {
  it("renders nothing when closed", () => {
    render(<ConfirmDialog open={false} title="Delete file?" message="m" onConfirm={() => {}} onCancel={() => {}} />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("is an alertdialog labelled by title and described by message", () => {
    setup();
    const dialog = screen.getByRole("alertdialog", { name: "Delete file?" });
    expect(dialog).toHaveAccessibleDescription("This cannot be undone.");
  });

  it("moves focus to the cancel button on open", () => {
    setup();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  });

  it("confirm button calls onConfirm only", async () => {
    const user = userEvent.setup();
    const { onConfirm, onCancel } = setup();
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("Escape calls onCancel", async () => {
    const user = userEvent.setup();
    const { onCancel } = setup();
    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("uses custom button labels; cancel button calls onCancel", async () => {
    const user = userEvent.setup();
    const { onCancel } = setup({ confirmLabel: "Delete", cancelLabel: "Keep" });
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Keep" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("keeps focus inside the dialog with Tab and Shift+Tab", async () => {
    const user = userEvent.setup();
    render(
      <>
        <button>before</button>
        <ConfirmDialog open title="Delete file?" message="m" onConfirm={() => {}} onCancel={() => {}} />
        <button>after</button>
      </>,
    );
    const dialog = screen.getByRole("alertdialog");
    await user.tab();
    await user.tab();
    await user.tab();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
  });
});
