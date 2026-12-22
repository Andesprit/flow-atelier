import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "@/context/ThemeContext";
import { useLook } from "@/theme/look";
import { showThemes, Themes } from "@/theme/ThemesButton";
import { contrast, dress, readTheme, THEMES } from "@/theme/themes";
// The page loads it when it is asked for. Here it is there from the start.
import "@/theme/Wardrobe";

const looks = Object.entries(THEMES).flatMap(([key, theme]) => [[`${key} light`, theme, false], [`${key} dark`, theme, true]] as const);
const root = document.documentElement;
const file = JSON.stringify({ ...THEMES.ink, name: "Ours", picture: "valley" });

describe("the colours of a theme", () => {
  it.each(looks)("can be read in %s", (_name, theme, dark) => {
    const all = dress(theme, dark);
    for (const where of [all.page, all.frame, all.lit]) {
      const of = (name: string) => where[`--color-${name}`];
      const against = (a: string, b: string) => contrast(of(a), of(b));
      expect(against("foreground", "background")).toBeGreaterThan(7);
      for (const ground of ["background", "muted"]) {
        for (const text of ["muted-foreground", "primary", "ok", "warning", "destructive"]) expect(against(text, ground), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(against("primary-foreground", "primary")).toBeGreaterThanOrEqual(4.5);
      // Lines and shapes need less.
      expect(against("flow", "background")).toBeGreaterThanOrEqual(3);
      expect(against("border-strong", "background")).toBeGreaterThanOrEqual(3);
    }
    const { page } = all;
    expect(contrast(page["--color-sign-foreground"], page["--color-sign"])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(page["--color-foreground"], page["--color-ask"])).toBeGreaterThanOrEqual(4.5);
  });

  it("are those of Flow in the styles, for the first moment", () => {
    const styles = readFileSync("src/assets/styles/index.css", "utf8");
    for (const [name, value] of Object.entries(dress(THEMES.flow, false).page)) {
      if (name.startsWith("--color") || name.startsWith("--radius")) expect(styles).toContain(`${name}: ${value};`);
    }
  });
});

describe("a theme file", () => {
  it("gives a theme, and only what a theme has", () => {
    expect(readTheme(file)).toEqual({ ...THEMES.ink, name: "Ours", picture: "valley" });
    expect(readTheme(JSON.stringify({ ...THEMES.flow, more: "}body{display:none", light: { ...THEMES.flow.light, more: 1 } }))).toEqual(THEMES.flow);
  });

  it.each([
    ["not a theme", "This is not a theme file."],
    ["null", "This is not a theme file."],
    [JSON.stringify({ ...THEMES.flow, name: " " }), "The theme has no name."],
    [JSON.stringify({ ...THEMES.flow, picture: "constructor" }), "Its “picture” must be none, hills, valley."],
    [JSON.stringify({ ...THEMES.flow, corner: 40 }), "Its “corner” must be a number from 0 to 18."],
    [JSON.stringify({ ...THEMES.flow, dark: { ...THEMES.flow.dark, ink: "red;}*{display:none" } }), "Its “ink” in “dark” must be a colour like #1f7fa6."],
  ])("that is wrong says why: %s", (text, why) => expect(readTheme(text)).toBe(why));
});

describe("choosing a theme", () => {
  beforeEach(async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
    useLook.setState({ chosen: "flow", own: {}, tone: "light", draft: null });
    render(<ThemeProvider><Themes /></ThemeProvider>);
    act(showThemes);
    await screen.findByRole("radiogroup", { name: "Theme" });
  });
  afterEach(() => {
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
  });
  const worn = () => [root.getAttribute("data-theme"), root.getAttribute("data-picture")];
  const themes = () => within(screen.getByRole("radiogroup", { name: "Theme" })).getAllByRole("radio").map((one) => one.textContent);

  it("puts it on the whole page, light or dark, and keeps it for the next visit", () => {
    expect(worn()).toEqual(["light", "hills"]);
    fireEvent.click(screen.getByRole("radio", { name: "Valley" }));
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(worn()).toEqual(["dark", "valley"]);
    expect(document.getElementById("look")!.textContent).toContain(`--color-background:${THEMES.valley.dark.paper}`);
    const paint = JSON.parse(localStorage.getItem("atelier.paint")!);
    expect([paint.tone, paint.dark.picture, paint.dark.night]).toEqual(["dark", "valley", true]);
    expect(JSON.parse(localStorage.getItem("atelier.look")!).state).toEqual({ chosen: "valley", own: {}, tone: "dark" });
  });

  it("makes one of your own, which shows while you make it", () => {
    fireEvent.click(screen.getByRole("button", { name: "Make your own" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Ours" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Page, colour code" }), { target: { value: "#fff8e7" } });
    expect(document.getElementById("look")!.textContent).toContain("--color-background:#fff8e7");
    fireEvent.change(screen.getByRole("textbox", { name: "Text, colour code" }), { target: { value: "#ddccaa" } });
    expect(screen.getByRole("status").textContent).toContain("The text is hard to read");
    fireEvent.change(screen.getByRole("textbox", { name: "Text, colour code" }), { target: { value: "#201a10" } });
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save this theme" }));
    expect(themes()).toEqual(["Flow", "Valley", "Harbour", "Ink", "Ours"]);
    expect(screen.getByRole("radio", { name: "Ours" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(themes()).toEqual(["Flow", "Valley", "Harbour", "Ink"]);
    expect(document.getElementById("look")!.textContent).toContain("--color-background:#ffffff");
  });

  it("goes back to the old one when you do not save", () => {
    fireEvent.click(screen.getByRole("button", { name: "Make your own" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Picture" }), { target: { value: "valley" } });
    expect(worn()).toEqual(["light", "valley"]);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(worn()).toEqual(["light", "hills"]);
  });

  it("takes one from a file", async () => {
    fireEvent.change(screen.getByLabelText("Theme file"), { target: { files: [new File([file], "ours.json")] } });
    await waitFor(() => expect(themes()).toContain("Ours"));
    expect(worn()).toEqual(["light", "valley"]);
  });
});
