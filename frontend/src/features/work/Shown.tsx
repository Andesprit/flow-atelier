import { useEffect, useState, type ReactNode } from "react";
import { ExternalLink, RotateCw } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { api, reason } from "./api";
import { IconButton } from "./ui";

const KINDS = {
  picture: /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i,
  video: /\.(mp4|m4v|mov|webm)$/i,
  sound: /\.(mp3|m4a|wav|ogg|flac)$/i,
  pdf: /\.pdf$/i,
  page: /\.html?$/i,
};
type Kind = keyof typeof KINDS;

/** What a browser can show of a file, apart from its text. */
export const shownAs = (path: string) => (Object.keys(KINDS) as Kind[]).find((kind) => KINDS[kind].test(path));

/** Installed on a phone, a new tab would take the place of the app, with no way back. */
const inApp = () => window.matchMedia("(display-mode: standalone)").matches;

function NewTab({ href }: { href: string }) {
  if (inApp()) return null;
  return (
    <a href={href} target="_blank" rel="noreferrer" aria-label="Open in a browser tab" title="Open in a browser tab"
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:size-10">
      <ExternalLink className="size-4" />
    </a>
  );
}

/** A picture in its place. A click shows it large. */
export function Picture({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [opened, setOpened] = useState(false);
  const [whole, setWhole] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (failed) return <span className="text-muted-foreground">[{alt}]</span>;
  return (
    <>
      <button type="button" onClick={() => setOpened(true)} title="Show it large" className="max-w-full rounded-sm align-top">
        <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} className={cn("max-w-full rounded-sm border border-border", className)} />
      </button>
      <Dialog open={opened} onOpenChange={(next) => { setOpened(next); setWhole(false); }}>
        <DialogContent aria-describedby={undefined} className="flex w-max max-w-[calc(100vw-1rem)] flex-col gap-0 p-0 sm:max-w-[calc(100vw-4rem)]">
          <DialogTitle className="truncate px-3 py-2.5 pr-12 font-sans text-body">{alt}</DialogTitle>
          <div className="min-h-0 overflow-auto">
            <img src={src} alt={alt} onClick={() => setWhole(!whole)}
              className={cn("mx-auto", whole ? "max-w-none cursor-zoom-out" : "max-h-[calc(100dvh-6rem)] max-w-full cursor-zoom-in object-contain")} />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** A web page from a folder, with its own styles and scripts, that can reach nothing else here. */
function Page({ space, path, stamp }: { space: string; path: string; stamp: string }) {
  const [address, setAddress] = useState("");
  const [error, setError] = useState("");
  const [round, setRound] = useState(0);
  useEffect(() => {
    let active = true;
    api.preview(space, path).then(
      (found) => { if (active) { setAddress(found); setError(""); } },
      (caught) => active && setError(reason(caught)),
    );
    return () => { active = false; };
  }, [space, path, stamp, round]);
  if (error) return <p role="alert" className="p-6 text-body text-destructive">{error}</p>;
  return (
    <div className="relative h-full">
      {address && (
        <iframe key={address} src={address} title={path} className="size-full bg-white"
          sandbox="allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox" />
      )}
      <div className="absolute bottom-3 right-3 flex rounded-sm border border-border bg-card shadow-lg">
        <IconButton label="Load the page again" onClick={() => setRound(round + 1)}><RotateCw /></IconButton>
        {address && <NewTab href={address} />}
      </div>
    </div>
  );
}

/** A file as a browser shows it. */
export function Shown({ space, path, stamp }: {
  space: string; path: string;
  /** Changes when the file does. */
  stamp: string;
}) {
  const kind = shownAs(path);
  const src = api.raw(space, path, stamp);
  const frame = (inside: ReactNode) => <div className="flex h-full items-center justify-center overflow-auto p-6">{inside}</div>;
  if (kind === "page") return <Page space={space} path={path} stamp={stamp} />;
  if (kind === "video") return frame(<video controls playsInline src={src} className="max-h-full max-w-full" />);
  if (kind === "sound") return frame(<audio controls src={src} className="w-full max-w-lg" />);
  if (kind === "pdf") {
    return (
      <div className="relative h-full">
        <iframe src={src} title={path} className="size-full bg-white" />
        <div className="absolute bottom-3 right-3 rounded-sm border border-border bg-card shadow-lg"><NewTab href={src} /></div>
      </div>
    );
  }
  return frame(<Picture src={src} alt={path} />);
}
