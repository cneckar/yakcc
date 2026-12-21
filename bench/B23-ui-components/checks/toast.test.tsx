import { describe, it, expect } from "vitest";
import { render, screen, waitForElementToBeRemoved } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider, useToast } from "../src/components/Toast";

function Trigger({ message, duration }: { message: string; duration?: number }) {
  const { show } = useToast();
  return <button onClick={() => show(message, duration === undefined ? undefined : { duration })}>{`show ${message}`}</button>;
}

describe("Toast", () => {
  it("shows toasts in order, announced politely, dismissable", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Trigger message="Saved" />
        <Trigger message="Sent" />
      </ToastProvider>,
    );
    expect(screen.queryByText("Saved")).toBeNull();
    await user.click(screen.getByRole("button", { name: "show Saved" }));
    await user.click(screen.getByRole("button", { name: "show Sent" }));
    const saved = screen.getByText("Saved");
    const sent = screen.getByText("Sent");
    expect(saved.closest('[role="status"], output')).not.toBeNull();
    expect(sent.closest('[role="status"], output')).not.toBeNull();
    expect(saved.compareDocumentPosition(sent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const dismiss = screen.getAllByRole("button", { name: "Dismiss" });
    expect(dismiss).toHaveLength(2);
    await user.click(dismiss[0]);
    expect(screen.queryByText("Saved")).toBeNull();
    expect(screen.getByText("Sent")).toBeInTheDocument();
  });

  it("removes a toast after its duration, and keeps it before the default", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Trigger message="Quick" duration={150} />
        <Trigger message="Slow" />
      </ToastProvider>,
    );
    await user.click(screen.getByRole("button", { name: "show Quick" }));
    await user.click(screen.getByRole("button", { name: "show Slow" }));
    expect(screen.getByText("Quick")).toBeInTheDocument();
    await waitForElementToBeRemoved(() => screen.queryByText("Quick"), { timeout: 2000 });
    expect(screen.getByText("Slow")).toBeInTheDocument();
  });
});
