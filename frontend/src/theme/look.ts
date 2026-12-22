import { create } from "zustand";
import { persist } from "zustand/middleware";
import { css, isNight, readTheme, THEMES, type Theme } from "./themes";

export type Tone = "auto" | "light" | "dark";
const KEY = "atelier.look";
/** What `index.html` puts on before the app is there. */
const PAINT = "atelier.paint";

interface Look {
  /** Which theme, of those that come with Atelier or the person's own. */
  chosen: string;
  own: Record<string, Theme>;
  tone: Tone;
  /** The theme that is being made, worn while its maker looks at it. */
  draft: Theme | null;
}

/** Someone who chose light colours before there were themes keeps them. */
const before = (): Tone => {
  try { return localStorage.getItem("atelier.theme") === "light" ? "light" : "auto"; } catch { return "auto"; }
};

export const useLook = create<Look>()(persist((): Look => ({ chosen: "flow", own: {}, tone: before(), draft: null }), {
  name: KEY,
  version: 1,
  partialize: ({ chosen, own, tone }) => ({ chosen, own, tone }) as Look,
  merge: (kept, now) => {
    const { chosen, own, tone } = (kept ?? {}) as Partial<Look>;
    const good = Object.entries(own ?? {}).flatMap(([key, theme]) => {
      const read = readTheme(JSON.stringify(theme));
      return typeof read === "string" ? [] : [[key, read] as const];
    });
    return { ...now, own: Object.fromEntries(good), chosen: chosen ?? now.chosen, tone: tone && ["auto", "light", "dark"].includes(tone) ? tone : now.tone };
  },
}));

const night = typeof window === "undefined" ? undefined : window.matchMedia?.("(prefers-color-scheme: dark)");
export const isDark = (tone: Tone) => (tone === "auto" ? !!night?.matches : tone === "dark");
export const themeOf = ({ chosen, own, draft }: Look): Theme => draft ?? own[chosen] ?? THEMES[chosen] ?? THEMES.flow;

/** The theme on the page now, and whether its page is dark. */
export const useWorn = create<{ theme: Theme; dark: boolean; night: boolean }>(() => {
  const dark = isDark(useLook.getState().tone);
  const theme = themeOf(useLook.getState());
  return { theme, dark, night: isNight(dark ? theme.dark : theme.light) };
});

function wear() {
  const look = useLook.getState();
  const theme = themeOf(look);
  const dark = isDark(look.tone);
  const shades = dark ? theme.dark : theme.light;
  const root = document.documentElement;
  let sheet = document.getElementById("look");
  if (!sheet) {
    sheet = Object.assign(document.createElement("style"), { id: "look" });
    document.head.append(sheet);
  }
  sheet.textContent = css(theme, dark);
  root.setAttribute("data-theme", isNight(shades) ? "dark" : "light");
  root.setAttribute("data-picture", theme.picture);
  document.querySelector("meta[name=theme-color]")?.setAttribute("content", shades.side);
  useWorn.setState({ theme, dark, night: isNight(shades) });
  if (look.draft) return;
  const paint = (one: "light" | "dark") => ({ night: isNight(theme[one]), side: theme[one].side, picture: theme.picture, css: css(theme, one === "dark") });
  try { localStorage.setItem(PAINT, JSON.stringify({ tone: look.tone, light: paint("light"), dark: paint("dark") })); } catch { /* It only saves a flash. */ }
}

/** Put the chosen theme on, and follow what the person or their computer changes. */
export function startLook() {
  wear();
  const stop = useLook.subscribe(wear);
  // Another window of this page chose something else.
  const other = (event: StorageEvent) => { if (event.key === KEY) void useLook.persist.rehydrate(); };
  window.addEventListener("storage", other);
  night?.addEventListener?.("change", wear);
  return () => {
    stop();
    window.removeEventListener("storage", other);
    night?.removeEventListener?.("change", wear);
  };
}

/** Keep a theme, and put it on. */
export function keepTheme(theme: Theme, key = `own-${Date.now().toString(36)}`) {
  useLook.setState(({ own }) => ({ own: { ...own, [key]: theme }, chosen: key, draft: null }));
}
export function dropTheme(key: string) {
  useLook.setState(({ own: { [key]: _, ...own } }) => ({ own, chosen: "flow" }));
}
