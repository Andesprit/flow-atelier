import { useEffect, useState } from "react";
import { create } from "zustand";
import { api, reason } from "./api";
import { last } from "./last";
import type { Issue, LostFolder, Space, WorkflowInfo } from "./types";

interface Data {
  /** The ones from last time until the server answers. */
  spaces: Space[] | null;
  read: boolean;
  lost: LostFolder[];
  error: string;
  /** Paths of the files in each folder, for the tree, quick open and mentions. */
  files: Record<string, { files: string[]; truncated: boolean }>;
  /** Each folder's workflows. */
  workflows: Record<string, WorkflowInfo[]>;
  /** Grows when files may have changed, so open views read them again. */
  stamp: number;
}

export const useData = create<Data>(() => ({
  spaces: last.spaces, read: false, lost: [], error: "", files: {}, workflows: {}, stamp: 0,
}));

export async function loadSpaces(): Promise<Space[]> {
  try {
    const { spaces, lost = [] } = await api.spaces();
    useData.setState({ spaces, read: true, lost, error: "" });
    return spaces;
  } catch (error) {
    useData.setState({ error: reason(error) });
    return useData.getState().spaces ?? [];
  }
}

const loading = new Map<string, Promise<void>>();

export function loadFiles(space: string): Promise<void> {
  const running = loading.get(space);
  if (running) return running;
  const work = api.files(space)
    .then((found) => useData.setState((s) => ({ files: { ...s.files, [space]: found } })))
    .finally(() => loading.delete(space));
  loading.set(space, work);
  return work;
}

export function useFiles(space: string): { files: string[]; truncated: boolean } | undefined {
  const stamp = useData((s) => s.stamp);
  useEffect(() => { loadFiles(space).catch(() => {}); }, [space, stamp]);
  return useData((s) => s.files[space]);
}

export const filesChanged = () => useData.setState((s) => ({ stamp: s.stamp + 1 }));

const reading = new Map<string, Promise<void>>();

export function loadWorkflows(space: string): Promise<void> {
  const running = reading.get(space);
  if (running) return running;
  const work = api.workflows(space)
    .then((found) => useData.setState((s) => ({ workflows: { ...s.workflows, [space]: found } })))
    .finally(() => reading.delete(space));
  reading.set(space, work);
  return work;
}

/** The folder's workflows, read again when its files change. */
export function useWorkflows(space: string): WorkflowInfo[] | undefined {
  const stamp = useData((s) => s.stamp);
  useEffect(() => { loadWorkflows(space).catch(() => {}); }, [space, stamp]);
  return useData((s) => s.workflows[space]);
}

const issues = new Map<string, { at: number; list: Promise<Issue[]> }>();

/** The open issues and pull requests of a folder, while someone wants to name one. */
export function useIssues(space: string, wanted: boolean): Issue[] {
  const [found, setFound] = useState<Issue[]>([]);
  useEffect(() => {
    if (!wanted) return;
    let known = issues.get(space);
    if (!known || Date.now() - known.at > 60_000) {
      known = { at: Date.now(), list: api.issues(space).catch(() => []) };
      issues.set(space, known);
    }
    let here = true;
    void known.list.then((list) => { if (here) setFound(list); });
    return () => { here = false; };
  }, [space, wanted]);
  return found;
}

/** Call `work` now and then every `ms` while the page is on screen. */
export function usePoll(work: () => void, ms: number, on = true) {
  useEffect(() => {
    if (!on) return;
    const run = () => { if (!document.hidden) work(); };
    run();
    const timer = setInterval(run, ms);
    document.addEventListener("visibilitychange", run);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", run);
    };
  }, [work, ms, on]);
}

export interface Place {
  space: Space;
  /** The folder's own name, or the worktree's. */
  name: string;
  branch: string | null;
  worktree: boolean;
}

/** Find the open folder or worktree at `path`. */
export function placeOf(spaces: Space[] | null, path: string | null): Place | null {
  for (const space of spaces ?? []) {
    if (space.path === path) return { space, name: space.name, branch: space.branch, worktree: false };
    const tree = space.worktrees.find((w) => w.path === path);
    if (tree) return { space, name: tree.name, branch: tree.branch, worktree: true };
  }
  return null;
}
