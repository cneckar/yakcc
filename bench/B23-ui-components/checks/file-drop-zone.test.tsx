import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FileDropZone } from "../src/components/FileDropZone";

const png = (n: string) => new File(["x"], n, { type: "image/png" });
const txt = (n: string) => new File(["x"], n, { type: "text/plain" });
const jpg = (n: string) => new File(["x"], n, { type: "image/jpeg" });

function drop(el: HTMLElement, files: File[]) {
  const dataTransfer = { files, items: files.map((f) => ({ kind: "file", type: f.type, getAsFile: () => f })), types: ["Files"] };
  fireEvent.dragEnter(el, { dataTransfer });
  fireEvent.dragOver(el, { dataTransfer });
  fireEvent.drop(el, { dataTransfer });
}

afterEach(() => vi.restoreAllMocks());

describe("FileDropZone", () => {
  it("accepts dropped files that match accept, in order", () => {
    const onFiles = vi.fn();
    render(<FileDropZone label="Upload files" accept=".png,image/jpeg" multiple onFiles={onFiles} />);
    const zone = screen.getByRole("button", { name: "Upload files" });
    const a = png("a.png"), b = txt("b.txt"), c = jpg("c.jpg");
    drop(zone, [a, b, c]);
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles).toHaveBeenCalledWith([a, c]);
  });

  it("passes only the first matching file when multiple is false, nothing when none match", () => {
    const onFiles = vi.fn();
    render(<FileDropZone label="Upload files" accept=".png" onFiles={onFiles} />);
    const zone = screen.getByRole("button", { name: "Upload files" });
    const a = png("a.png"), b = png("b.png");
    drop(zone, [txt("x.txt"), a, b]);
    expect(onFiles).toHaveBeenCalledWith([a]);
    drop(zone, [txt("y.txt")]);
    expect(onFiles).toHaveBeenCalledTimes(1);
  });

  it("opens the file picker with Enter and Space", async () => {
    const user = userEvent.setup();
    const click = vi.spyOn(HTMLInputElement.prototype, "click");
    render(<FileDropZone label="Upload files" onFiles={() => {}} />);
    const zone = screen.getByRole("button", { name: "Upload files" });
    zone.focus();
    await user.keyboard("{Enter}");
    expect(click.mock.instances.some((i) => (i as unknown as HTMLInputElement).type === "file")).toBe(true);
    click.mockClear();
    await user.keyboard(" ");
    expect(click.mock.instances.some((i) => (i as unknown as HTMLInputElement).type === "file")).toBe(true);
  });

  it("passes picked files and gives the input accept and multiple", async () => {
    const user = userEvent.setup();
    const onFiles = vi.fn();
    const { container } = render(<FileDropZone label="Upload files" accept=".png" multiple onFiles={onFiles} />);
    const input = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).toHaveAttribute("accept", ".png");
    expect(input.multiple).toBe(true);
    const a = png("a.png"), b = png("b.png");
    await user.upload(input, [a, b]);
    expect(onFiles).toHaveBeenCalledWith([a, b]);
  });
});
