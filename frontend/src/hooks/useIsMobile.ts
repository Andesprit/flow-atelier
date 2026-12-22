import { useState, useEffect } from "react";

/** Matches a screen too narrow for panes beside each other. */
export const PHONE = "(max-width: 1023px)";

export function useIsMobile() {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia(PHONE).matches
      : false,
  );

  useEffect(() => {
    const mql = window.matchMedia(PHONE);
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);

  return isMobile;
}
