export type Level = "plan" | "ask" | "edits" | "full";
export type SessionState = "working" | "blocked" | "failed" | "done" | "idle" | "ended";

/** One line in the sidebar: a chat with an agent, or a terminal. */
export interface Session {
  id: string;
  kind: "agent" | "terminal";
  space: string;
  state: SessionState;
  title: string;
  harness?: string;
  level?: Level;
  createdAt?: number;
  updatedAt?: number;
  archived?: boolean;
  /** The agent a terminal reported, if any. */
  agent?: string | null;
  program?: string | null;
}

export interface Worktree {
  path: string;
  branch: string | null;
  name: string;
  /** Made here, so it can be removed here. */
  managed: boolean;
}

export interface Space {
  path: string;
  name: string;
  branch: string | null;
  git: boolean;
  home: boolean;
  worktrees: Worktree[];
}

export interface ChangedFile {
  path: string;
  oldPath: string | null;
  status: string;
  added: number | null;
  removed: number | null;
  /** When the file was last written, for files in the folder now. */
  edited?: number;
}

/** Changes since the last commit, or everything this branch adds. */
export type Scope = "uncommitted" | "branch";

export interface Changes {
  repos: string[];
  repo: string;
  branch: { name: string | null; upstream: string | null; ahead: number; behind: number } | null;
  base: string | null;
  files: ChangedFile[];
}

export interface AskOption {
  id: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

interface Base {
  id: string;
  at: number;
}
export interface UserItem extends Base {
  kind: "user";
  text: string;
  files: string[];
  images: { mime: string; data: string }[];
  snapshot?: string;
}
export interface TextItem extends Base {
  kind: "assistant" | "thought";
  text: string;
}
export interface ToolItem extends Base {
  kind: "tool";
  title: string;
  tool: string;
  status: "pending" | "in_progress" | "completed" | "failed";
  paths?: { path: string; line: number | null }[];
  patch?: string;
  text?: string;
  command?: string;
  exitCode?: number;
}
export interface PlanItem extends Base {
  kind: "plan";
  entries: { text: string; status: "pending" | "in_progress" | "completed" }[];
}
export interface AskItem extends Base {
  kind: "ask";
  call: string;
  title: string;
  toolKind: string | null;
  options: AskOption[];
  answer: string | null;
  allowed?: boolean;
}
export interface NoticeItem extends Base {
  kind: "notice";
  text: string;
  tone: "info" | "error";
  /** The files as they were before this happened. */
  snapshot?: string | null;
}
export interface TurnEndItem extends Base {
  kind: "turn_end";
  reason: string;
  files: ChangedFile[];
  seconds: number;
  before: string | null;
  after: string | null;
}
export type Item =
  | UserItem
  | TextItem
  | ToolItem
  | PlanItem
  | AskItem
  | NoticeItem
  | TurnEndItem;

export interface AgentOption {
  id: string;
  name: string;
  category: string | null;
  current: string;
  choices: { value: string; name: string; description: string | null }[];
}

export interface QueuedMessage {
  id: string;
  text: string;
  files?: string[];
  images?: { mime: string; data: string }[];
}

export interface ChatDetail extends Session {
  options: AgentOption[];
  commands: { name: string; description: string }[];
  images: boolean;
  usage: { used: number; size: number; cost: number | null } | null;
  queue: QueuedMessage[];
  paused: boolean;
  connecting: boolean;
  /** Set when the agent cannot be held to the chosen permissions. */
  note: string | null;
}

export interface Harness {
  id: string;
  available: boolean;
  favourite: boolean;
}
