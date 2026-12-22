import { NavLink, useLocation } from "react-router-dom";
import { cn } from "@lib/cn";
import { Logo } from "@/components/Logo";
import { ThemesButton } from "@/theme/ThemesButton";
import { NotifyToggle } from "./NotifyToggle";
import { ActiveWork } from "./ActiveWork";

const NAV = [
  { to: "/work", label: "Workspace" },
  { to: "/dashboard", label: "Dashboard" },
  { to: "/designer", label: "Designer" },
  { to: "/kanban", label: "Kanban" },
] as const;

export function TopBar() {
  const { pathname } = useLocation();
  // The workspace has all of it in its list of flows.
  if (pathname.startsWith("/work")) return null;
  const launcher = pathname === "/launch";
  return (
    <header data-testid="top-bar" className="on-frame z-sticky flex h-14 shrink-0 items-center gap-1 bg-frame px-2 sm:gap-2 sm:px-4">
      {/* A phone has no room for the name beside four 44px nav targets and
          the toggles. The launch page shows one target, so it keeps it. */}
      <NavLink
        to="/dashboard"
        aria-label="Flow Atelier home"
        className={cn("mr-auto h-11 shrink-0 items-center gap-2.5 whitespace-nowrap rounded-sm", launcher ? "flex" : "hidden sm:flex")}
      >
        <Logo className="size-7" />
        <span className={cn("font-display text-panel font-semibold", !launcher && "max-md:hidden")}>Flow Atelier</span>
      </NavLink>

      {/* Before the nav so it stays on screen on a phone. */}
      <ActiveWork />

      <nav className="flex min-w-0 items-center gap-0.5 max-sm:mr-auto max-sm:overflow-x-auto max-sm:[scrollbar-width:none] sm:shrink-0" aria-label="primary">
        {NAV.map((n) => (
          <NavLink
            key={n.to}
            to={n.to}
            className={({ isActive }) =>
              cn(
                "flex h-11 items-center rounded-sm px-2 text-label font-medium text-muted-foreground transition-colors hover:text-foreground sm:px-3 sm:text-body lg:h-8 pointer-coarse:h-11",
                isActive && "bg-muted text-foreground",
                launcher && n.to !== "/dashboard" && "hidden sm:flex",
              )
            }
          >
            {n.label}
          </NavLink>
        ))}
      </nav>
      <NotifyToggle className={launcher ? "hidden sm:inline-flex" : undefined} />
      <ThemesButton />
    </header>
  );
}

/** The way from the list of flows to the other pages. */
export function PageLinks() {
  return (
    <nav aria-label="primary" className="flex min-w-0 flex-1 flex-wrap items-center">
      {NAV.slice(1).map(({ to, label }) => (
        <NavLink key={to} to={to} className="flex h-8 items-center rounded-sm px-1.5 text-body font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground pointer-coarse:h-11">{label}</NavLink>
      ))}
    </nav>
  );
}
