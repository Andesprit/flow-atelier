import { useEffect, useState } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { CircleDot, GitPullRequest } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { act, newChat, open, openFile, setDraft } from "./actions";
import { api, reason } from "./api";
import { loadSpaces, placeOf, useData } from "./data";
import type { Issue } from "./types";
import { isTouch } from "./ui";

const useAsked = create<{ space: string | null }>(() => ({ space: null }));
/** Show what is open on GitHub for a folder. */
export const showIssues = (space: string) => useAsked.setState({ space });

/** Start a flow about an issue or a pull request. One dialog serves the whole page. */
export function IssuesDialog() {
  const space = useAsked((s) => s.space);
  const close = () => useAsked.setState({ space: null });
  return (
    <Dialog open={!!space} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-w-2xl">{space && <Issues key={space} space={space} onClose={close} />}</DialogContent>
    </Dialog>
  );
}

const REVIEW = (one: Issue) => `Review pull request #${one.number}: ${one.title}

Read what it is for with \`gh pr view ${one.number} --comments\` and what it changes with \`gh pr diff ${one.number}\`. Look at the code around it here too. Tell me what is wrong, the worst first, each with its file and line and a way to fix it. Do not change files, and post nothing on GitHub.`;

function Issues({ space, onClose }: { space: string; onClose: () => void }) {
  const place = placeOf(useData((s) => s.spaces), space);
  const [found, setFound] = useState<Issue[]>();
  const [failed, setFailed] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(0);
  // A stranger's pull request that could run something as soon as an agent starts there.
  const [doubt, setDoubt] = useState<{ number: number; path: string; runs: string[] }>();
  useEffect(() => { api.issues(space).then(setFound, (error) => setFailed(reason(error))); }, [space]);

  const start = async (folder: string, text: string) => {
    const chat = await newChat(folder);
    if (!chat) return setBusy(0);
    if (text) setDraft(chat.id, { text });
    onClose();
    open(folder, { kind: "chat", ref: chat.id });
  };
  const workOn = async (one: Issue) => {
    setBusy(one.number);
    if (one.kind === "issue") return start(space, `Work on issue #${one.number}: ${one.title}`);
    const tree = await act(api.checkOut(space, one.number));
    if (!tree) return setBusy(0);
    await loadSpaces();
    if (tree.runs.length) {
      setBusy(0);
      return setDoubt({ number: one.number, ...tree });
    }
    if (tree.stranger) toast("It comes from somebody else's copy, so the commands that get a worktree ready did not run. You can start them with Run a command.", { duration: 10_000 });
    await start(tree.path, "");
  };
  const wanted = query.trim().toLowerCase().replace(/^#/, "");
  if (doubt) {
    const look = (path: string) => { onClose(); openFile(doubt.path, path); };
    return (
      <>
        <DialogHeader>
          <DialogTitle>Look at this first</DialogTitle>
          <DialogDescription>
            Pull request #{doubt.number} comes from somebody else, and it changes files that an agent can run without asking as soon as it starts. Read them before you start a flow with them.
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-[40vh] overflow-y-auto text-body">
          {doubt.runs.map((path) => (
            <li key={path}><button type="button" onClick={() => look(path)} className="min-h-9 break-all text-left text-primary hover:underline pointer-coarse:min-h-11">{path}</button></li>
          ))}
        </ul>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>Not now</Button>
          <Button type="button" variant="outline" disabled={!!busy} onClick={() => { setBusy(doubt.number); void start(doubt.path, ""); }}>Start a flow anyway</Button>
        </DialogFooter>
      </>
    );
  }
  const shown = found?.filter((one) => `${one.number} ${one.title}`.toLowerCase().includes(wanted));
  return (
    <>
      <DialogHeader>
        <DialogTitle>Issues and pull requests</DialogTitle>
        <DialogDescription>
          What is open on GitHub for {place?.space.name ?? "this folder"}. An issue starts a flow here. A pull request opens in its own worktree.
        </DialogDescription>
      </DialogHeader>
      {(found?.length ?? 0) > 8 && <Input value={query} onChange={(e) => setQuery(e.target.value)} autoFocus={!isTouch()} aria-label="Find one" placeholder="Find one" />}
      {!!shown?.length && (
        <ul className="-mx-2 max-h-[55vh] overflow-y-auto">
          {shown.map((one) => (
            <li key={`${one.kind} ${one.number}`} className="flex items-center gap-1 rounded-sm pr-1 hover:bg-muted">
              <button type="button" disabled={!!busy} onClick={() => void workOn(one)} title={one.title}
                className="flex min-h-9 min-w-0 flex-1 items-center gap-2.5 px-2 text-left text-body disabled:opacity-60 pointer-coarse:min-h-12">
                {one.kind === "pr" ? <GitPullRequest role="img" aria-label="Pull request" className="size-3.5 shrink-0 text-ok" /> : <CircleDot role="img" aria-label="Issue" className="size-3.5 shrink-0 text-muted-foreground" />}
                <span className="shrink-0 tabular-nums text-muted-foreground">#{one.number}</span>
                <span className="min-w-0 flex-1 truncate pointer-coarse:whitespace-normal pointer-coarse:line-clamp-2">{one.title}</span>
                {busy === one.number && <span className="shrink-0 text-label text-muted-foreground">Opening…</span>}
              </button>
              {one.kind === "pr" && (
                <Button type="button" size="sm" variant="ghost" disabled={!!busy} onClick={() => { setBusy(one.number); void start(space, REVIEW(one)); }}>Review</Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!shown?.length && (
        <p role="status" className={failed ? "whitespace-pre-wrap break-words text-body text-destructive" : "text-body text-muted-foreground"}>
          {failed || (!shown ? "Asking GitHub…" : wanted ? "Nothing matches." : "Nothing is open.")}
        </p>
      )}
    </>
  );
}
