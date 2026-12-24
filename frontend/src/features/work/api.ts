import { BASE_URL, fetchJson } from "@/services/client";
import type { Attached, ChangedFile, Changes, CommitInfo, Computer, Every, FolderAction, FormValue, Harness, Hit, Issue, Item, Level, LostFolder, PlanLimit, QueuedMessage, Scope, Session, Space, WorkflowInfo } from "./types";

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

/** Leads this browser to another computer's page, or to one of its flows. */
export const computerUrl = (id: string, flow?: string) => url(`/computers/${id}/open`, { flow });

export interface Message {
  /** The same for each try to send it. */
  id?: string;
  text: string;
  files?: string[];
  images?: { mime: string; data: string }[];
  attached?: Attached[];
  /** Other flows that the text names, by id. */
  about?: string[];
  /** For a workflow: its other inputs, and what the person reviewed. */
  inputs?: Record<string, string>;
  digest?: string;
}

export interface NewChat {
  space: string;
  harness: string;
  level: Level;
  picked?: [string, string][];
  message?: Message;
}

export interface NewPlan extends NewChat {
  message: Message;
  /** The flow it goes to. Without one, it opens a new flow each time. */
  chat?: string;
  apart?: boolean;
  at: number;
  every?: Every | null;
}

/** A conversation that an agent keeps by itself. */
export interface PastTalk {
  id: string;
  title: string;
  updatedAt: number | null;
}

/** What an agent told of the person's plan, and when. */
export interface Limits { harness: string; at: number; limits: PlanLimit[] }

/** A server that runs in one of the person's folders. */
export interface Site { port: number; name: string; folder: string; space: string }

export interface FileText {
  text: string | null;
  digest: string | null;
  size: number;
  reason: "too_large" | "binary" | null;
}

