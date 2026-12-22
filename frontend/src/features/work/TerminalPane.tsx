import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { ArrowDown, ArrowUp, MessageSquarePlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTheme } from "@/context/ThemeContext";
import { open, openFile, openTerminal, tellAgent } from "./actions";
import { api } from "./api";
import { useData } from "./data";
import { socketUrl, useWork } from "./store";
import { IconButton, isMac, isTouch } from "./ui";

const ANSI = {
  dark: ["#3b3530", "#e5705a", "#8fbf7f", "#e0a850", "#7fa8d8", "#c493cf", "#74bdb5", "#d8d0c6",
    "#7d746a", "#f08d78", "#a8d597", "#f2c274", "#9dc0ea", "#d8aee2", "#92d5cd", "#f5efe7"],
  light: ["#2f2a26", "#a83a24", "#3f7034", "#8a5a00", "#2f5f9c", "#7f3f90", "#1f6f68", "#6d655d",
    "#5d554d", "#b84a33", "#4c8040", "#996800", "#3d6fae", "#8f4fa0", "#2c7f77", "#1d1916"],
};
const NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;

function themeOf(theme: "dark" | "light"): ITheme {
  const style = getComputedStyle(document.documentElement);
  const value = (name: string) => style.getPropertyValue(`--color-${name}`).trim();
  const colours = ANSI[theme];
  return {
    background: value("background"), foreground: value("foreground"),
    cursor: value("primary"), cursorAccent: value("background"),
    selectionBackground: theme === "dark" ? "#6b553c" : "#e6d3b8",
    ...Object.fromEntries(NAMES.flatMap((name, index) => [
      [name, colours[index]],
      [`bright${name[0].toUpperCase()}${name.slice(1)}`, colours[index + 8]],
    ])),
  };
}

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|\/|$)/;
const FILE = /(?:^|[\s"'(])((?:\.{0,2}\/)?[\w@.-]+(?:\/[\w@.+-]+)*\.\w{1,8})(?::(\d+))?/g;

export default function TerminalPane({ id, space, pane, focused }: {
  id: string; space: string; pane: string; focused: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const finder = useRef<SearchAddon | null>(null);
  const [state, setState] = useState<"open" | "lost" | "missing" | "ended">("open");
  const [code, setCode] = useState<number | null>(null);
  const [query, setQuery] = useState<string | null>(null);
  // On a phone: the next letter goes with Control.
  const control = useRef(false);
  const [held, setHeld] = useState(false);
  const [marked, setMarked] = useState(false);
  const hold = (on: boolean) => { control.current = on; setHeld(on); };
  const { theme } = useTheme();
  const title = useWork((s) => s.sessions.find((x) => x.id === id)?.title);

  useEffect(() => {
    const element = host.current!;
    const term = new Terminal({
      allowProposedApi: true, cursorBlink: true, scrollback: 20_000, fontSize: isTouch() ? 12 : 13, lineHeight: 1.25,
      fontFamily: '"JetBrains Mono", ui-monospace, Menlo, monospace',
      minimumContrastRatio: 4.5, macOptionClickForcesSelection: true, theme: themeOf(theme),
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(new WebLinksAddon((_event, uri) => {
      if (LOCAL.test(uri)) open(space, { kind: "browser", ref: uri.replace("0.0.0.0", "localhost") }, "row");
      else window.open(uri, "_blank", "noopener,noreferrer");
    }));
    // A file name in the output opens the file, when there is one.
    term.registerLinkProvider({
      provideLinks(row, give) {
        const line = term.buffer.active.getLine(row - 1)?.translateToString(true) ?? "";
        const known = new Set(useData.getState().files[space]?.files);
        give([...line.matchAll(FILE)].flatMap((match) => {
          const path = match[1].replace(/^\.\//, "").replace(`${space}/`, "");
          if (!known.has(path)) return [];
          const from = match.index + match[0].indexOf(match[1]);
          const text = match[2] ? `${match[1]}:${match[2]}` : match[1];
          return [{
            text,
            range: { start: { x: from + 1, y: row }, end: { x: from + text.length, y: row } },
            activate: () => openFile(space, path, match[2] ? Number(match[2]) : undefined),
          }];
        }));
      },
    });
    terminal.current = term;
    finder.current = search;

    let socket: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    let tries = 0;
    // Old output may hold a question from a program, which the terminal answers again. Until
    // that output is through, only what a person types is kept: every answer starts with Escape.
    let live = false;
    const typed: Uint8Array<ArrayBuffer>[] = [];
    const encoder = new TextEncoder();
    const resize = () => {
      if (!element.offsetWidth || !element.offsetHeight) return;
      fit.fit();
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ cols: term.cols, rows: term.rows }));
      }
    };
    const connect = () => {
      socket = new WebSocket(socketUrl(`/ws/terminals/${id}`));
      socket.binaryType = "arraybuffer";
      socket.onopen = () => {
        tries = 0;
        live = false;
        // The server sends everything again, so start from an empty screen.
        term.reset();
        setState("open");
        resize();
      };
      socket.onmessage = (event) => {
        if (typeof event.data === "string") {
          const message = JSON.parse(event.data) as { type: string; code: number };
          if (message.type === "live") {
            term.write("", () => {
              live = true;
              typed.splice(0).forEach(send);
            });
          }
          if (message.type === "ended") {
            setCode(message.code);
            setState("ended");
          }
        } else term.write(new Uint8Array(event.data as ArrayBuffer));
      };
      socket.onclose = (event) => {
        if (gone) return;
        if (event.code === 4404) return setState("missing");
        setState((was) => (was === "ended" ? was : "lost"));
        tries += 1;
        timer = setTimeout(connect, Math.min(400 * tries, 3000));
      };
    };
    const send = (data: Uint8Array<ArrayBuffer>) => {
      if (!live && data[0] !== 0x1b) typed.push(data);
      if (live && socket?.readyState === WebSocket.OPEN) socket.send(data);
    };
    term.onData((data) => {
      const letter = control.current && /^[a-z@[\\\]^_ ]$/i.test(data);
      if (control.current) hold(false);
      send(letter ? Uint8Array.of(data.toUpperCase().charCodeAt(0) & 0x1f) : encoder.encode(data));
    });
    term.onSelectionChange(() => setMarked(!!term.getSelection().trim()));
    term.onBinary((data) => send(Uint8Array.from(data, (letter) => letter.charCodeAt(0))));
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      const mod = isMac ? event.metaKey : event.ctrlKey && event.shiftKey;
      if (mod && event.code === "KeyF") {
        event.preventDefault();
        setQuery((was) => was ?? "");
        return false;
      }
      if (mod && event.code === "KeyK" && event.altKey) { term.clear(); return false; }
      // Agents read this as a new line rather than as "send".
      if (event.key === "Enter" && event.shiftKey) {
        event.preventDefault();
        send(encoder.encode("\x1b\r"));
        return false;
      }
      return true;
    });

    const unswipe = swipe(element, term);
    const watcher = new ResizeObserver(resize);
    // Cell sizes are measured once, so the font has to be there first.
    void document.fonts.load('13px "JetBrains Mono"').catch(() => {}).then(() => {
      if (gone) return;
      term.open(element);
      watcher.observe(element);
      connect();
      if (element.dataset.focused === "true") term.focus();
    });
    return () => {
      gone = true;
      clearTimeout(timer);
      unswipe();
      watcher.disconnect();
      socket?.close();
      term.dispose();
      terminal.current = null;
    };
  }, [id, space]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // After the theme's own colours are on the page.
    const frame = requestAnimationFrame(() => {
      if (terminal.current) terminal.current.options.theme = themeOf(theme);
    });
    return () => cancelAnimationFrame(frame);
  }, [theme]);
  useEffect(() => { if (focused && query === null) terminal.current?.focus(); }, [focused, query]);

  const again = () => void openTerminal(space, { pane });
  return (
    <div className="relative flex h-full flex-col bg-background">
      {query !== null && (
        <div className="absolute right-3 top-2 z-sticky flex items-center gap-0.5 rounded-sm border border-border bg-card p-1 shadow-lg">
          <input autoFocus value={query} placeholder="Find" aria-label="Find in terminal"
            onChange={(e) => { setQuery(e.target.value); finder.current?.findPrevious(e.target.value, { incremental: true }); }}
            onKeyDown={(e) => {
              if (e.key === "Enter") finder.current?.[e.shiftKey ? "findNext" : "findPrevious"](query);
              if (e.key === "Escape") setQuery(null);
            }}
            className="h-7 w-44 bg-transparent px-2 text-body outline-none" />
          <IconButton label="Find above" onClick={() => finder.current?.findPrevious(query)}><ArrowUp /></IconButton>
          <IconButton label="Find below" onClick={() => finder.current?.findNext(query)}><ArrowDown /></IconButton>
          <IconButton label="Close" onClick={() => setQuery(null)}><X /></IconButton>
        </div>
      )}
      {marked && (
        <Button type="button" size="sm" variant="outline" className="absolute bottom-3 right-4 z-sticky bg-card shadow-lg" onClick={() => {
          const text = terminal.current?.getSelection().trimEnd() ?? "";
          terminal.current?.clearSelection();
          void tellAgent(space, `From the terminal:\n\`\`\`\n${text}\n\`\`\`\n`);
        }}>
          <MessageSquarePlus className="size-3.5" /> Give this to the agent
        </Button>
      )}
      <div ref={host} data-focused={focused} aria-label={title ? `Terminal ${title}` : "Terminal"} className="min-h-0 flex-1 overflow-hidden py-1.5 pl-3" />
      {state === "open" && isTouch() && (
        <Keys held={held} onControl={() => hold(!held)} onKey={(key) => {
          const term = terminal.current;
          if (term) term.input(key.length === 1 && "ABCD".includes(key) ? `\x1b${term.modes.applicationCursorKeysMode ? "O" : "["}${key}` : key);
        }} />
      )}
      {state !== "open" && (
        <div role="status" className="flex shrink-0 items-center gap-3 border-t border-border bg-card px-3 py-2 text-body text-muted-foreground">
          <span className="flex-1">
            {state === "lost" && "The connection was lost. Trying again…"}
            {state === "missing" && "This terminal closed when the server stopped."}
            {state === "ended" && `The program ended${code ? ` with exit code ${code}` : ""}.`}
          </span>
          {state !== "lost" && (
            <Button type="button" size="sm" variant="outline"
              onClick={() => { if (state === "ended") void api.closeTerminal(id).catch(() => {}); again(); }}>
              New terminal
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** Let a finger move the output, as a wheel does. Returns how to end that. */
export function swipe(element: HTMLElement, term: Terminal): () => void {
  let at = 0;
  let then = 0;
  let speed = 0;
  let frame = 0;
  let rest = 0;
  let from = { x: 0, y: 0 };
  // A made-up wheel event does nothing in xterm, so this does what a wheel does to each program.
  const turn = (by: number) => {
    const screen = element.querySelector(".xterm-screen")?.getBoundingClientRect();
    const height = (screen?.height ?? 0) / term.rows || 16;
    rest += by / height;
    const lines = Math.trunc(rest);
    if (!lines) return;
    rest -= lines;
    if (term.modes.mouseTrackingMode !== "none") {
      // Where the finger went down, for a program with several parts.
      const cell = (spot: number, size: number, count: number) => Math.min(count, Math.max(1, Math.ceil(spot / (size / count)) || 1));
      const spot = `${cell(from.x - (screen?.left ?? 0), screen?.width ?? 0, term.cols)};${cell(from.y - (screen?.top ?? 0), screen?.height ?? 0, term.rows)}`;
      term.input(`\x1b[<${lines < 0 ? 64 : 65};${spot}M`.repeat(Math.abs(lines)), false);
    }
    else if (term.buffer.active.type === "normal") term.scrollLines(lines);
    else term.input(`\x1b${term.modes.applicationCursorKeysMode ? "O" : "["}${lines < 0 ? "A" : "B"}`.repeat(Math.abs(lines)), false);
  };
  const glide = () => {
    speed *= 0.95;
    if (Math.abs(speed) < 0.3) return;
    turn(speed);
    frame = requestAnimationFrame(glide);
  };
  const end = new AbortController();
  const on = (name: "touchstart" | "touchmove" | "touchend", hear: (event: TouchEvent) => void) =>
    element.addEventListener(name, hear, { signal: end.signal, passive: false });
  on("touchstart", (event) => {
    cancelAnimationFrame(frame);
    at = event.touches[0].clientY;
    from = { x: event.touches[0].clientX, y: at };
    then = event.timeStamp;
    speed = 0;
    rest = 0;
  });
  on("touchmove", (event) => {
    if (event.touches.length > 1) return;
    event.preventDefault();
    const by = at - event.touches[0].clientY;
    speed = by / Math.max(1, event.timeStamp - then) * 16;
    at -= by;
    then = event.timeStamp;
    if (by) turn(by);
  });
  on("touchend", (event) => { if (event.timeStamp - then < 60) frame = requestAnimationFrame(glide); });
  return () => { end.abort(); cancelAnimationFrame(frame); };
}

/** The keys a phone's keyboard does not have. A press keeps that keyboard open. */
function Keys({ held, onControl, onKey }: { held: boolean; onControl: () => void; onKey: (key: string) => void }) {
  const keys: [name: string, label: string, sends: string][] = [
    ["Esc", "Escape", "\x1b"], ["Tab", "Tab", "\t"], ["Ctrl", "Control, with the next letter", ""],
    ["↑", "Up", "A"], ["↓", "Down", "B"], ["←", "Left", "D"], ["→", "Right", "C"], ["^C", "Stop the program", "\x03"],
  ];
  return (
    <div role="toolbar" aria-label="Keys" className="flex shrink-0 overflow-x-auto border-t border-border bg-card pb-[var(--safe-bottom)] [scrollbar-width:none]">
      {keys.map(([name, label, sends]) => (
        <button key={name} type="button" aria-label={label} aria-pressed={sends ? undefined : held}
          onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}
          onClick={() => (sends ? onKey(sends) : onControl())}
          className="h-11 min-w-11 flex-1 px-2 font-mono text-body text-muted-foreground active:bg-muted aria-pressed:bg-muted aria-pressed:text-primary">{name}</button>
      ))}
    </div>
  );
}
