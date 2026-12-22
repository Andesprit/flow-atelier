import { useEffect, useMemo, useState, type ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Archive, FileText, Folder, FolderGit2, MessageSquare, PencilLine, SquareTerminal, Workflow, X } from "lucide-react";
import { DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { PHONE } from "@/hooks/useIsMobile";
import { Layer } from "@/hooks/useLayer";
import { openChat, openFile, openWorkflow, rename, showSession } from "./actions";
import { api } from "./api";
import { useData, useFiles, useWorkflows } from "./data";
import { goTo } from "./Find";
import { best } from "./fuzzy";
import { useLayout } from "./layout";
import { useSessionItems } from "./SessionMenu";
import { useWork } from "./store";
import { fileName, folderOf, IconButton, keys, StateIcon } from "./ui";

export interface Command {
  id: string;
  name: string;
  hint?: string;
  shortcut?: string;
  icon?: ReactNode;
  /** It needs a flow in view, and there is none. */
  off?: boolean;
  run: () => void;
}

/** Find and do anything by name. `files` looks only for files, and `flow` is the one in view. */
export function Palette({ mode, onClose, commands, space, flow = null }: {
  mode: "all" | "files" | null;
  onClose: () => void;
  commands: Command[];
  space: string | null;
  flow?: string | null;
}) {
  return (
    <DialogPrimitive.Root open={mode !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogPortal>
        <DialogOverlay />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => e.preventDefault()}
          className="fixed left-1/2 top-[12vh] z-modal flex max-h-[70vh] phone:top-[calc(env(safe-area-inset-top)+0.5rem)] phone:max-h-[calc(var(--visible-height,100dvh)-env(safe-area-inset-top)-1rem)] w-[calc(100vw-1rem)] max-w-xl -translate-x-1/2 flex-col overflow-hidden rounded-md border border-border-strong bg-card shadow-2xl outline-none"
        >
          <DialogPrimitive.Title className="sr-only">{mode === "files" ? "Open a file" : "Find anything"}</DialogPrimitive.Title>
          <Layer />
          {mode && <Search mode={mode} commands={commands} space={space} flow={flow} onClose={onClose} />}
        </DialogPrimitive.Content>
      </DialogPortal>
    </DialogPrimitive.Root>
  );
}

const RENAME = "Rename this flow";

function Search({ mode, commands, space, flow, onClose }: {
  mode: "all" | "files"; commands: Command[]; space: string | null; flow: string | null; onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(0);
  const sessions = useWork((s) => s.sessions);
  const spaces = useData((s) => s.spaces);
  const files = useFiles(space ?? "")?.files;
  const workflows = useWorkflows(space ?? "");
  const inView = sessions.find((s) => s.id === flow);
  const { items } = useSessionItems(inView);
  const ofFlow = items.flatMap((item): Command[] => !item || item.label === "Rename" ? [] : [{
    id: `flow ${item.label}`, name: item.label, hint: item.hint ?? "This flow", icon: item.icon, run: item.onSelect,
  }]);
  const named = inView && /^rename (?:this flow )?(?:to )?(.+)/i.exec(query)?.[1].trim();

  const others = useMemo((): Command[] => {
    if (mode === "files") return [];
    // On a phone a folder shows nothing by itself.
    const phone = window.matchMedia(PHONE).matches;
    const go = (path: string) => (phone ? void openChat(path) : useLayout.getState().setSpace(path));
    const named = (name: string) => (phone ? `New flow in ${name}` : name);
    return [
      ...[...sessions].filter((s) => !s.archived).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).map((session): Command => ({
        id: session.id, name: session.title, hint: fileName(session.space),
        icon: <StateIcon state={session.state} ended={session.ended} terminal={session.kind === "terminal"} />, run: () => showSession(session),
      })),
      ...commands.filter((command) => !command.off),
      ...(workflows ?? []).filter((w) => !w.error).map(({ name, description }): Command => ({
        id: `workflow ${name}`, name: `Run ${name}`, hint: description, icon: <Workflow />,
        run: () => void openWorkflow(space!, name),
      })),
      ...sessions.filter((s) => s.archived && !s.parent).map((session): Command => ({
        id: session.id, name: session.title, hint: "In the archive", icon: <Archive />, run: () => showSession(session),
      })),
      ...(spaces ?? []).flatMap((s): Command[] => [
        { id: s.path, name: named(s.name), hint: "Folder", icon: <Folder />, run: () => go(s.path) },
        ...s.worktrees.map((w): Command => ({ id: w.path, name: named(w.branch ?? w.name), hint: `Worktree of ${s.name}`, icon: <FolderGit2 />, run: () => go(w.path) })),
      ]),
    ];
  }, [mode, sessions, commands, workflows, spaces, space]);

  // What was said in chats is on the server only.
  const [said, setSaid] = useState<{ session: string; item: string; text: string }[]>([]);
  const words = mode === "all" ? query.trim() : "";
  useEffect(() => {
    if (words.length < 3) return setSaid([]);
    let active = true;
    const timer = setTimeout(() => {
      api.searchChats(words).then((read) => active && setSaid(read), () => active && setSaid([]));
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [words]);

  const found = useMemo((): Command[] => {
    const asFile = (path: string): Command => ({
      id: `file ${path}`, name: fileName(path), hint: folderOf(path), icon: <FileText />, run: () => openFile(space!, path),
    });
    if (mode === "files") return best(files ?? [], query, (path) => path, 50).map(asFile);
    if (inView && named) return [{ id: RENAME, name: `Rename this flow to “${named}”`, icon: <PencilLine />, run: () => void rename(inView, named) }];
    const about = inView ? [{ id: RENAME, name: RENAME, hint: "Then write its new name", icon: <PencilLine />, run: () => {} }, ...ofFlow] : [];
    const matches = best([...others, ...about], query, (c) => c.name, 40);
    const chats = said.flatMap(({ session: id, item, text }): Command[] => {
      const session = sessions.find((s) => s.id === id);
      return !session || matches.some((c) => c.id === id) ? []
        : [{ id: `said ${id}`, name: session.title, hint: text, icon: <MessageSquare />, run: () => { showSession(session); goTo(id, item, query.trim()); } }];
    });
    return query.trim().length > 1 ? [...matches, ...chats, ...best(files ?? [], query, (path) => path, 15).map(asFile)] : matches;
  }, [mode, others, files, query, space, said, sessions, flow]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setPicked(0), [query]);

  const run = (command?: Command) => {
    if (!command) return;
    if (command.name === RENAME) return setQuery("Rename ");
    onClose();
    command.run();
  };
  return (
    <>
      <div className="flex shrink-0 items-center border-b border-border pointer-coarse:pr-1"><input
        autoFocus
        role="combobox"
        aria-expanded
        aria-controls="palette-list"
        aria-activedescendant={found[picked] ? `palette-${picked}` : undefined}
        aria-label={mode === "files" ? "File name" : "What to find or do"}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (found.length) setPicked((picked + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length);
          }
          if (e.key === "Enter") { e.preventDefault(); run(found[picked]); }
        }}
        placeholder={mode === "files" ? "Open a file" : "Find a flow, a file, a workflow or a command"}
        className="h-12 min-w-0 flex-1 bg-transparent px-4 text-sm outline-none pointer-coarse:text-base"
      />
        <IconButton label="Close" onClick={onClose} className="hidden phone:inline-flex"><X /></IconButton>
      </div>
      <div id="palette-list" role="listbox" aria-label="Results" className="min-h-0 overflow-y-auto p-1.5">
        {found.map((command, index) => (
          <button key={command.id} id={`palette-${index}`} type="button" role="option" aria-selected={index === picked} tabIndex={-1}
            ref={index === picked ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
            onMouseMove={() => setPicked(index)} onClick={() => run(command)}
            className="flex min-h-9 w-full items-center gap-2.5 rounded-sm px-2.5 text-left text-body aria-selected:bg-muted pointer-coarse:min-h-11 [&>svg]:size-3.5 [&>svg]:shrink-0">
            {command.icon ?? <SquareTerminal className="invisible" />}
            <span className="min-w-0 shrink-0 max-w-[70%] truncate">{command.name}</span>
            <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">{command.hint}</span>
            {command.shortcut && <kbd className="text-micro text-muted-foreground pointer-coarse:hidden">{keys(command.shortcut)}</kbd>}
          </button>
        ))}
        {!found.length && <p className="p-3 text-body text-muted-foreground">Nothing matches.</p>}
      </div>
    </>
  );
}
