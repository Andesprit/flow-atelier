import {
  forwardRef, useEffect, useRef, useState,
  type ButtonHTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactNode,
} from "react";
import {
  Check, Circle, CircleAlert, CircleCheck, CircleStop, CircleX, LoaderCircle, SquareTerminal,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { useLayer } from "@/hooks/useLayer";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { isMac, keys } from "./keys";
import type { SessionState } from "./types";

export { isMac, keys };

/** Whether the person is writing somewhere, so that nothing may take the keys from them. */
export function isWriting(): boolean {
  const at = document.activeElement;
  return !!(at as HTMLTextAreaElement | null)?.value || !!at?.closest(".xterm, [contenteditable=true]");
}

/** True on a phone or tablet, where a finger does the work and the keyboard covers half of the screen. */
export const isTouch = () => window.matchMedia("(pointer: coarse)").matches;

/** Whether nothing has the focus, so that what just opened may take it. */
export const isFree = () => !isTouch() && document.activeElement === document.body;

/** Give the focus to the message box, the editor or the terminal in front. */
export const toFront = () =>
  document.querySelector<HTMLElement>("[data-front] :is([data-composer] textarea, .cm-content, .xterm textarea)")?.focus({ preventScroll: true });

/** The arrow keys go through the rows of a list, and open and close its folders. */
export function stepRows(event: KeyboardEvent<HTMLElement>) {
  const { key, currentTarget, target } = event;
  const all = [...currentTarget.querySelectorAll<HTMLElement>("[data-row]")];
  const at = all.indexOf(target as HTMLElement);
  if (at < 0 && target !== currentTarget) return;
  const open = all[at]?.closest("[aria-expanded]")?.getAttribute("aria-expanded");
  if (key === "ArrowDown") all[at + 1]?.focus();
  else if (key === "ArrowUp") all[at < 0 ? all.length - 1 : at - 1]?.focus();
  else if ((key === "ArrowRight" && open === "false") || (key === "ArrowLeft" && open === "true")) all[at].click();
  else return;
  event.preventDefault();
}

/** Put text in the clipboard. Over plain http, as on a phone in the same Wi-Fi, a browser has only the old way. */
export async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text).then(() => true, () => false);
  const box = document.createElement("textarea");
  box.value = text;
  box.readOnly = true;
  box.style.cssText = "position:fixed;top:0;opacity:0";
  const had = document.activeElement as HTMLElement | null;
  // Inside an open dialog, which keeps the focus to itself.
  (had?.closest("[role=dialog]") ?? document.body).append(box);
  box.focus({ preventScroll: true });
  box.select();
  const done = document.execCommand("copy");
  box.remove();
  had?.focus({ preventScroll: true });
  return done;
}

