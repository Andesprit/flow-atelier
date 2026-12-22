import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keys, pressed, useKeys, writes } from "@/features/work/keys";
import type { Command } from "@/features/work/Palette";
import { ShortcutsDialog, showShortcuts } from "@/features/work/Shortcuts";

const commands: Command[] = [
  { id: "chat", name: "New flow", shortcut: "Alt+N", run: () => {} },
  { id: "terminal", name: "New terminal", shortcut: "Mod+J", run: () => {} },
  { id: "issues", name: "Issues", run: () => {} },
];
beforeEach(() => {
  useKeys.setState({ own: {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const press = (init: KeyboardEventInit) => fireEvent.keyDown(document.body, init);

it("reads the keys that were pressed", () => {
  const read = (init: KeyboardEventInit) => pressed(new KeyboardEvent("keydown", init));
  expect(read({ code: "KeyE", ctrlKey: true, shiftKey: true })).toBe("Mod+Shift+E");
  expect(read({ code: "Backslash", ctrlKey: true })).toBe("Mod+\\");
  expect(read({ code: "ArrowUp", altKey: true })).toBe("Alt+ArrowUp");
  expect(read({ code: "KeyE" })).toBeUndefined();
  expect(read({ code: "ShiftLeft", ctrlKey: true, shiftKey: true })).toBeUndefined();
});

it("leaves the characters to the text that some keyboards write with Option", () => {
  const box = document.createElement("textarea");
  const typed = (key: string, target: HTMLElement) => {
    const event = new KeyboardEvent("keydown", { key, code: "Digit2", altKey: true });
    Object.defineProperty(event, "target", { value: target });
    return writes(event);
  };
  expect(typed("@", box)).toBe(true);
  expect(typed("™", box)).toBe(false);
  expect(typed("2", box)).toBe(false);
  expect(typed("@", document.body)).toBe(false);
});

it("gives a command other keys, and takes them from the one that had them", () => {
  render(<ShortcutsDialog commands={commands} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  showShortcuts();
  cleanup();
  render(<ShortcutsDialog commands={commands} />);
  fireEvent.click(screen.getByRole("button", { name: "Keys for Issues: none" }));
  // The browser closes its tab with this one.
  press({ key: "w", code: "KeyW", ctrlKey: true });
  screen.getByText(/Ctrl\+W belongs to the browser/);
  press({ key: "j", code: "KeyJ", ctrlKey: true });
  screen.getByRole("button", { name: "Keys for Issues: Ctrl+J" });
  screen.getByRole("button", { name: "Keys for New terminal: none" });
  screen.getByText("“New terminal” has no keys now.");
  expect(useKeys.getState().own).toEqual({ issues: "Mod+J", "Mod+J": "" });
  fireEvent.click(screen.getByRole("button", { name: "Keys for New flow: Alt+N" }));
  press({ key: "ñ", code: "KeyL", altKey: true });
  // Buttons say it too.
  expect(keys("Alt+N")).toBe("Alt+L");
  fireEvent.click(screen.getByRole("button", { name: "Usual keys for New terminal" }));
  expect(useKeys.getState().own).toEqual({ issues: "", "Alt+N": "Alt+L" });
  fireEvent.change(screen.getByRole("textbox", { name: "Filter the commands" }), { target: { value: "issu" } });
  expect(screen.queryByText("New flow")).toBeNull();
});
