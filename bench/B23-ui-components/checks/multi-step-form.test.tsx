import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MultiStepForm } from "../src/components/MultiStepForm";

const steps = [
  { title: "Account", fields: [{ name: "email", label: "Email", required: true }, { name: "nick", label: "Nickname" }] },
  { title: "Address", fields: [{ name: "city", label: "City", required: true }] },
];
const current = () => document.querySelector('[aria-current="step"]');
// Fields are "labelled by" their label; allow a trailing required marker such as "Email *".
const field = (label: string) => screen.getByRole("textbox", { name: new RegExp(`^${label}\\b`) });
const noField = (label: string) => screen.queryByRole("textbox", { name: new RegExp(`^${label}\\b`) });

describe("MultiStepForm", () => {
  it("validates, moves between steps keeping values, and submits all values", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<MultiStepForm steps={steps} onSubmit={onSubmit} />);
    expect(screen.getByRole("heading", { name: "Account" })).toBeInTheDocument();
    expect(current()).toHaveTextContent("Account");

    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(field("Email")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("heading", { name: "Account" })).toBeInTheDocument();

    await user.type(field("Email"), "a@b.co");
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("heading", { name: "Address" })).toBeInTheDocument();
    expect(current()).toHaveTextContent("Address");
    expect(noField("Email")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(field("Email")).toHaveValue("a@b.co");
    await user.click(screen.getByRole("button", { name: "Next" }));

    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(onSubmit).not.toHaveBeenCalled();
    await user.type(field("City"), "Oslo");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(onSubmit).toHaveBeenCalledWith({ email: "a@b.co", nick: "", city: "Oslo" });
  });
});
