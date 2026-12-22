import { useEffect, useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp, GitBranch, GitPullRequest, Sparkles, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { act, addSpace, agentToUse, clearSent, discard, namesOf, open, setDraft, tellAgent, useDraft, usePrefs } from "./actions";
import { api, reason } from "./api";
import { BranchMenu, History } from "./Branches";
import { SCOPES, useChanges } from "./ChangesPane";
import { filesChanged } from "./data";
import { RequestStrip, useRequest } from "./Request";
import type { ChangedFile, Changes, Scope } from "./types";
import { Counts, fileName, folderOf, IconButton, Menu } from "./ui";

const TONES: Record<string, string> = {
  A: "text-ok", "?": "text-ok", D: "text-destructive", M: "text-warning", R: "text-primary", U: "text-destructive",
};

export function ChangesPanel({ space }: { space: string }) {
  const [repo, setRepo] = useState("");
  const [tab, setTab] = useState<Scope | "history">("uncommitted");
  const scope = tab === "history" ? "uncommitted" : tab;
  const state = useChanges(space, repo, scope);
  const [left, setLeft] = useState<Set<string>>(new Set());
  useEffect(() => { setRepo(""); setLeft(new Set()); }, [space]);

  const changes = state?.changes;
  if (state?.error && !changes) return <p role="alert" className="p-3 text-body text-destructive">{state.error}</p>;
  if (!changes) return <p role="status" className="p-3 text-body text-muted-foreground">Reading changes…</p>;
  if (changes.inside) {
    return (
      <div className="grid justify-items-start gap-3 p-3 text-body text-muted-foreground">
        <p>This folder is a part of the repository {fileName(changes.inside)}. Open all of it to see changes, undo what an agent did and work in worktrees.</p>
        <Button type="button" size="sm" variant="outline" onClick={() => void addSpace(changes.inside!)}><span className="normal-case">Open {fileName(changes.inside)}</span></Button>
      </div>
    );
  }
  if (!changes.repos.length) {
    return <p className="p-3 text-body text-muted-foreground">This folder is not a git repository, so there are no changes to show.</p>;
  }
  const show = (path?: string) => open(space, {
    kind: "changes", ref: changes.repo, scope, path, stamp: Date.now(),
  });
  const { files } = changes;
  const wanted = files.filter((file) => !left.has(file.path));

  return (
    <div className="flex h-full flex-col">
      {changes.repos.length > 1 && (
        <Menu label="Repository" heading="Repository" align="end" items={changes.repos.map((name) => ({
          label: name === "." ? "This folder" : name, checked: name === changes.repo,
          onSelect: () => { setRepo(name); setLeft(new Set()); },
        }))}>
          <button type="button" className="flex min-h-9 items-center gap-2 border-b border-border px-3 text-left text-body hover:bg-muted">
            <GitBranch className="size-3.5" /><span className="truncate">{changes.repo}</span>
          </button>
        </Menu>
      )}
      <div role="tablist" aria-label="Which changes" className="flex shrink-0 gap-1 border-b border-border p-1.5">
        {([...Object.keys(SCOPES), "history"] as const).map((name) => (
          <button key={name} type="button" role="tab" aria-selected={tab === name} onClick={() => setTab(name as typeof tab)}
            className="min-h-7 flex-auto whitespace-nowrap rounded-sm px-1.5 text-label text-muted-foreground hover:text-foreground aria-selected:bg-muted aria-selected:text-foreground pointer-coarse:min-h-10">
            {name === "history" ? "History" : SCOPES[name as Scope]}
          </button>
        ))}
      </div>
      {tab === "history" ? <History key={changes.repo} space={space} repo={changes.repo} branch={changes.branch?.name ?? ""} /> : <>
      {scope === "branch" && changes.base && (
        <p className="border-b border-border px-3 py-1.5 text-label text-muted-foreground">Compared with {changes.base}</p>
      )}
      <div className="flex min-h-9 shrink-0 items-center gap-2 px-3 text-body">
        {scope === "uncommitted" && files.length > 0 && (
          <input type="checkbox" aria-label="Commit every file" checked={!left.size}
            ref={(el) => { if (el) el.indeterminate = left.size > 0 && wanted.length > 0; }}
            onChange={() => setLeft(left.size ? new Set() : new Set(files.map((f) => f.path)))} className="accent-primary" />
        )}
        <span className="flex-1 text-muted-foreground">
          {files.length ? `${files.length} file${files.length === 1 ? "" : "s"}` : "Nothing has changed."}
        </span>
        {files.length > 0 && (
          <button type="button" onClick={() => show()} className="rounded-sm px-1.5 py-1 text-primary hover:bg-muted">Review all</button>
        )}
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {files.map((file) => (
          <li key={file.path} className="group/row flex items-center gap-2 rounded-sm pl-1.5 hover:bg-muted">
            {scope === "uncommitted" && (
              <input type="checkbox" aria-label={`Commit ${file.path}`} checked={!left.has(file.path)} className="accent-primary"
                onChange={() => setLeft((was) => {
                  const next = new Set(was);
                  if (!next.delete(file.path)) next.add(file.path);
                  return next;
                })} />
            )}
            <button type="button" data-row="" title={file.path} onClick={() => show(file.path)}
              className="flex min-h-7 min-w-0 flex-1 items-center gap-2 py-1 text-left text-body pointer-coarse:min-h-10">
              <span className={cn("shrink-0", file.status === "D" && "text-muted-foreground line-through")}>{fileName(file.path)}</span>
              <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">{folderOf(file.path)}</span>
              <Counts added={file.added} removed={file.removed} />
              <span className={cn("w-3 shrink-0 text-center font-mono text-micro", TONES[file.status])}>{file.status === "?" ? "N" : file.status}</span>
            </button>
            {scope === "uncommitted" && (
              <IconButton label={`Discard changes in ${file.path}`} onClick={() => void discard(space, changes.repo, file)}
                className="hidden size-6 group-focus-within/row:inline-flex group-hover/row:inline-flex pointer-coarse:inline-flex"><Undo2 /></IconButton>
            )}
          </li>
        ))}
      </ul>
      </>}
      <Commit key={`${space}\n${changes.repo}`} space={space} changes={changes} files={wanted} writes={tab === "uncommitted"} />
    </div>
  );
}

const NO_REMOTE = "no remote to push to";
const sync = "inline-flex shrink-0 items-center rounded-sm px-1.5 py-1 text-primary hover:bg-muted disabled:opacity-40 pointer-coarse:min-h-11";

function Commit({ space, changes, files, writes }: {
  space: string; changes: Changes; files: ChangedFile[];
  /** The list above is what a commit would hold. */
  writes: boolean;
}) {
  const { repo, branch } = changes;
  const id = `commit ${space} ${repo}`;
  const draft = useDraft(id);
  const message = draft.text;
  const [busy, setBusy] = useState("");
  const [asking, setAsking] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const { request, read: readRequest } = useRequest(space, repo, !!branch?.upstream);

  async function commit(push: boolean) {
    setBusy(push ? "push" : "commit");
    const done = await act(api.commit(space, repo, message.trim(), files.flatMap(namesOf), push));
    setBusy("");
    if (!done) return;
    clearSent(id, draft);
    filesChanged();
    if (done.pushError?.includes(NO_REMOTE)) setPublishing(true);
    else if (done.pushError) toast.error(`Committed, but not pushed. ${done.pushError}`);
    else toast.success(push ? `Committed and pushed to ${done.pushed}` : `Committed ${done.commit.slice(0, 7)}`);
    if (push) readRequest();
  }
  /** Ask the agent of the last chat for the words. */
  async function write() {
    setBusy("write");
    const done = await act((async () => {
      const harness = await agentToUse();
      return api.writeCommitMessage(space, repo, files.flatMap(namesOf), harness, Object.entries(usePrefs.getState().picked[harness] ?? {}));
    })());
    setBusy("");
    if (done) setDraft(id, { text: done.message });
  }
  async function pull() {
    setBusy("pull");
    if (await act(api.pull(space, repo).then(() => true))) { toast.success("Pulled the new commits"); filesChanged(); }
    setBusy("");
  }
  async function push() {
    setBusy("push");
    const done = await act(api.push(space, repo).catch((error) => {
      if (!reason(error).includes(NO_REMOTE)) throw error;
      setPublishing(true);
    }));
    setBusy("");
    if (done) { toast.success(`Pushed ${done.branch}`); filesChanged(); readRequest(); }
  }

  const ready = !!message.trim() && files.length > 0 && !busy;
  const toPush = branch?.name && (!branch.upstream || branch.ahead > 0);
  return (
    <div className="flex shrink-0 flex-col gap-2 border-t border-border p-2.5">
      {writes && changes.files.length > 0 && (
        <>
          <div className="relative">
          <textarea rows={2} value={message} onChange={(e) => setDraft(id, { text: e.target.value })} aria-label="Commit message"
            placeholder={`Commit message for ${files.length} file${files.length === 1 ? "" : "s"}`}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && ready) void commit(false); }}
            readOnly={busy === "write"}
            className="block min-h-16 w-full resize-y rounded-sm border border-border-strong bg-background p-2 pr-9 text-body outline-none focus:border-primary" />
            {!message.trim() && (
              <IconButton label={busy === "write" ? "Reading the changes…" : "Let the agent write the message"} disabled={!files.length || !!busy}
                onClick={() => void write()} className="absolute right-1 top-1 bg-background"><Sparkles className={cn(busy === "write" && "animate-pulse text-primary")} /></IconButton>
            )}
          </div>
          <div className="flex gap-2">
            <Button type="button" size="sm" className="flex-1" disabled={!ready} onClick={() => void commit(false)}>
              {busy === "commit" ? "Committing…" : "Commit"}
            </Button>
            <Button type="button" size="sm" variant="outline" className="flex-1" disabled={!ready || !branch?.name} onClick={() => void commit(true)}>
              {busy === "push" ? "Pushing…" : "Commit, push"}
            </Button>
          </div>
        </>
      )}
      <div className="flex min-h-7 items-center gap-1 text-label text-muted-foreground">
        <BranchMenu space={space} repo={repo} branch={branch} />
        {!!branch?.behind && (
          <button type="button" disabled={!!busy} onClick={() => void pull()} title={`${branch.behind} new on the server`} className={sync}>
            Pull <ArrowDown className="size-3" />{branch.behind}
          </button>
        )}
        {toPush && (
          <button type="button" disabled={!!busy} onClick={() => void push()} title={branch.upstream ? `${branch.ahead} not on the server yet` : "Put this branch on the server"} className={sync}>
            {branch.upstream ? <>Push <ArrowUp className="size-3" />{branch.ahead}</> : "Publish"}
          </button>
        )}
      </div>
      {request ? (
        <RequestStrip request={request} space={space} repo={repo} onChange={readRequest} onFix={(text) => tellAgent(space, text)} />
      ) : branch?.upstream && branch.name !== changes.base?.replace(/^[^/]+\//, "") && (
        <button type="button" onClick={() => setAsking(true)} className="flex min-h-7 items-center gap-2 rounded-sm text-left text-label text-primary hover:underline">
          <GitPullRequest className="size-3.5" /> Open a pull request
        </button>
      )}
      {publishing && <Publish space={space} repo={repo} onClose={() => { setPublishing(false); filesChanged(); }} />}
      <NewPullRequest space={space} repo={repo} opened={asking} branch={branch?.name ?? ""} onClose={() => { setAsking(false); readRequest(); }} />
    </div>
  );
}

