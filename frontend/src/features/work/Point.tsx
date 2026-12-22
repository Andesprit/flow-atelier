import { useEffect, useRef, useState } from "react";
import { FileCode2, SendHorizontal, TextCursorInput, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { act, addTo, chatFor, newChat, openNamed, showSession } from "./actions";
import { api } from "./api";
import { useWork } from "./store";
import { IconButton, isTouch } from "./ui";

/** Something a person pointed at in a page. The page itself tells this. */
export interface Pointed {
  selector: string;
  tag: string;
  text: string;
  html: string;
  /** The components around it, the nearest first, and the file of the nearest. */
  names: string[];
  file: string;
  path: string;
  size: [number, number];
  window: [number, number];
  style: Record<string, string>;
}

const nameOf = ({ names, tag, text }: Pointed) =>
  [names[0] ?? tag, text && `“${text.length > 40 ? `${text.slice(0, 40)}…` : text}”`].filter(Boolean).join(" ");

/** What an agent needs to find an element in the code. */
export function asText(what: Pointed, site: string, said: string): string {
  const { names, file, selector, html, size, window: [wide, high], style } = what;
  return [
    said.trim(),
    `About this element on ${site}${what.path} (window ${wide}×${high}):`,
    [
      `- Selector: \`${selector}\``,
      names.length && `- Component: ${names.map((name) => `\`${name}\``).join(" in ")}`,
      file && `- File: \`${file}\``,
      `- Size: ${size[0]}×${size[1]}, ${Object.entries(style).map(([name, value]) => `${name} ${value}`).join(", ")}`,
    ].filter(Boolean).join("\n"),
    `\`\`\`html\n${html.replace(/```/g, "` ` `")}\n\`\`\``,
  ].filter(Boolean).join("\n\n");
}

/** Say what should change in the element that was pointed at. */
export function PointedAt({ what, site, space, onDone, onClose }: {
  what: Pointed; site: string; space: string;
  /** It was said: the person may point at the next thing. */
  onDone: () => void;
  onClose: () => void;
}) {
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), [what]);
  // The flow that gets it, as long as nothing else is opened.
  const flow = useWork(() => chatFor(space)?.title);

  const give = async (now: boolean) => {
    if (busy) return;
    setBusy(true);
    const text = asText(what, site, said);
    const chat = chatFor(space) ?? (await newChat(space));
    const done = chat && (!now || (await act(api.sendMessage(chat.id, { text }).then(() => true))));
    setBusy(false);
    if (!chat || !done) return;
    if (!now) addTo(chat, text, null);
    toast(`${now ? "Sent to" : "Added to the message in"} “${chat.title}”`, { action: { label: "Show", onClick: () => showSession(chat) } });
    setSaid("");
    onDone();
  };
  return (
    <section aria-label="What you pointed at" className="shrink-0 border-t border-border bg-card p-2.5 pb-[calc(0.625rem+var(--safe-bottom,0px))]">
      <div className="mb-1.5 flex items-center gap-2 text-body">
        <span className="min-w-0 flex-1 truncate" title={what.selector}>{nameOf(what)}</span>
        {what.file && (
          <button type="button" onClick={() => { const [path, line] = what.file.split(/:(?=\d+$)/); openNamed(space, path, Number(line) || undefined); }}
            className="flex min-h-7 min-w-0 shrink items-center gap-1.5 rounded-sm px-1.5 text-label text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:min-h-10">
            <FileCode2 className="size-3.5 shrink-0" /><span className="truncate">{what.file.split("/").pop()}</span>
          </button>
        )}
        <IconButton label="Stop pointing" onClick={onClose}><X /></IconButton>
      </div>
      <textarea ref={box} value={said} rows={2} aria-label="What should change" placeholder="What should change here?"
        onChange={(e) => setSaid(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          if (e.key === "Enter" && !e.shiftKey && !isTouch() && !e.nativeEvent.isComposing && said.trim()) { e.preventDefault(); void give(true); }
        }}
        className="block w-full resize-none rounded-sm border border-border-strong bg-background px-2.5 py-1.5 text-sm outline-none focus-visible:border-primary pointer-coarse:text-base" />
      <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
        <span className="min-w-0 flex-1 basis-24 truncate max-lg:basis-full text-label text-muted-foreground">{flow ? `To “${flow}”` : "To a new flow"}</span>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void give(false)}><TextCursorInput className="size-3.5" /> Add to the message</Button>
        <Button type="button" size="sm" disabled={busy || !said.trim()} onClick={() => void give(true)}><SendHorizontal className="size-3.5" /> Send</Button>
      </div>
    </section>
  );
}
