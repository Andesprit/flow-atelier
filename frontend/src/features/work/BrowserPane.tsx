import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AppWindow, CircleAlert, ExternalLink, MessageSquarePlus, Monitor, MousePointerClick, RotateCw, Smartphone, Tablet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { HERE } from "@/config/env";
import { cn } from "@/lib/cn";
import { act, open, tellAgent } from "./actions";
import { api, reason, type Site } from "./api";
import { PointedAt, type Pointed } from "./Point";
import { IconButton, isTouch, Menu } from "./ui";

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$|\?|#)/;

/** `3000`, `localhost:3000/a` and whole addresses all work. */
export function address(typed: string): string {
  const text = typed.trim();
  if (/^\d+(\/|$)/.test(text)) return `http://localhost:${text}`;
  return /^https?:\/\//.test(text) ? text : `http://${text}`;
}

/**
 * Where this device finds a site. On a phone, localhost is the phone, so the computer gives it another address.
 * With `ways` to point at it, the computer uses such an address too.
 */
export async function reach(url: string, ways = false): Promise<string> {
  if (HERE && !ways) return url;
  const { port, pathname, search, hash } = new URL(url);
  const site = await api.openSite(Number(port || 80));
  const query = new URLSearchParams(search);
  query.set("atelier-site", site.key);
  return `http://${window.location.hostname}:${site.port}${pathname}?${query}${hash}`;
}

const SIZES = [
  { name: "As wide as the pane", icon: <Monitor /> },
  { name: "Phone", icon: <Smartphone />, size: [390, 844] },
  { name: "Tablet", icon: <Tablet />, size: [820, 1180] },
];