/** Make a place on GitHub for a repository that is only on this computer. */
function Publish({ space, repo, onClose }: { space: string; repo: string; onClose: () => void }) {
  const [name, setName] = useState(fileName(repo || space));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const go = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const done = await act(api.publish(space, repo, name.trim(), !open));
    setBusy(false);
    if (!done) return;
    toast.success(`${name.trim()} is on GitHub`, done.url ? { action: { label: "View", onClick: () => window.open(done.url, "_blank", "noopener") } } : undefined);
    onClose();
  };
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Put it on GitHub</DialogTitle>
          <DialogDescription>This repository is only on this computer. It gets a place on GitHub, with this branch, by the GitHub command line tool.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => void go(e)}>
          <label className="grid gap-1.5 text-body">Name
            <Input value={name} onChange={(e) => setName(e.target.value)} required spellCheck={false} placeholder="shop, or team/shop" />
          </label>
          <label className="flex items-center gap-2 text-body pointer-coarse:min-h-11">
            <input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} className="accent-primary" /> Everyone on the internet can see it
          </label>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !name.trim()}>{busy ? "Publishing…" : open ? "Publish for everyone" : "Publish, private"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NewPullRequest({ space, repo, branch, opened, onClose }: {
  space: string; repo: string; branch: string; opened: boolean; onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (opened) setTitle((was) => was || branch.replace(/^[^/]*\//, "").replace(/[-_]/g, " ")); }, [opened, branch]);
  return (
    <Dialog open={opened} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Open a pull request</DialogTitle>
          <DialogDescription>From {branch}, with the GitHub command line tool on this computer.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          void act(api.createPullRequest(space, repo, title.trim(), body, draft)).then((done) => {
            setBusy(false);
            if (!done) return;
            toast.success("Pull request opened", { action: { label: "View", onClick: () => window.open(done.url, "_blank", "noopener") } });
            onClose();
          });
        }}>
          <label className="grid gap-1.5 text-body">Title
            <Input value={title} onChange={(e) => setTitle(e.target.value)} required />
          </label>
          <label className="grid gap-1.5 text-body">Description
            <textarea rows={7} value={body} onChange={(e) => setBody(e.target.value)}
              className="resize-y rounded-sm border border-border-strong bg-background p-2 text-body outline-none focus:border-primary" />
          </label>
          <label className="flex items-center gap-2 text-body">
            <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} className="accent-primary" /> Draft
          </label>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => {
              onClose();
              void tellAgent(space, "Open a pull request for this branch. Read the whole diff first, then write a clear title and a description that says what changed, why, and how it was checked.");
            }}>Let the agent write it</Button>
            <Button type="submit" disabled={busy || !title.trim()}>{busy ? "Opening…" : "Open"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

