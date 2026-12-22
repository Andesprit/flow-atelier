import { create } from "zustand";

/** What is being read aloud now. */
export const useAloud = create<{ reading: string | null }>(() => ({ reading: null }));

/** The parts of a text, without the marks that a voice would spell out. Code is left out. */
export const spoken = (text: string) => text
  .replace(/^ *(`{3,}|~{3,})[\s\S]*?^ *\1.*$/gm, "")
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/^[ \t]*(#+|>|[-*+]|\|)[ \t]*/gm, "")
  .replace(/[`*]|__/g, "").replace(/\|/g, ", ")
  .split("\n").map((part) => part.replace(/\s+/g, " ").replace(/[ ,]+$/, "").trim()).filter((part) => /\p{L}|\d/u.test(part));

/** Read a text aloud with the voice of this device, or stop when it is being read. */
export function readAloud(id: string, text: string) {
  const { speechSynthesis } = window;
  const was = useAloud.getState().reading;
  useAloud.setState({ reading: null });
  speechSynthesis.cancel();
  if (was === id) return;
  // Some browsers go silent in the middle of a long text, so it is read in parts.
  const parts = spoken(text).map((part) => new SpeechSynthesisUtterance(part));
  if (!parts.length) return;
  for (const part of parts) part.lang = navigator.language;
  parts[parts.length - 1].onend = () => useAloud.setState((s) => (s.reading === id ? { reading: null } : s));
  useAloud.setState({ reading: id });
  for (const part of parts) speechSynthesis.speak(part);
}
