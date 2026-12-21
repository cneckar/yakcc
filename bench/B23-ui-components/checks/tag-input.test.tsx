import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TagInput } from "../src/components/TagInput";

function Harness({ spy }: { spy: (t: string[]) => void }) {
  const [tags, setTags] = useState(["react", "vue"]);
  return <TagInput label="Topics" tags={tags} onChange={(t) => { spy(t); setTags(t); }} />;
}

describe("TagInput", () => {
  it("lists the tags and adds a trimmed tag on Enter", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    const input = screen.getByRole("textbox", { name: "Topics" });
    await user.type(input, "  svelte  {Enter}");
    expect(spy).toHaveBeenLastCalledWith(["react", "vue", "svelte"]);
    expect(input).toHaveValue("");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("ignores blank and duplicate tags", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    const input = screen.getByRole("textbox", { name: "Topics" });
    await user.type(input, "   {Enter}");
    await user.clear(input);
    await user.type(input, "vue{Enter}");
    expect(spy).not.toHaveBeenCalled();
  });

  it("removes tags with Backspace and with remove buttons", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    const input = screen.getByRole("textbox", { name: "Topics" });
    await user.click(input);
    await user.keyboard("{Backspace}");
    expect(spy).toHaveBeenLastCalledWith(["react"]);
    await user.click(screen.getByRole("button", { name: "Remove react" }));
    expect(spy).toHaveBeenLastCalledWith([]);
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  });
});
