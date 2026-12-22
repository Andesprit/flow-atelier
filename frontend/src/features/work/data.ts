import { useEffect } from "react";
import { create } from "zustand";
import { api, reason } from "./api";
import { last } from "./last";
import type { Space, WorkflowInfo } from "./types";

interface Data {
  /** The ones from last time until the server answers. */
  spaces: Space[] | null;
  read: boolean;
  suggested: string[];
  error: string;
  /** Paths of the files in each folder, for the tree, quick open and mentions. */
  files: Record<string, { files: string[]; truncated: boolean }>;
  /** Each folder's workflows. */
  workflows: Record<string, WorkflowInfo[]>;
  /** Grows when files may have changed, so open views read them again. */
  stamp: number;
}

export const useData = create<Data>(() => ({
  spaces: last.spaces, read: false, suggested: [], error: "", files: {}, workflows: {}, stamp: 0,
}));

export async function loadSpaces(): Promise<Space[]> {
  try {
    const { spaces, suggested } = await api.spaces();
    useData.setState({ spaces, read: true, suggested, error: "" });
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

export async function loadWorkflows(space: string): Promise<void> {
  const found = await api.workflows(space);
  useData.setState((s) => ({ workflows: { ...s.workflows, [space]: found } }));
}

/** The folder's workflows, read again when its files change. */
export function useWorkflows(space: string): WorkflowInfo[] | undefined {
  const stamp = useData((s) => s.stamp);
  useEffect(() => { loadWorkflows(space).catch(() => {}); }, [space, stamp]);
  return useData((s) => s.workflows[space]);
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
