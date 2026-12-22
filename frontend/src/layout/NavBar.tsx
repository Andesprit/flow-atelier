import { NavLink, useLocation } from "react-router-dom";
import { cn } from "@lib/cn";
import { ThemeToggle } from "./ThemeToggle";
import { NotifyToggle } from "./NotifyToggle";
import { ActiveWork } from "./ActiveWork";

const NAV = [
  { to: "/work", label: "workspace" },
  { to: "/dashboard", label: "dashboard" },
  { to: "/designer", label: "designer" },
  { to: "/kanban", label: "kanban" },
] as const;

export function TopBar() {
  const { pathname } = useLocation();
  const launcher = pathname === "/launch";
  return (
    <header
      data-testid="top-bar"
      className={cn(
        "z-sticky flex h-14 shrink-0 items-center gap-1 px-2 sm:gap-2 sm:px-4 lg:h-11",
        // The workspace needs the height for its panes, and on a phone it has a menu instead.
        pathname.startsWith("/work") && "max-lg:hidden",
      )}
    >
      {/* A phone has no room for the wordmark beside four 44px nav targets and
          the toggles. The launch page shows one target, so it keeps it. */}
      <NavLink
        to="/dashboard"
        aria-label="flow-atelier home"
        className={cn("mr-auto h-11 shrink-0 rounded-sm items-center whitespace-nowrap", launcher ? "flex" : "hidden sm:flex")}
      >
        <span className="font-display text-lg leading-none sm:text-xl">
          <span className="hidden sm:inline">flow-</span>
          <em className="text-primary italic">atelier</em>
        </span>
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
                "flex h-11 items-center rounded-sm px-2 text-label font-medium capitalize text-muted-foreground transition-colors hover:text-foreground sm:px-2.5 sm:text-body lg:h-7 pointer-coarse:h-11",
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
      <ThemeToggle />
    </header>
  );
}
