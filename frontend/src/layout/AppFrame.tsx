import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { cn } from "@/lib/cn";
import { Themes } from "@/theme/ThemesButton";
import { TopBar } from "./NavBar";

/** The page lies on a frame that holds the way to the others. The workspace has its list of flows on it too. */
export function AppFrame({ children }: { children: ReactNode }) {
  const own = useLocation().pathname.startsWith("/work");
  return (
    <div className="flex h-[var(--visible-height,100dvh)] flex-col overflow-hidden bg-frame text-foreground">
      <TopBar />
      <main className={cn("min-h-0 flex-1 overflow-y-auto", !own && "bg-background lg:mx-2.5 lg:mb-2.5 lg:rounded-lg lg:shadow-md")}>{children}</main>
      <Themes />
    </div>
  );
}
