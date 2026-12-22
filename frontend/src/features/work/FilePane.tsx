import { useCallback, useEffect, useRef, useState } from "react";
import type { EditorView } from "@codemirror/view";
import { Eye, Locate, MessageSquarePlus, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/services/client";
import { tellAgent } from "./actions";
import { api, reason, type FileText } from "./api";
import { filesChanged, useData } from "./data";
import { followAt, goToLine, makeEditor } from "./editor";
import { Markdown } from "./Markdown";
import { follow } from "./Places";
import { Shown, shownAs } from "./Shown";
import { IconButton, isTouch } from "./ui";

const MARKDOWN = /\.(md|mdx|markdown)$/i;
const bar = "flex h-9 shrink-0 items-center gap-1 border-b border-border pl-3 pr-1 pointer-coarse:h-12";

/** A file's text as the editor holds it, and what it takes to write it back unchanged. */
interface Saved { text: string; digest: string | null; crlf: boolean }

/** The editor ends every line in one letter. A file that uses two throughout gets them back on saving. */
export function readText(text: string): { text: string; crlf: boolean } {
  const plain = text.replaceAll("\r\n", "\n");
  const crlf = plain !== text && !plain.includes("\r") && text.replaceAll("\r\n", "").indexOf("\n") < 0;
  return crlf ? { text: plain, crlf } : { text, crlf };
}

/** Files with text that is not saved yet, kept when their tab is put away. Closing one asks first. */
export const unsaved = new Map<string, { text: string; saved: Saved }>();
window.addEventListener("beforeunload", (event) => { if (unsaved.size) event.preventDefault(); });

export default function FilePane({ space, path, line, stamp, visible }: {
  space: string; path: string; line?: number; stamp?: number; visible: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const key = `${space}\n${path}`;
  const [kept] = useState(() => unsaved.get(key));
  const saved = useRef<Saved>(kept?.saved ?? { text: "", digest: null, crlf: false });
  const [file, setFile] = useState<FileText | undefined>(kept && { text: kept.text, digest: null, size: 0, reason: null });
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(!!kept);
  const [conflict, setConflict] = useState(false);
  // On a phone a file is opened to be read.
  const [preview, setPreview] = useState(() => isTouch() && !line && (!!shownAs(path) || MARKDOWN.test(path)));
  const changed = useData((s) => s.stamp);

  /** Compare the text in the editor with the saved one. */
  const mark = useCallback((now: string) => {
    const same = now === saved.current.text;
    setDirty(!same);
    if (same) unsaved.delete(key);
    else unsaved.set(key, { text: now, saved: saved.current });
  }, [key]);

  const save = useCallback(async (over = false) => {
    const text = view.current?.state.doc.toString();
    if (text === undefined) return;
    try {
      const { crlf } = saved.current;
      let { digest } = saved.current;
      // A file that is gone from the disk is written as a new one.
      if (over) digest = await api.file(space, path).then((read) => read.digest, () => null);
      const done = await api.saveFile(space, path, crlf ? text.replaceAll("\n", "\r\n") : text, digest);
      saved.current = { text, digest: done.digest, crlf };
      setConflict(false);
      setError("");
      // The tab may be put away by now, or hold newer words.
      mark(view.current?.state.doc.toString() ?? unsaved.get(key)?.text ?? text);
      filesChanged();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) setConflict(true);
      else toast.error(reason(caught));
    }
  }, [space, path, key, mark]);

  // Read the file, and again when something may have changed it.
  useEffect(() => {
    if (!visible) return;
    let active = true;
    api.file(space, path).then((read) => {
      if (!active) return;
      setError("");
      if (read.digest === saved.current.digest && view.current) return;
      const now = view.current?.state.doc.toString();
      if (now !== undefined && now !== saved.current.text) return setConflict(true);
      saved.current = { ...readText(read.text ?? ""), digest: read.digest };
      if (view.current && read.text !== null) {
        const top = view.current.scrollDOM.scrollTop;
        view.current.dispatch({ changes: { from: 0, to: view.current.state.doc.length, insert: saved.current.text } });
        view.current.scrollDOM.scrollTop = top;
        mark(saved.current.text);
      }
      setFile(read);
    }, (caught) => active && setError(reason(caught)));
    return () => { active = false; };
  }, [space, path, visible, changed, mark]);

  const readable = file?.text !== null && file !== undefined;
  useEffect(() => {
    if (!readable || !host.current) return;
    const editor = makeEditor({
      parent: host.current, text: unsaved.get(key)?.text ?? saved.current.text, path,
      onChange: (now) => mark(now.state.doc.toString()),
      onSave: () => void save(),
      onFollow: (word, at) => void follow(space, word, path, at),
    });
    view.current = editor;
    return () => { editor.destroy(); view.current = null; };
  }, [readable, space, path, key, save, mark]);
  useEffect(() => {
    if (readable && line && view.current) {
      goToLine(view.current, line);
      view.current.focus();
    }
  }, [readable, line, stamp]);

  const ask = () => {
    const state = view.current?.state;
    if (!state) return;
    const { from, to } = state.selection.main;
    const first = state.doc.lineAt(from).number;
    const last = state.doc.lineAt(to).number;
    void tellAgent(space, from === to ? `@${path} ` : `@${path} lines ${first} to ${last}:\n\`\`\`\n${state.sliceDoc(from, to)}\n\`\`\`\n`);
  };

  const kind = shownAs(path);
  const version = String(file?.digest ?? file?.size);
  if (error && !file) return <p role="alert" className="p-6 text-body text-destructive">{error}</p>;
  if (!file) return <p role="status" className="p-6 text-body text-muted-foreground">Opening {path}…</p>;
  if (file.text === null && kind) {
    return (
      <div className="flex h-full flex-col">
        <div className={bar}>
          <p className="min-w-0 flex-1 truncate font-mono text-label text-muted-foreground" title={path}>{path}</p>
          <IconButton label="Ask the agent about this file" onClick={() => void tellAgent(space, `@${path} `)}><MessageSquarePlus /></IconButton>
        </div>
        <div className="min-h-0 flex-1"><Shown space={space} path={path} stamp={version} /></div>
      </div>
    );
  }
  if (file.text === null) {
    return (
      <p className="p-6 text-body text-muted-foreground">
        {file.reason === "too_large" ? `This file is too large to open here (${(file.size / 1e6).toFixed(1)} MB).` : "This is not a text file."}
      </p>
    );
  }
  return (
    <div className="flex h-full flex-col">
      <div className={bar}>
        <p className="min-w-0 flex-1 truncate font-mono text-label text-muted-foreground" title={path}>
          {path}{dirty && <span className="text-primary"> · not saved</span>}
        </p>
        {(kind || MARKDOWN.test(path)) && (
          <IconButton label="Preview" aria-pressed={preview} onClick={() => setPreview(!preview)}><Eye /></IconButton>
        )}
        <IconButton label="Where is this name defined?" shortcut="F12" disabled={preview} onClick={() => {
          const editor = view.current;
          if (editor && !followAt(editor, editor.state.selection.main.head, (word, at) => void follow(space, word, path, at))) toast("Put the cursor in a name first");
        }}><Locate /></IconButton>
        <IconButton label="Ask the agent about the selected lines" onClick={ask}><MessageSquarePlus /></IconButton>
        <IconButton label="Save" shortcut="Mod+S" disabled={!dirty} onClick={() => void save()}><Save /></IconButton>
      </div>
      {error && !conflict && (
        <p role="alert" className="shrink-0 border-b border-warning bg-card px-3 py-2 text-body">{error}</p>
      )}
      {conflict && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-warning bg-card px-3 py-2 text-body">
          <span className="min-w-48 flex-1">This file also changed on disk, maybe by an agent.</span>
          <Button type="button" size="sm" variant="outline" onClick={() => {
            void api.file(space, path).then((read) => {
              saved.current = { ...readText(read.text ?? ""), digest: read.digest };
              view.current?.dispatch({ changes: { from: 0, to: view.current.state.doc.length, insert: saved.current.text } });
              setConflict(false);
              mark(saved.current.text);
            }, (caught) => toast.error(reason(caught)));
          }}>Use the one on disk</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => void save(true)}>Keep mine</Button>
        </div>
      )}
      {preview && kind && (
        <div className="min-h-0 flex-1">
          {/* It shows the file on the disk, so words that are not saved yet are not in it. */}
          <Shown space={space} path={path} stamp={version} />
        </div>
      )}
      {preview && !kind && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl p-6 text-sm leading-relaxed">
            <Markdown text={view.current?.state.doc.toString() ?? file.text} space={space} />
          </div>
        </div>
      )}
      <div ref={host} hidden={preview} className="min-h-0 flex-1 overflow-hidden" />
    </div>
  );
}