export const api = {
  spaces: () => get<{ spaces: Space[]; lost?: LostFolder[] }>("/work/spaces"),
  /** Folders where agents or workflows worked before, the latest first. */
  pastSpaces: () => get<string[]>("/work/spaces/past"),
  foundSpace: (path: string, now: string) => send<{ path: string }>("POST", "/work/spaces/found", { path, now }),
  /** List a folder, or a new one with this name inside it. */
  addSpace: (path: string, name = "") => send<{ path: string }>("POST", "/work/spaces", { path, name }),
  /** List the folder for flows that are about no project. */
  noProject: () => send<{ path: string }>("POST", "/work/spaces/none"),
  removeSpace: (path: string) => send<void>("DELETE", "/work/spaces", undefined, { path }),
  folders: (path: string) =>
    get<{ path: string; parent: string | null; folders: { name: string; path: string; git: boolean }[] }>(
      "/work/folders", { path },
    ),
  newWorktree: (space: string, options: { branch?: string; task?: string; base?: string }) =>
    send<{ path: string; branch: string }>("POST", "/work/worktrees", { space, ...options }),
  removeWorktree: (space: string, path: string, force: boolean) =>
    send<void>("DELETE", "/work/worktrees", undefined, { space, path, force }),
  branches: (space: string, repo = "") =>
    get<{ branches: string[]; remote: string[]; base: string | null; trees: { path: string; branch: string }[] }>("/work/branches", { space, repo }),
  clone: (address: string, folder: string) =>
    send<{ path: string }>("POST", "/work/clone", { address, folder }),
  saveActions: (space: string, actions: FolderAction[]) =>
    send<void>("PUT", "/work/actions", { space, actions }),
  limits: () => get<Limits[]>("/work/limits"),
  /** Asks the agents, which can take a while. It uses nothing of the plans. */
  lookAtLimits: () => send<Limits[]>("POST", "/work/limits"),
  settings: () => get<WorkSettings>("/work/settings"),
  changeSettings: (change: Partial<WorkSettings>) => send<WorkSettings>("PATCH", "/work/settings", change),
  tools: () => get<AgentTools>("/work/tools"),
  addTools: (text: string) => send<AgentTools & { added: string[] }>("POST", "/work/tools", { text }),
  takeTools: (harness: string, name: string) => send<AgentTools>("POST", "/work/tools/found", { harness, name }),
  turnTools: (name: string, on: boolean) => send<AgentTools>("PATCH", `/work/tools/${encodeURIComponent(name)}`, { on }),
  removeTools: (name: string) => send<AgentTools>("DELETE", `/work/tools/${encodeURIComponent(name)}`),
  tryTools: (name: string) => send<{ tools: string[] }>("POST", `/work/tools/${encodeURIComponent(name)}/try`),
  editors: () => get<Editor[]>("/work/editors"),
  openIn: (editor: string, space: string, path?: string, line?: number) =>
    send<void>("POST", "/work/editors", { editor, space, path, line }),

  files: (space: string) => get<{ files: string[]; truncated: boolean }>("/work/files", { space }),
  file: (space: string, path: string) => get<FileText>("/work/file", { space, path }),
  /** Where a picture, sound, video or PDF is. */
  raw: (space: string, path: string, stamp?: string) => url("/work/raw", { space, path, stamp }),
  kept: ({ id, name }: Attached) => url(`/work/kept/${id}/${encodeURIComponent(name)}`),
  keptText: ({ id, name }: Attached) => get<FileText>(`/work/kept/${id}/${encodeURIComponent(name)}/text`),
  preview: async (page: { space: string; path: string } | { kept: string; path: string }) =>
    BASE_URL + (await send<{ address: string }>("POST", "/work/preview", page)).address,
  saveFile: (space: string, path: string, text: string, digest: string | null) =>
    send<{ digest: string }>("PUT", "/work/file", { space, path, text, digest }),
  moveFile: (space: string, path: string, to: string) =>
    send<void>("POST", "/work/file/move", { space, path, to }),
  deleteFile: (space: string, path: string) =>
    send<void>("DELETE", "/work/file", undefined, { space, path }),
  /** Where a name in the code is defined or, asked from there, where it is used. */
  word: (space: string, word: string, path: string, line: number) =>
    get<{ defines: boolean; hits: { path: string; line: number; text: string }[] }>("/work/word", { space, word, path, line }),
  sites: () => get<Site[]>("/work/sites"),
  /** Where a paired phone finds a site that runs on the computer. */
  openSite: (port: number) => send<{ port: number; key: string }>("POST", "/work/sites", { port }),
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
  writeCommitMessage: (space: string, repo: string, paths: string[], harness: string, picked: [string, string][]) =>
    send<{ message: string }>("POST", "/work/commit-message", { space, repo, paths, harness, picked }),
  commits: (space: string, repo: string, skip: number) =>
    get<CommitInfo[]>("/work/commits", { space, repo, skip }),
  commitFiles: (space: string, repo: string, id: string) =>
    get<{ before: string; after: string; files: ChangedFile[] }>("/work/commit", { space, repo, id }),
  switchBranch: (space: string, repo: string, branch: string, create: boolean) =>
    send<void>("POST", "/work/switch", { space, repo, branch, create }),
  /** Put a repository that is only on this computer on GitHub. */
  publish: (space: string, repo: string, name: string, isPrivate: boolean) =>
    send<{ url: string }>("POST", "/work/publish", { space, repo, name, private: isPrivate }),
  fetch: (space: string, repo: string) => send<void>("POST", "/work/fetch", { space, repo }),
  pull: (space: string, repo: string) => send<void>("POST", "/work/pull", { space, repo }),
  push: (space: string, repo: string) =>
    send<{ branch: string }>("POST", "/work/push", { space, repo }),
  /** Put the work of another copy of the repository in this folder's files. */
  bring: (space: string, source: string) =>
    send<{ snapshot: string; paths: string[] }>("POST", "/work/bring", { space, source }),
  discard: (space: string, repo: string, paths: string[]) =>
    send<{ snapshot: string; paths: string[] }>("POST", "/work/discard", { space, repo, paths }),
  restore: (space: string, repo: string, snapshot: string, paths: string[]) =>
    send<void>("POST", "/work/restore", { space, repo, snapshot, paths }),
  issues: (space: string) => get<Issue[]>("/work/issues", { space }),
  /** Get the branch of a pull request in a worktree of its own. */
  checkOut: (space: string, number: number) =>
    send<{ path: string; branch: string; stranger: boolean; runs: string[] }>("POST", "/work/pull-request/open", { space, number }),
  pullRequest: (space: string, repo: string) =>
    get<{ pullRequest: PullRequest | null }>("/work/pull-request", { space, repo }),
  mergePullRequest: (space: string, repo: string, method: "squash" | "merge" | "rebase", head: string, wait: boolean) =>
    send<void>("POST", "/work/pull-request/merge", { space, repo, method, head, wait }),
  readyPullRequest: (space: string, repo: string) => send<void>("POST", "/work/pull-request/ready", { space, repo }),
  createPullRequest: (space: string, repo: string, title: string, body: string, draft: boolean) =>
    send<{ url: string }>("POST", "/work/pull-request", { space, repo, title, body, draft }),

  agents: () => get<Harness[]>("/work/agents"),
  /** What an agent did in a folder outside Atelier. */
  past: (space: string, harness: string) => get<PastTalk[]>("/work/past", { space, harness }),
  openPast: (body: { space: string; harness: string; id: string; title: string; level: Level }) =>
    send<Session>("POST", "/work/past", body),
  newChat: (body: NewChat) => send<Session>("POST", "/work/chats", body),
  changeChat: (id: string, body: { title?: string; level?: Level; harness?: string; option?: string; value?: string; archived?: boolean; pinned?: boolean; snoozed?: number; minds?: boolean }) =>
    send<Session>("PATCH", `/work/chats/${id}`, body),
  deleteChat: (id: string, worktrees = false) => send<void>("DELETE", `/work/chats/${id}`, undefined, { worktrees }),
  /** Give the first message of a chat to several agents. */
  askSeveral: (id: string, message: Message, agents: { harness: string; picked: [string, string][] }[]) =>
    send<void>("POST", `/work/chats/${id}/several`, { message, agents }),
  sendMessage: (id: string, message: Message, now = false) =>
    send<void>("POST", `/work/chats/${id}/messages`, { ...message, now }),
  stop: (id: string) => send<void>("POST", `/work/chats/${id}/stop`),
  resumeQueue: (id: string, digest?: string) => send<void>("POST", `/work/chats/${id}/queue/resume`, undefined, { digest }),
  sendNow: (id: string, message: string) =>
    send<void>("POST", `/work/chats/${id}/queue/${message}/now`),
  unqueue: (id: string, message: string) =>
    send<QueuedMessage>("DELETE", `/work/chats/${id}/queue/${message}`),
  answer: (id: string, ask: string, option: string) =>
    send<void>("POST", `/work/chats/${id}/asks/${ask}`, { option }),
  /** Answer an agent's questions. No answers skip them. */
  fillForm: (id: string, form: string, answer: [string, FormValue][]) =>
    send<void>("POST", `/work/chats/${id}/forms/${form}`, { answer }),
  /** Check out the deleted worktree of a flow again. */
  bringFolder: (id: string) => send<void>("POST", `/work/chats/${id}/folder`),
  restart: (id: string) => send<void>("POST", `/work/chats/${id}/restart`),
  /** Go on in another folder, or in a new worktree. `files` copies the changes made here. */
  moveChat: (id: string, space: string | null, files: boolean) =>
    send<Session>("POST", `/work/chats/${id}/move`, { space, files }),
  /** Sign in to a flow's agent. Some do it in a terminal. */
  signIn: (id: string, way: string) =>
    send<{ terminal: Session | null }>("POST", `/work/chats/${id}/sign-in`, { way }),
  rewind: (id: string, message: string) =>
    send<{ paths: string[] }>("POST", `/work/chats/${id}/rewind/${message}`),
  /** Take a message and all after it out of a chat, to write it again. */
  cutChat: (id: string, message: string, files: boolean) =>
    send<unknown>("POST", `/work/chats/${id}/cut/${message}`, { files }),
  /** Open a new chat with this conversation, up to one of its items. */
  copyChat: (id: string, until?: string, side = false) =>
    send<Session>("POST", `/work/chats/${id}/copy`, { until, side }),
  searchChats: (q: string) => get<{ session: string; item: string; text: string }[]>("/work/chats/search", { q }),
  /** Messages of one flow with these words in them, or all those of the person. */
  findInChat: (chat: string, q: string) => get<Hit[]>(`/work/chats/${chat}/find`, { q }),
  /** One item of a transcript, with the long output a transcript leaves out. */
  item: (chat: string, id: string) => get<Item>(`/work/chats/${chat}/item`, { id }),
  /** What was said in a flow, as plain text. */
  chatText: (chat: string) => get<{ text: string }>(`/work/chats/${chat}/text`),
  attach: (file: File) => send<Attached & { path: string }>("POST", "/work/attachments", file, { name: file.name }),
  continueRun: (id: string) => send<void>("POST", `/work/chats/${id}/continue`),

  plan: (body: NewPlan) => send<void>("POST", "/work/later", body),
  changePlan: (id: string, body: { on?: boolean; text?: string; at?: number; every?: Every | null }) =>
    send<void>("PATCH", `/work/later/${id}`, body),
  sendPlan: (id: string) => send<void>("POST", `/work/later/${id}/now`),
  forgetPlan: (id: string) => send<Message>("DELETE", `/work/later/${id}`),

  newTerminal: (space: string, command?: string) =>
    send<Session>("POST", "/work/terminals", { space, command }),
  renameTerminal: (id: string, title: string) =>
    send<Session>("PATCH", `/work/terminals/${id}`, { title }),
  closeTerminal: (id: string) => send<void>("DELETE", `/work/terminals/${id}`),

  workflows: (space: string) => get<WorkflowInfo[]>("/work/workflows", { space }),
  /** `home` is the folder that has the workflow, when it is not the one to run in. */
  reviewWorkflow: (space: string, name: string, home?: string) =>
    get<{ effects: string[]; digest: string; file: string }>(
      `/work/workflows/${encodeURIComponent(name)}`, { space, home },
    ),
  /** Ask a flow's agent for a workflow of the whole flow. */
  turnInto: (chat: string, differs: string) => send<void>("POST", `/work/chats/${chat}/workflow`, { differs }),
  /** Open a chat that begins with a run. */
  chatAboutRun: (flow: string, body: NewChat) =>
    send<Session>("POST", `/work/runs/${encodeURIComponent(flow)}/chat`, body),
  changeRun: (flow: string, body: { title?: string; archived?: boolean; pinned?: boolean }) =>
    send<void>("PATCH", `/work/runs/${encodeURIComponent(flow)}`, body),
  deleteRun: (flow: string) => send<void>("DELETE", `/work/runs/${encodeURIComponent(flow)}`),
  stopRun: (flow: string) => send<void>("POST", `/mobile/runs/${encodeURIComponent(flow)}/stop`),
  resumeRun: (flow: string) =>
    send<{ flowId: string }>("POST", `/mobile/runs/${encodeURIComponent(flow)}/resume`),
  phone: () => get<PhoneAccess>("/phone"),
  setPhone: (on: boolean) => send<PhoneAccess>("PUT", "/phone", { on }),
  phoneCode: () => send<{ code: string; until: number }>("POST", "/phone/code"),
  atLogin: () => get<AtLoginState>("/phone/at-login"),
  setAtLogin: (on: boolean) => send<AtLoginState>("PUT", "/phone/at-login", { on }),
  addComputer: (address: string, code: string) => send<Computer>("POST", "/computers", { address, code }),
  renameComputer: (id: string, name: string) => send<void>("PUT", `/computers/${id}`, { name }),
  removeComputer: (id: string) => send<void>("DELETE", `/computers/${id}`),
  forgetDevice: (id: string) => send<void>("DELETE", `/phone/devices/${id}`),

  answerRun: (flowId: string, request: string, body: { answers?: Record<string, string>; answer?: string }) =>
    send<void>("POST", `/mobile/runs/${encodeURIComponent(flowId)}/inputs/${request}`, body),
};

