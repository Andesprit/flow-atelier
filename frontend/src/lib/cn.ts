import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Without this, tailwind-merge reads our own sizes (`text-label`) as colors and
// drops them next to a real one (`text-primary`): the text falls back to 16px.
const twMerge = extendTailwindMerge({
  extend: {
    theme: { text: ["micro", "mini", "label", "body", "data", "read", "panel", "head"] },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