/** The site being built, next to the agent that builds it. Only sites on this computer. */
export function BrowserPane({ space, pane, url, focused }: { space: string; pane: string; url: string; focused: boolean }) {
  const [typed, setTyped] = useState(url);
  const [round, setRound] = useState(0);
  const [found, setFound] = useState<{ src?: string; error?: string }>({});
  const [size, setSize] = useState(0);
  const allowed = LOCAL.test(url);
  // A page that has our ways tells where it is and what goes wrong in it, and can be pointed at.
  const [ways, setWays] = useState(!HERE);
  const [pointing, setPointing] = useState(false);
  const [picked, setPicked] = useState<Pointed | null>(null);
  const [wrong, setWrong] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const site = allowed ? new URL(url).origin : "";
  /** Where the person went in the page since it was opened. */
  const at = useRef(url);
  useEffect(() => { setTyped(url); at.current = url; }, [url]);
  useEffect(() => {
    if (!allowed) return;
    let active = true;
    setFound({});
    setReady(false);
    setLoaded(false);
    setWrong([]);
    setPicked(null);
    reach(at.current, ways).then((src) => active && setFound({ src }), (caught) => active && setFound({ error: reason(caught) }));
    return () => { active = false; };
  }, [url, allowed, round, ways]);

  const { src } = found;
  const tell = useCallback((said: { atelier: string; on?: boolean }) => {
    if (src) frame.current?.contentWindow?.postMessage(said, new URL(src).origin);
  }, [src]);
  useEffect(() => {
    if (!ways) return;
    const hear = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || typeof event.data?.atelier !== "string") return;
      const said = event.data;
      setReady(true);
      if (said.atelier === "place") {
        at.current = site + said.path;
        setTyped(at.current);
      }
      if (said.atelier === "wrong") {
        const text = String(said.text).replaceAll(event.origin, site);
        setWrong((before) => (before.includes(text) ? before : [...before, text].slice(-30)));
      }
      if (said.atelier === "picked") setPicked(said.what);
      if (said.atelier === "stopped") setPointing(false);
    };
    window.addEventListener("message", hear);
    return () => window.removeEventListener("message", hear);
  }, [ways, site]);
  useEffect(() => { if (ready) tell({ atelier: "point", on: pointing }); }, [ready, pointing, tell]);
  const stop = () => { setPointing(false); setPicked(null); };

  const away = allowed ? src : url;
  // A page that came through https cannot show one that did not.
  const apart = !HERE && window.location.protocol === "https:";
  const [wide, high] = SIZES[size].size ?? [];
  return (
    <div className="flex h-full flex-col">
      <form className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-1.5 pointer-coarse:h-12"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed.trim()) { at.current = address(typed); open(space, { kind: "browser", ref: at.current }, { pane }); }
          setRound(round + 1);
        }}>
        <IconButton label="Reload" disabled={!allowed} onClick={() => setRound(round + 1)}><RotateCw /></IconButton>
        <input value={typed} autoFocus={focused && !url} onChange={(e) => setTyped(e.target.value)} aria-label="Address" placeholder="localhost:3000" spellCheck={false}
          autoCapitalize="off" autoCorrect="off" inputMode="url"
          className="h-7 min-w-0 flex-1 rounded-sm bg-muted px-2.5 font-mono text-label outline-none focus:outline-2 focus:outline-primary pointer-coarse:h-10" />
        {wrong.length > 0 && <Wrong wrong={wrong} site={at.current} space={space} />}
        <IconButton label="Point at something in the page" aria-pressed={pointing} disabled={!allowed || apart || !src}
          onClick={() => { if (pointing) return stop(); setWays(true); setPointing(true); }}><MousePointerClick /></IconButton>
        {!isTouch() && (
          <Menu label="Size of the page" align="end" items={SIZES.map(({ name, icon, size: s }, index) => ({
            label: name, hint: s?.join(" × "), icon, checked: size === index, onSelect: () => setSize(index),
          }))}>
            <IconButton label="Size of the page" disabled={!allowed}>{SIZES[size].icon}</IconButton>
          </Menu>
        )}
        <IconButton label="Open in a browser tab" disabled={!away} onClick={() => window.open(HERE && allowed ? at.current : away, "_blank", "noopener,noreferrer")}><ExternalLink /></IconButton>
      </form>
      {found.error && allowed ? (
        <p role="alert" className="p-6 text-body text-destructive">{found.error}</p>
      ) : allowed && apart ? (
        <p className="p-6 text-body text-muted-foreground">Atelier is open here through https, and a browser does not show a plain http site inside it. Use the button above to open the site by itself.</p>
      ) : allowed ? (
        <div className={cn("flex min-h-0 flex-1", wide && "overflow-auto bg-muted p-4")}>
          {src && <iframe ref={frame} key={src + round} src={src} title={`Page at ${url}`} style={{ width: wide, height: high }}
            className={cn("bg-white", wide ? "m-auto shrink-0 rounded-sm shadow-lg" : "min-w-0 flex-1")}
            // The page answers this when it has our ways, and then says all that came before.
            onLoad={() => { setLoaded(true); if (ways) tell({ atelier: "hello" }); }}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads" />}
        </div>
      ) : url ? (
        <p className="p-6 text-body text-muted-foreground">Only sites that run on your computer open here. Use the button above for the others.</p>
      ) : (
        <Running onPick={(site) => open(space, { kind: "browser", ref: `http://localhost:${site.port}` }, { pane })} />
      )}
      {picked ? (
        <PointedAt what={picked} site={site} space={space} onDone={() => setPicked(null)} onClose={stop} />
      ) : pointing && (
        <p role="status" className="shrink-0 border-t border-border bg-card px-3 py-2 text-label text-muted-foreground">
          {!ready ? (loaded ? "This page does not let Atelier in, so nothing in it can be pointed at." : "Opening the page…")
            : isTouch() ? "Tap what should change." : "Click what should change. Arrow up takes what is around it, and Escape stops."}
        </p>
      )}
    </div>
  );
}

