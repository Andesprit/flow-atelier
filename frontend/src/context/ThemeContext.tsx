import { useLayoutEffect, type ReactNode } from "react";
import { startLook, useLook, useWorn } from "@/theme/look";

export function ThemeProvider({ children }: { children: ReactNode }) {
  // Before the first picture, or the page would change its colours in front of the person.
  useLayoutEffect(startLook, []);
  return children;
}

/** Whether the page is dark or light now, for what cannot take its colours from the styles. */
export function useTheme() {
  const { theme: worn, dark, night } = useWorn();
  return {
    theme: night ? "dark" as const : "light" as const,
    /** Which of the theme's two sets of colours is on. */
    dark,
    worn,
    toggle: () => useLook.setState({ tone: dark ? "light" : "dark" }),
  };
}