export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { label: string; shortcut?: string }
>(({ label, shortcut, className, children, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    aria-label={label}
    title={shortcut ? `${label} (${keys(shortcut)})` : label}
    className={cn(
      "inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40 aria-pressed:bg-muted aria-pressed:text-foreground pointer-coarse:size-10 [&_svg]:size-4",
      className,
    )}
    {...props}
  >
    {children}
  </button>
));
IconButton.displayName = "IconButton";

export const STATES: Record<SessionState, { label: string; icon: typeof Circle; tone: string }> = {
  working: { label: "Working", icon: LoaderCircle, tone: "text-flow animate-spin [animation-duration:1.6s]" },
  blocked: { label: "Needs you", icon: CircleAlert, tone: "text-warning [&>circle]:fill-current/20" },
  failed: { label: "Failed", icon: CircleX, tone: "text-destructive [&>circle]:fill-current/20" },
  done: { label: "Done", icon: CircleCheck, tone: "text-ok [&>circle]:fill-current/20" },
  idle: { label: "Idle", icon: Circle, tone: "text-muted-foreground/60" },
  ended: { label: "Ended", icon: Circle, tone: "text-muted-foreground/40" },
};

/** How a flow that nobody has to look at any more ended. */
const SEEN: Record<string, { label: string; icon: typeof Circle }> = {
  failed: { label: "Failed", icon: CircleX }, cancelled: { label: "Stopped", icon: CircleStop }, end_turn: { label: "Done", icon: CircleCheck },
};

const looks = (state: SessionState, ended?: string | null) => ({ ...STATES[state], ...(state === "idle" && SEEN[ended ?? ""]) });
/** The state of a flow in words. `ended` says how the last turn ended. */
export const labelOf = (state: SessionState, ended?: string | null) => looks(state, ended).label;

/** A state shown by shape as well as colour. */
export function StateIcon({ state, terminal, ended }: { state: SessionState; terminal?: boolean; ended?: string | null }) {
  const { label, icon, tone } = looks(state, ended);
  const Icon = terminal && (state === "idle" || state === "ended") ? SquareTerminal : icon;
  return <Icon role="img" aria-label={label} className={cn("size-3.5 shrink-0", tone)} />;
}

export interface MenuItem {
  label: string;
  hint?: string;
  icon?: ReactNode;
  shortcut?: string;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** The list stays open, to choose more than one. */
  stay?: boolean;
  onSelect: () => void;
}

/** The last click of the person, and the one before it. */
const clicks = [{ at: -Infinity, x: 0, y: 0 }, { at: -Infinity, x: 0, y: 0 }];
window.addEventListener("click", ({ isTrusted, clientX: x, clientY: y }) => {
  if (isTrusted) clicks.splice(0, 2, clicks[1], { at: performance.now(), x, y });
}, true);

/** Tells whether a click was meant for what stood there a moment before, such as the second of a double tap. */
export function useStray(): () => boolean {
  const born = useRef(0);
  useEffect(() => { born.current = performance.now(); }, []);
  return () => {
    const [before, now] = clicks;
    return before.at < born.current && now.at - before.at < 700 && Math.hypot(now.x - before.x, now.y - before.y) < 60;
  };
}

/** Lets a right click on a row open the row's own menu. */
export function openMenu(event: MouseEvent<HTMLElement>) {
  // What the menu itself holds is not in the row, though its clicks come by here.
  if (!event.currentTarget.contains(event.target as Node)) return;
  const button = event.currentTarget.querySelector<HTMLElement>("[aria-haspopup=dialog]");
  if (!button) return;
  event.preventDefault();
  button.click();
}

/** A button that opens a list of choices. Long lists get a filter box. */
export function Menu({
  items, children, label, align = "start", side, heading, className, onOpen,
}: {
  items: (MenuItem | null)[];
  /** The button that opens it. */
  children: ReactNode;
  label: string;
  align?: "start" | "end";
  side?: "top" | "bottom" | "left";
  heading?: string;
  className?: string;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement | null>(null);
  const [more, setMore] = useState(false);
  const look = (at: HTMLElement | null) => { if (at) setMore(at.scrollHeight - at.scrollTop - at.clientHeight > 8); };
  const long = items.length > (isTouch() ? 20 : 14);
  const shown = items.filter(
    (item) => !query || `${item?.label} ${item?.hint ?? ""}`.toLowerCase().includes(query.toLowerCase()),
  );

  function move(event: KeyboardEvent) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const all = [...(list.current?.querySelectorAll<HTMLElement>("button:enabled") ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    all[(at + step + all.length) % all.length]?.focus();
  }

  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); setQuery(""); if (next) onOpen?.(); }}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        align={align}
        side={side}
        aria-label={label}
        onKeyDown={move}
        onCloseAutoFocus={(event) => {
          // What the choice opened may have taken the focus already.
          if (document.activeElement && document.activeElement !== document.body) event.preventDefault();
        }}
        className={cn("flex max-h-[min(38rem,var(--radix-popover-content-available-height))] w-64 flex-col p-1", className)}
      >
        {long && (
          <input
            autoFocus={!isTouch()}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              const first = shown.find((item) => item && !item.disabled);
              if (first) { setOpen(false); first.onSelect(); }
            }}
            placeholder="Filter"
            aria-label={`Filter ${label.toLowerCase()}`}
            className="mb-1 h-8 shrink-0 rounded-sm bg-muted px-2 text-body outline-none"
          />
        )}
        {heading && <p className="px-2 pb-1 pt-1.5 text-label text-muted-foreground">{heading}</p>}
        {/* The end fades while there is more below it. */}
        <div ref={(at) => { list.current = at; requestAnimationFrame(() => look(at)); }} onScroll={(e) => look(e.currentTarget)}
          className={cn("min-h-0 overflow-y-auto", more && "[mask-image:linear-gradient(to_bottom,black_calc(100%-2.5rem),transparent)]")}>
          {shown.map((item, index) =>
            item === null ? (
              !query && <div key={index} role="separator" className="my-1 h-px bg-border" />
            ) : (
              <button
                key={index}
                type="button"
                disabled={item.disabled}
                aria-pressed={item.checked}
                data-stay={item.stay}
                onClick={() => { if (!item.stay) setOpen(false); item.onSelect(); }}
                className={cn(
                  "flex min-h-8 w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-body outline-none hover:bg-muted focus-visible:bg-muted disabled:opacity-40 pointer-coarse:min-h-11 [&_svg]:size-3.5 [&_svg]:shrink-0",
                  item.danger && "text-destructive",
                )}
              >
                <span className={cn("contents", !item.danger && "text-muted-foreground")}>{item.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{item.label}</span>
                  {item.hint && (
                    <span className="line-clamp-3 text-label text-muted-foreground">{item.hint}</span>
                  )}
                </span>
                {item.shortcut && (
                  <kbd className="text-micro text-muted-foreground pointer-coarse:hidden">{keys(item.shortcut)}</kbd>
                )}
                {item.checked && <Check className="text-primary" />}
              </button>
            ),
          )}
          {shown.length === 0 && (
            <p className="px-2 py-2 text-body text-muted-foreground">Nothing matches.</p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** A name edited in place: Enter or leaving saves, Escape gives up. */
export function RenameBox({ value, label, onDone }: {
  value: string;
  label: string;
  onDone: (name: string | null) => void;
}) {
  const box = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    const dot = value.lastIndexOf(".");
    box.current?.focus();
    box.current?.setSelectionRange(value.lastIndexOf("/") + 1, dot > 0 ? dot : value.length);
  }, [value]);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name && name.trim() !== value ? name.trim() : null);
  };
  useLayer(true, () => finish(null));
  return (
    <input
      ref={box}
      defaultValue={value}
      aria-label={label}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => finish(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(e.currentTarget.value);
        if (e.key === "Escape") finish(null);
      }}
      className="h-6 min-w-0 flex-1 rounded-sm border border-primary bg-background px-1 text-body outline-none"
    />
  );
}

/** The green and red line counts of a change. */
export function Counts({ added, removed, className }: {
  added: number | null;
  removed: number | null;
  className?: string;
}) {
  if (added === null && removed === null) return null;
  return (
    <span className={cn("shrink-0 font-mono text-micro tabular-nums", className)}>
      {!!added && <span className="text-ok">+{added}</span>}
      {!!added && !!removed && " "}
      {!!removed && <span className="text-destructive">−{removed}</span>}
    </span>
  );
}

export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1) || path;
export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

export function ago(seconds: number): string {
  const passed = Math.max(0, Date.now() / 1000 - seconds);
  if (passed < 60) return "now";
  if (passed < 3600) return `${Math.floor(passed / 60)}m`;
  if (passed < 86400) return `${Math.floor(passed / 3600)}h`;
  return `${Math.floor(passed / 86400)}d`;
}

/** How long something has gone on, so a quiet one does not look stuck. */
export function Clock({ since, label = "" }: { since?: number | null; label?: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor(now / 1000 - (since ?? now / 1000)));
  return <span className="tabular-nums">{label}{seconds > 2 && ` ${took(seconds)}`}</span>;
}

export function took(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${Math.round(seconds % 60)}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
