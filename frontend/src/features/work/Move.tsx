import { useState } from "react";
import { create } from "zustand";
import { Folder, FolderGit2, GitBranchPlus } from "lucide-react";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { moveFlow } from "./actions";
import { placeOf, useData } from "./data";
import type { Session } from "./types";

const useAsked = create<{ session: Session | null }>(() => ({ session: null }));
export const askMove = (session: Session) => useAsked.setState({ session });

/** Asks in which folder a flow should go on. One serves the whole page. */
export function MoveDialog() {
  const session = useAsked((s) => s.session);
  const close = () => useAsked.setState({ session: null });
  return (
    <Dialog open={!!session} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-h-[92dvh] max-w-md overflow-y-auto">{session && <Where session={session} onClose={close} />}</DialogContent>
    </Dialog>
  );
}

function Where({ session, onClose }: { session: Session; onClose: () => void }) {
  const spaces = useData((s) => s.spaces);
  const [files, setFiles] = useState(true);
  // A deleted worktree comes back before the flow leaves it.
  const place = placeOf(spaces, session.space) ?? (session.was ? placeOf(spaces, session.was) : undefined);
  const git = !!place?.space.git;
  // Its earlier files are in this repository, so it stays in it. A flow without one can go anywhere.
  const folders = (spaces ?? []).filter((space) => !git || space === place!.space).flatMap((space) => [
    { path: space.path, name: space.name, branch: space.branch, worktree: false },
    ...space.worktrees.map((tree) => ({ path: tree.path, name: tree.branch ?? tree.name, branch: null, worktree: true })),
  ]).filter(({ path }) => path !== session.space);
  const go = (space: string | null) => { onClose(); void moveFlow(session, space, git && files); };
  const row = "flex min-h-9 items-center gap-2.5 rounded-sm px-2 text-left text-body hover:bg-muted pointer-coarse:min-h-11 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground";
  return (
    <>
      <DialogHeader>
        <DialogTitle>Move to another folder</DialogTitle>
        <DialogDescription>“{session.title}” goes on there with your next message, and knows what was said.</DialogDescription>
      </DialogHeader>
      <div className="-mx-2 grid min-w-0">
        {git && (
          <button type="button" className={row} onClick={() => go(null)}>
            <GitBranchPlus /><span className="min-w-0 flex-1">A new worktree
              <span className="block text-label text-muted-foreground">Its own branch and copy of the files</span></span>
          </button>
        )}
        {folders.map(({ path, name, branch, worktree }) => (
          <button key={path} type="button" className={row} title={path} onClick={() => go(path)}>
            {worktree ? <FolderGit2 /> : <Folder />}
            <span className="min-w-0 flex-1 truncate">{name}</span>
            {branch && <span className="max-w-[40%] truncate text-label text-muted-foreground">{branch}</span>}
          </button>
        ))}
        {!git && !folders.length && <p className="px-2 text-body text-muted-foreground">There is no other folder. Add one first.</p>}
      </div>
      {git && (
        <label className="flex items-start gap-2 border-t border-border pt-4 text-body">
          <input type="checkbox" checked={files} onChange={(e) => setFiles(e.target.checked)} className="mt-0.5 accent-primary" />
          <span>Take the work along
            <span className="block text-label text-muted-foreground">Copies the changes made in {place!.name} to the files there. Nothing is committed, and {place!.name} stays as it is.</span>
          </span>
        </label>
      )}
    </>
  );
}
