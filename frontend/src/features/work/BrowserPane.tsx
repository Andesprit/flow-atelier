import { useEffect, useState } from "react";
import { ExternalLink, RotateCw } from "lucide-react";
import { open } from "./actions";
import { IconButton } from "./ui";

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$|\?|#)/;

/** `3000`, `localhost:3000/a` and whole addresses all work. */
export function address(typed: string): string {
  const text = typed.trim();
  if (/^\d+(\/|$)/.test(text)) return `http://localhost:${text}`;
  return /^https?:\/\//.test(text) ? text : `http://${text}`;
}

/** The site being built, next to the agent that builds it. Only sites on this computer. */
export function BrowserPane({ space, pane, url, focused }: { space: string; pane: string; url: string; focused: boolean }) {
  const [typed, setTyped] = useState(url);
  const [round, setRound] = useState(0);
  useEffect(() => setTyped(url), [url]);
  const allowed = LOCAL.test(url);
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
          className="h-7 min-w-0 flex-1 rounded-sm bg-muted px-2.5 font-mono text-label outline-none focus:outline-2 focus:outline-primary pointer-coarse:h-10" />
        <IconButton label="Open in a browser tab" disabled={!url} onClick={() => window.open(url, "_blank", "noopener,noreferrer")}><ExternalLink /></IconButton>
      </form>
      {allowed ? (
        <iframe key={`${url} ${round}`} src={url} title={`Page at ${url}`} className="min-h-0 flex-1 bg-white"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads" />
      ) : (
        <p className="p-6 text-body text-muted-foreground">
          {url ? "Only sites that run on this computer open here. Use the button above for the others." : "Type the address or the port of a site that runs on this computer."}
        </p>
      )}
    </div>
  );
}
