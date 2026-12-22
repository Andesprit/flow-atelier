import { useEffect } from "react";
import { create } from "zustand";
import { getFlows } from "@/services/api/flows";
import type { Conduit } from "@/types/conduit";
import type { PriorFlow } from "@/types/flow";
import { api, reason } from "./api";
import type { Space } from "./types";

interface Data {
  spaces: Space[] | null;
  suggested: string[];
  error: string;
  /** Paths of the files in each folder, for the tree, quick open and mentions. */
  files: Record<string, { files: string[]; truncated: boolean }>;
  runs: PriorFlow[];
  /** Names of each folder's workflows, for the palette. */
  workflows: Record<string, string[]>;
  /** Grows when files may have changed, so open views read them again. */
  stamp: number;
}

export const useData = create<Data>(() => ({
  spaces: null, suggested: [], error: "", files: {}, runs: [], workflows: {}, stamp: 0,
}));

export async function loadSpaces(): Promise<Space[]> {
  try {
    const { spaces, suggested } = await api.spaces();
    useData.setState({ spaces, suggested, error: "" });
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

export async function loadWorkflows(space: string): Promise<Conduit[]> {
  const found = await api.workflows(space);
  useData.setState((s) => ({ workflows: { ...s.workflows, [space]: found.map((w) => w.name) } }));
  return found;
}

export async function loadRuns(): Promise<void> {
  try {
    useData.setState({ runs: await getFlows() });
  } catch {
    // The list keeps what it has; the next read tries again.
  }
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