export interface WorkSettings {
  /** In days. Without it, flows stay in the list. */
  archiveAfter: number | null;
  keepAwake: boolean;
  /** Delete the worktree of a flow that goes to the archive. */
  tidyWorktrees: boolean;
  /** This computer can be kept awake. */
  canStayAwake: boolean;
}

/** Tool servers (MCP), told without their keys. */
export interface AgentTools {
  servers: {
    name: string; about: string; on: boolean;
    /** Variables it needs that the computer does not have. */
    missing: string[];
  }[];
  /** Those in the settings of one agent. */
  found: { name: string; harness: string; agent: string; about: string }[];
}

/** Whether Atelier starts when the person signs in to the computer. */
export interface AtLoginState { supported: boolean; on: boolean }

export interface PhoneAccess {
  on: boolean;
  port: number | null;
  /** Tailscale is installed on the computer. */
  tailscale: boolean;
  addresses: { url: string; where: "tailscale" | "name" | "network"; secure: boolean }[];
  devices: { id: string; name: string; created: number; seen: number; connected: boolean }[];
}

/** A program on the computer that can open a folder. */
export interface Editor {
  id: string;
  name: string;
}

export interface PullRequest {
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  draft: boolean;
  /** The commit it ends with. */
  head: string;
  review: "approved" | "changes" | "needed" | null;
  conflicts: boolean;
  checks: { name: string; state: "passed" | "failed" | "running"; url: string | null }[];
  /** What to ask an agent when something is wrong. */
  fix: string | null;
}

export interface DiffQuery {
  space: string;
  repo?: string;
  path: string;
  old_path?: string | null;
  scope?: Scope;
  before?: string | null;
  after?: string | null;
  whitespace?: boolean;
}

export function reason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^API error \d+: /, "");
}
