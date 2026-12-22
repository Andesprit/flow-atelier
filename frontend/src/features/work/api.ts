import { BASE_URL, fetchJson } from "@/services/client";
import type { Conduit } from "@/types/conduit";
import type { InputRequest } from "./runs";
import type { Changes, Harness, Level, Scope, Session, Space } from "./types";

type Query = Record<string, string | number | boolean | null | undefined>;

function url(path: string, query: Query = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  }
  const text = params.toString();
  return `${BASE_URL}${path}${text ? `?${text}` : ""}`;
}

const get = <T>(path: string, query?: Query) =>
  fetchJson<T>(url(path, query), undefined, { method: "GET" });
const send = <T>(method: string, path: string, body?: unknown, query?: Query) =>
  fetchJson<T>(url(path, query), body, { method });

export interface Message {
  text: string;
  files?: string[];
  images?: { mime: string; data: string }[];
}

export interface FileText {
  text: string | null;
  digest: string | null;
  size: number;
  reason: "too_large" | "binary" | null;
}

export const api = {
  spaces: () => get<{ spaces: Space[]; suggested: string[] }>("/work/spaces"),
  addSpace: (path: string) => send<{ path: string }>("POST", "/work/spaces", { path }),
  removeSpace: (path: string) => send<void>("DELETE", "/work/spaces", undefined, { path }),
  folders: (path: string) =>
    get<{ path: string; parent: string | null; folders: { name: string; path: string; git: boolean }[] }>(
      "/work/folders", { path },
    ),
  newWorktree: (space: string, options: { branch?: string; task?: string; base?: string }) =>
    send<{ path: string; branch: string }>("POST", "/work/worktrees", { space, ...options }),
  removeWorktree: (space: string, path: string, force: boolean) =>
    send<void>("DELETE", "/work/worktrees", undefined, { space, path, force }),
  branches: (space: string) =>
    get<{ branches: string[]; base: string | null }>("/work/branches", { space }),

  files: (space: string) => get<{ files: string[]; truncated: boolean }>("/work/files", { space }),
  file: (space: string, path: string) => get<FileText>("/work/file", { space, path }),
  saveFile: (space: string, path: string, text: string, digest: string | null) =>
    send<{ digest: string }>("PUT", "/work/file", { space, path, text, digest }),
  moveFile: (space: string, path: string, to: string) =>
    send<void>("POST", "/work/file/move", { space, path, to }),
  deleteFile: (space: string, path: string) =>
    send<void>("DELETE", "/work/file", undefined, { space, path }),
  search: (space: string, q: string) =>
    get<{ hits: { path: string; line: number; text: string }[]; truncated: boolean }>(
      "/work/search", { space, q },
    ),

  changes: (space: string, repo: string, scope: Scope) =>
    get<Changes>("/work/changes", { space, repo, scope }),
  diff: (query: DiffQuery) => get<{ patch: string }>("/work/diff", { ...query }),
  commit: (space: string, repo: string, message: string, paths: string[], push: boolean) =>
    send<{ commit: string; pushed: string | null; pushError: string | null }>(
      "POST", "/work/commit", { space, repo, message, paths, push },
    ),
  push: (space: string, repo: string) =>
    send<{ branch: string }>("POST", "/work/push", { space, repo }),
  discard: (space: string, repo: string, paths: string[]) =>
    send<{ snapshot: string; paths: string[] }>("POST", "/work/discard", { space, repo, paths }),
  restore: (space: string, repo: string, snapshot: string, paths: string[]) =>
    send<void>("POST", "/work/restore", { space, repo, snapshot, paths }),
  pullRequest: (space: string, repo: string) =>
    get<{ pullRequest: PullRequest | null }>("/work/pull-request", { space, repo }),
  createPullRequest: (space: string, repo: string, title: string, body: string, draft: boolean) =>
    send<{ url: string }>("POST", "/work/pull-request", { space, repo, title, body, draft }),

  agents: () => get<Harness[]>("/work/agents"),
  newChat: (body: { space: string; harness: string; level: Level; picked?: [string, string][]; message?: Message }) =>
    send<Session>("POST", "/work/chats", body),
  changeChat: (id: string, body: { title?: string; level?: Level; harness?: string; option?: string; value?: string; archived?: boolean }) =>
    send<Session>("PATCH", `/work/chats/${id}`, body),
  deleteChat: (id: string) => send<void>("DELETE", `/work/chats/${id}`),
  sendMessage: (id: string, message: Message, now = false) =>
    send<void>("POST", `/work/chats/${id}/messages`, { ...message, now }),
  stop: (id: string) => send<void>("POST", `/work/chats/${id}/stop`),
  resumeQueue: (id: string) => send<void>("POST", `/work/chats/${id}/queue/resume`),
  sendNow: (id: string, message: string) =>
    send<void>("POST", `/work/chats/${id}/queue/${message}/now`),
  unqueue: (id: string, message: string) =>
    send<Message>("DELETE", `/work/chats/${id}/queue/${message}`),
  answer: (id: string, ask: string, option: string) =>
    send<void>("POST", `/work/chats/${id}/asks/${ask}`, { option }),
  rewind: (id: string, message: string) =>
    send<{ paths: string[] }>("POST", `/work/chats/${id}/rewind/${message}`),

  newTerminal: (space: string) => send<Session>("POST", "/work/terminals", { space }),
  renameTerminal: (id: string, title: string) =>
    send<Session>("PATCH", `/work/terminals/${id}`, { title }),
  closeTerminal: (id: string) => send<void>("DELETE", `/work/terminals/${id}`),

  workflows: (project: string) => get<Conduit[]>("/mobile/conduits", { project }),
  startRun: (runPath: string, conduitName: string, inputs: Record<string, string>, launchDigest?: string) =>
    send<{ flowId: string }>("POST", "/mobile/runs", {
      runPath, conduitName, inputs, launchDigest, confirmedFolder: runPath, interactive: true,
    }),
  stopRun: (flowId: string) => send<void>("POST", `/mobile/runs/${encodeURIComponent(flowId)}/stop`),
  resumeRun: (flowId: string) =>
    send<{ flowId: string }>("POST", `/mobile/runs/${encodeURIComponent(flowId)}/resume`),
  launchedWith: (flowId: string) =>
    get<{ inputs: Record<string, string> }>(`/mobile/runs/${encodeURIComponent(flowId)}/launch`),
  runInputs: (flowId: string) => get<InputRequest[]>("/mobile/inputs", { flow_id: flowId }),
  answerRun: (flowId: string, request: string, body: { answers?: Record<string, string>; answer?: string }) =>
    send<void>("POST", `/mobile/runs/${encodeURIComponent(flowId)}/inputs/${request}`, body),
};

export interface PullRequest {
  number: number;
  title: string;
  url: string;
  state: string;
  draft: boolean;
}

export interface DiffQuery {
  space: string;
  repo?: string;
  path: string;
  old_path?: string | null;
  scope?: Scope;
  before?: string | null;
  after?: string | null;
}

export function reason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^API error \d+: /, "");
}
