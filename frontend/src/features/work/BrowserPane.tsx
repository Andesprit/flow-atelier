import { useEffect, useState } from "react";
import { AppWindow, ExternalLink, RotateCw } from "lucide-react";
import { HERE } from "@/config/env";
import { open } from "./actions";
import { api, reason, type Site } from "./api";
import { IconButton } from "./ui";

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$|\?|#)/;

/** `3000`, `localhost:3000/a` and whole addresses all work. */
export function address(typed: string): string {
  const text = typed.trim();
  if (/^\d+(\/|$)/.test(text)) return `http://localhost:${text}`;
  return /^https?:\/\//.test(text) ? text : `http://${text}`;
}

/** Where this device finds a site. On a phone, localhost is the phone, so the computer gives it another address. */
export async function reach(url: string): Promise<string> {
  if (HERE) return url;
  const { port, pathname, search, hash } = new URL(url);
  const site = await api.openSite(Number(port || 80));
  const query = new URLSearchParams(search);
  query.set("atelier-site", site.key);
  return `http://${window.location.hostname}:${site.port}${pathname}?${query}${hash}`;
}

/** The site being built, next to the agent that builds it. Only sites on this computer. */
export function BrowserPane({ space, pane, url, focused }: { space: string; pane: string; url: string; focused: boolean }) {
  const [typed, setTyped] = useState(url);
  const [round, setRound] = useState(0);
  const [found, setFound] = useState<{ src?: string; error?: string }>({});
  useEffect(() => setTyped(url), [url]);
  const allowed = LOCAL.test(url);
  useEffect(() => {
    if (!allowed) return;
    let active = true;
    setFound({});
    reach(url).then((src) => active && setFound({ src }), (caught) => active && setFound({ error: reason(caught) }));
    return () => { active = false; };
  }, [url, allowed, round]);
  const away = allowed ? found.src : url;
  // A page that came through https cannot show one that did not.
  const apart = !HERE && window.location.protocol === "https:";
  return (
    <div className="flex h-full flex-col">
      <form className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-1.5 pointer-coarse:h-12"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed.trim()) open(space, { kind: "browser", ref: address(typed) }, { pane });
          setRound(round + 1);
        }}>
        <IconButton label="Reload" disabled={!allowed} onClick={() => setRound(round + 1)}><RotateCw /></IconButton>
        <input value={typed} autoFocus={focused && !url} onChange={(e) => setTyped(e.target.value)} aria-label="Address" placeholder="localhost:3000" spellCheck={false}
          autoCapitalize="off" autoCorrect="off" inputMode="url"
          className="h-7 min-w-0 flex-1 rounded-sm bg-muted px-2.5 font-mono text-label outline-none focus:outline-2 focus:outline-primary pointer-coarse:h-10" />
        <IconButton label="Open in a browser tab" disabled={!away} onClick={() => window.open(away, "_blank", "noopener,noreferrer")}><ExternalLink /></IconButton>
      </form>
      {found.error && allowed ? (
        <p role="alert" className="p-6 text-body text-destructive">{found.error}</p>
      ) : allowed && apart ? (
        <p className="p-6 text-body text-muted-foreground">Atelier is open here through https, and a browser does not show a plain http site inside it. Use the button above to open the site by itself.</p>
      ) : allowed ? (
        found.src && <iframe key={found.src + round} src={found.src} title={`Page at ${url}`} className="min-h-0 flex-1 bg-white"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads" />
      ) : url ? (
        <p className="p-6 text-body text-muted-foreground">Only sites that run on your computer open here. Use the button above for the others.</p>
      ) : (
        <Running onPick={(site) => open(space, { kind: "browser", ref: `http://localhost:${site.port}` }, { pane })} />
      )}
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
    </div>
  );
}
