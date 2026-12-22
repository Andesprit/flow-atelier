import { create } from "zustand";
import { persist } from "zustand/middleware";

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** The keys a person chose on this device, by the usual ones, or by the command's id when it has none. Empty means no keys. */
export const useKeys = create<{ own: Record<string, string> }>()(
  persist((): { own: Record<string, string> } => ({ own: {} }), { name: "atelier.work.keys", version: 1 }),
);

/** Write a shortcut the way this computer's keyboard names it. */
export function spelled(shortcut: string): string {
  shortcut = shortcut.replace("ArrowUp", "↑").replace("ArrowDown", "↓").replace("ArrowLeft", "←").replace("ArrowRight", "→");
  if (!isMac) return shortcut.replace("Mod", "Ctrl");
  return shortcut.replace("Mod", "⌘").replace("Alt", "⌥").replace("Shift", "⇧").replace(/\+(?=.)/g, "");
}

/** The keys that stand for these usual ones now. */
export const nowKeys = (usual: string) => useKeys.getState().own[usual] ?? usual;

export const keys = (usual: string) => spelled(nowKeys(usual));

const NAMES: Record<string, string> = {
  Backslash: "\\", Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Minus: "-", Equal: "=", Backquote: "`",
};

/** What was pressed, such as `Mod+Shift+E`. Nothing for a key alone, or with a modifier that belongs to others. */
export function pressed(event: KeyboardEvent): string | undefined {
  const { code, altKey, shiftKey } = event;
  const mod = isMac ? event.metaKey : event.ctrlKey;
  if (isMac ? event.ctrlKey : event.metaKey) return;
  if (!(mod || altKey) || !code || /^(Meta|Control|Alt|Shift|OS)/.test(code)) return;
  return [mod && "Mod", altKey && "Alt", shiftKey && "Shift", NAMES[code] ?? code.replace(/^(Key|Digit)/, "")].filter(Boolean).join("+");
}

/** On many keyboards, Option writes characters such as @, # and €. Those belong to the text. */
export function writes(event: KeyboardEvent): boolean {
  const field = (event.target as HTMLElement).closest?.<HTMLTextAreaElement>("input, textarea, [contenteditable=true]");
  if (!event.altKey || !field) return false;
  // The first half of an ñ or an á. In an empty box it is more likely a shortcut, such as Alt+N.
  if (event.key === "Dead") return !!(field.value ?? field.textContent);
  return /^[!-/:-@[-`{-~€]$/.test(event.key);
}

/** Keys that a page cannot have, or that Atelier needs where they are. */
export const TAKEN = new Set([
  ..."ACVXZTNWQRLMHKP".split("").map((letter) => `Mod+${letter}`), ..."ZTNWPCIJR".split("").map((letter) => `Mod+Shift+${letter}`),
  "Mod+Enter", "Mod+S", "Alt+[", "Alt+]", ..."123456789".split("").map((digit) => `Alt+${digit}`),
]);
