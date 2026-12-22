import { useEffect, useRef, useState, type ReactNode } from "react";
import { ExternalLink, FileText, Maximize2, RotateCw } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { act } from "./actions";
import { api, reason } from "./api";
import type { Attached, ShownItem } from "./types";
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

/** A file that came with a message. A click opens what can be read or played of it. */
export function AttachedFile({ file, className }: { file: Attached; className?: string }) {
  const [text, setText] = useState<string>();
  const look = "inline-flex min-w-0 items-center gap-1.5 text-left hover:text-foreground hover:underline pointer-coarse:min-h-11";
  const name = <><FileText className="size-3.5 shrink-0" /><span className="truncate">{file.name}</span></>;
  const kind = shownAs(file.name);
  if (kind && kind !== "page") return <a href={api.kept(file)} target="_blank" rel="noreferrer" className={cn(look, className)}>{name}</a>;
  const read = async () => {
    const found = await act(api.keptText(file));
    if (found) setText(found.text ?? (found.reason === "binary" ? "This is not a text file. The agent has it." : "It is too large to show here. The agent has it."));
  };
  return (
    <>
      <button type="button" onClick={() => void read()} className={cn(look, className)}>{name}</button>
      <Dialog open={text !== undefined} onOpenChange={(open) => !open && setText(undefined)}>
        <DialogContent aria-describedby={undefined} className="flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-1rem)] max-w-3xl flex-col gap-0 p-0 sm:max-w-3xl">
          <DialogTitle className="truncate px-3 py-2.5 pr-12 font-sans text-body">{file.name}</DialogTitle>
          <pre className="min-h-0 overflow-auto whitespace-pre-wrap break-words border-t border-border p-3 font-mono text-label">{text}</pre>
        </DialogContent>
      </Dialog>
    </>
  );
}

const SANDBOX = "allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox";

/** The address at which a page opens in a sandbox. It changes with each `stamp`. */
function usePreview(page: Parameters<typeof api.preview>[0], stamp: string) {
  const [address, setAddress] = useState("");
  const [error, setError] = useState("");
  const which = JSON.stringify(page);
  useEffect(() => {
    let active = true;
    api.preview(JSON.parse(which)).then(
      (found) => { if (active) { setAddress(found); setError(""); } },
      (caught) => active && setError(reason(caught)),
    );
    return () => { active = false; };
  }, [which, stamp]);
  return { address, error };
}

/** A page that an agent shows, as high as it wants to be, within reason. */
function ShownPage({ id, name, title }: Attached & { title: string }) {
  const { address, error } = usePreview({ kept: id, path: name }, "");
  const [height, setHeight] = useState(240);
  const [large, setLarge] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const hear = ({ source, data }: MessageEvent) => {
      if (source === frame.current?.contentWindow && data?.atelier === "height" && data.height > 0) setHeight(Math.min(Number(data.height), 720));
    };
    window.addEventListener("message", hear);
    return () => window.removeEventListener("message", hear);
  }, []);
  if (error) return <p role="alert" className="p-3 text-body text-destructive">{error}</p>;
  return (
    <div className="group/page relative">
      {address ? <iframe ref={frame} src={address} title={title} loading="lazy" style={{ height }} className="block w-full bg-white" sandbox={SANDBOX} />
        : <div style={{ height }} className="animate-pulse bg-muted" />}
      <div className="absolute right-2 top-2 flex rounded-sm border border-border bg-card opacity-0 shadow-lg transition-opacity focus-within:opacity-100 group-hover/page:opacity-100 pointer-coarse:opacity-90">
        <IconButton label="Show it large" onClick={() => setLarge(true)}><Maximize2 /></IconButton>
        {address && <NewTab href={address} />}
      </div>
      <Dialog open={large} onOpenChange={setLarge}>
        <DialogContent aria-describedby={undefined} className="flex h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] max-w-none flex-col gap-0 p-0 sm:h-[calc(100dvh-4rem)] sm:w-[calc(100vw-4rem)] sm:max-w-none">
          <DialogTitle className="truncate px-3 py-2.5 pr-12 font-sans text-body">{title}</DialogTitle>
          {large && <iframe src={address} title={title} className="min-h-0 w-full flex-1 bg-white" sandbox={SANDBOX} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** What an agent shows in the conversation. */
export function Showing({ item }: { item: ShownItem }) {
  return item.attached.map((file) => {
    const kind = shownAs(file.name);
    const src = api.kept(file);
    const title = item.text || file.name;
    return (
      <figure key={file.id} data-item={item.id} aria-label={title} className="my-4">
        {item.text && <figcaption className="mb-1.5 text-body text-muted-foreground">{item.text}</figcaption>}
        {kind === "page" ? <div className="overflow-hidden rounded-sm border border-border"><ShownPage {...file} title={title} /></div>
          : kind === "video" ? <video controls playsInline src={src} className="max-h-[70dvh] max-w-full rounded-sm border border-border" />
          : kind === "sound" ? <audio controls src={src} className="w-full" />
          : kind === "pdf" ? <a href={src} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-2 rounded-sm border border-border px-3 text-body text-primary hover:bg-muted"><FileText className="size-4" /> Open {file.name}</a>
          : <Picture src={src} alt={title} className="max-h-[70dvh]" />}
      </figure>
    );
  });
}

/** A web page from a folder, with its own styles and scripts, that can reach nothing else here. */
function Page({ space, path, stamp }: { space: string; path: string; stamp: string }) {
  const [round, setRound] = useState(0);
  const { address, error } = usePreview({ space, path }, `${stamp} ${round}`);
  if (error) return <p role="alert" className="p-6 text-body text-destructive">{error}</p>;
  return (
    <div className="relative h-full">
      {address && (
        <iframe key={address} src={address} title={path} className="size-full bg-white"
          sandbox={SANDBOX} />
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