/** What went wrong in the page, to give it to an agent. */
function Wrong({ wrong, site, space }: { wrong: string[]; site: string; space: string }) {
  const name = `${wrong.length} error${wrong.length === 1 ? "" : "s"} in the page`;
  return (
    <Popover>
      <PopoverTrigger className="inline-flex h-7 shrink-0 items-center gap-1 rounded-sm px-1.5 text-label text-destructive hover:bg-muted pointer-coarse:h-10" aria-label={name} title={name}>
        <CircleAlert className="size-3.5" /> {wrong.length}
      </PopoverTrigger>
      <PopoverContent align="end" aria-label={name} className="flex max-h-80 w-[min(28rem,calc(100vw-1rem))] flex-col gap-2 p-2">
        <ul className="min-h-0 overflow-y-auto">
          {wrong.map((text) => <li key={text} className="whitespace-pre-wrap break-words border-b border-border py-1.5 font-mono text-label last:border-0">{text}</li>)}
        </ul>
        <Button type="button" size="sm" className="shrink-0 self-end" onClick={() =>
          void tellAgent(space, `The page at ${site} has ${wrong.length === 1 ? "this error" : "these errors"}:\n\`\`\`\n${wrong.join("\n\n")}\n\`\`\`\n`)}>
          <MessageSquarePlus className="size-3.5" /> Give {wrong.length === 1 ? "it" : "them"} to the agent
        </Button>
      </PopoverContent>
    </Popover>
  );
}

/** The tool server with which agents open pages by themselves. */
export const AGENT_BROWSER = "npx @playwright/mcp@latest --headless --isolated";

/** Offers agents a browser of their own, as long as they have none. */
function GiveBrowser() {
  const [lacks, setLacks] = useState(false);
  useEffect(() => {
    api.tools().then(({ servers, found }) => setLacks(![...servers, ...found].some(({ name, about }) => /playwright|browser|chrome/i.test(name + about)))).catch(() => {});
  }, []);
  if (!lacks) return null;
  const give = async () => {
    if (!(await act(api.addTools(AGENT_BROWSER)))) return;
    setLacks(false);
    toast.success("Agents have a browser from their next message on", { description: "Turn it off again in the settings." });
  };
  return (
    <div className="mt-6 flex items-center gap-3 border-t border-border pt-4 text-body">
      <p className="min-w-0 flex-1">Let agents open pages too
        <span className="block text-label text-muted-foreground">They get a browser of their own, to click through what they build and look at it.</span>
      </p>
      <Button type="button" size="sm" variant="outline" onClick={() => void give()}>Turn on</Button>
    </div>
  );
}

/** The servers that an agent or a terminal started in the person's folders. */
function Running({ onPick }: { onPick: (site: Site) => void }) {
  const [sites, setSites] = useState<Site[]>();
  useEffect(() => {
    const look = () => api.sites().then(setSites, () => setSites((before) => before ?? []));
    void look();
    const again = setInterval(look, 4000);
    return () => clearInterval(again);
  }, []);
  return (
    <div className="mx-auto w-full max-w-md p-6">
      {sites?.map((site) => (
        <button key={site.port} type="button" onClick={() => onPick(site)}
          className="mb-2 flex min-h-11 w-full items-center gap-3 rounded-sm border border-border px-3 text-left text-body hover:bg-muted">
          <AppWindow className="size-4 shrink-0 text-primary" />
          <span className="font-mono">localhost:{site.port}</span>
          <span className="min-w-0 flex-1 truncate text-right text-label text-muted-foreground">
            {site.name} in {[site.space.split(/[\\/]/).pop(), site.folder].filter(Boolean).join("/")}
          </span>
        </button>
      ))}
      <p className="text-body text-muted-foreground">
        {sites?.length ? "Or type the address or the port of another one." : "Type the address or the port of a site that runs on your computer. Those that start in your folders show up here."}
      </p>
      <GiveBrowser />
    </div>
  );
}
