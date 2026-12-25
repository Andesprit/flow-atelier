import { useState, useEffect } from "react";

/** Matches a phone, a small tablet and a very narrow window. The variant `phone` in the styles is the same. */
export const PHONE = "(max-width: 767px), (max-width: 1023px) and (pointer: coarse)";
/** Matches a window with room for two columns, not for three. */
export const TIGHT = "(max-width: 1023px)";

export function useIsMobile(query = PHONE) {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia(query).matches
      : false,
  );

  useEffect(() => {
    const mql = window.matchMedia(query);
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, [query]);

  return isMobile;
}
