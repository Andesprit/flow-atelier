import { lazy, Suspense } from "react";
import { Palette } from "lucide-react";
import { create } from "zustand";
import { cn } from "@/lib/cn";

const Wardrobe = lazy(() => import("./Wardrobe"));
const useOpen = create<{ open: boolean }>(() => ({ open: false }));
export const showThemes = () => useOpen.setState({ open: true });

export function ThemesButton({ className }: { className?: string }) {
  return (
    <button type="button" onClick={showThemes} aria-label="Themes" title="Themes"
      className={cn("inline-flex size-11 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground lg:size-8 pointer-coarse:size-11", className)}>
      <Palette className="size-4" />
    </button>
  );
}

/** The panel where someone chooses how the app looks. One serves every page. */
export function Themes() {
  return useOpen((s) => s.open) && <Suspense fallback={null}><Wardrobe onClose={() => useOpen.setState({ open: false })} /></Suspense>;
}
