import { useEffect, useState } from "react";
import { Play, Plus, Settings2, SquareArrowOutUpRight, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { act, runAction } from "./actions";
import { api, type Editor } from "./api";
import { loadSpaces, placeOf, useData } from "./data";
import type { FolderAction, Space } from "./types";
import { fileName, IconButton, Menu } from "./ui";

/** The folder that `path` or its worktree belongs to, with its saved commands. */
export const useFolder = (path: string | null): Space | undefined =>
  placeOf(useData((s) => s.spaces), path)?.space;

/** Run a saved command, or change the list. */
export function CommandMenu({ space }: { space: string }) {
  const folder = useFolder(space);
  const [editing, setEditing] = useState(false);
  if (!folder) return null;
  const actions = folder.actions ?? [];
  return (
    <>
      <Menu label="Commands" heading={actions.length ? "Run in a terminal" : undefined} align="end" items={[
        ...actions.map((action) => ({
          label: action.name, hint: action.command, icon: <Play />, onSelect: () => void runAction(space, action),
        })),
        ...(actions.length ? [null] : []),
        {
          label: actions.length ? "Change the commands" : "Add a command",
          hint: actions.length ? undefined : "Such as the tests or the local server",
          icon: <Settings2 />, onSelect: () => setEditing(true),
        },
      ]}>
        <IconButton label="Run a command"><Play /></IconButton>
      </Menu>
      <EditCommands folder={folder} opened={editing} onClose={() => setEditing(false)} />
    </>
  );
}

const BLANK: FolderAction = { name: "", command: "", setup: false };

function EditCommands({ folder, opened, onClose }: { folder: Space; opened: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<FolderAction[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (opened) setRows(folder.actions?.length ? folder.actions : [BLANK]);
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps
  const change = (at: number, to: Partial<FolderAction>) =>
    setRows(rows.map((row, index) => (index === at ? { ...row, ...to } : row)));
  const save = async () => {
    setBusy(true);
    const filled = rows.map((row) => ({ ...row, name: row.name.trim(), command: row.command.trim() })).filter((row) => row.name || row.command);
    const done = await act(api.saveActions(folder.path, filled).then(() => true));
    if (done) { await loadSpaces(); onClose(); }
    setBusy(false);
  };
  return (
    <Dialog open={opened} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Commands for {folder.name}</DialogTitle>
          <DialogDescription>They run in a terminal, here or in a worktree of this folder. Only you have them: they are not saved in the project.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <ul className="grid max-h-[50vh] gap-3 overflow-y-auto">
            {rows.map((row, at) => (
              <li key={at} className="grid gap-1.5 rounded-sm border border-border p-2.5">
                <div className="flex gap-2">
                  <Input value={row.name} aria-label="Name" placeholder="Test" required={!!row.command.trim()} maxLength={60}
                    onChange={(e) => change(at, { name: e.target.value })} className="w-36" />
                  <Input value={row.command} aria-label="Command" placeholder="npm test" required={!!row.name.trim()} spellCheck={false}
                    onChange={(e) => change(at, { command: e.target.value })} className="flex-1 font-mono" />
                  <IconButton label={`Remove ${row.name || "this command"}`} className="size-9" onClick={() => setRows(rows.filter((_, index) => index !== at))}><X /></IconButton>
                </div>
                <label className="flex items-center gap-2 text-label text-muted-foreground">
                  <input type="checkbox" checked={row.setup} onChange={(e) => change(at, { setup: e.target.checked })} className="accent-primary" />
                  Also run it by itself in each new worktree
                </label>
              </li>
            ))}
          </ul>
          <Button type="button" size="sm" variant="ghost" className="justify-self-start" onClick={() => setRows([...rows, BLANK])}><Plus className="size-3.5" /> Another command</Button>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

let editors: Promise<Editor[]> | undefined;
/** The programs on this computer that can open a folder. */
export function useEditors(): Editor[] {
  const [found, setFound] = useState<Editor[]>([]);
  useEffect(() => {
    editors ??= api.editors();
    editors.then(setFound, () => { editors = undefined; });
  }, []);
  return found;
}

/** Open the folder, or the file on show, in another program. */
export function OpenIn({ space, file, line }: { space: string; file?: string; line?: number }) {
  const found = useEditors();
  if (!found.length) return null;
  return (
    <Menu label="Open in another program" heading={`Open ${fileName(file ?? space)} in`} align="end" className="w-52" items={found.map(({ id, name }) => ({
      label: name, onSelect: () => void act(api.openIn(id, space, file, line)),
    }))}>
      <IconButton label="Open in another program"><SquareArrowOutUpRight /></IconButton>
    </Menu>
  );
}
