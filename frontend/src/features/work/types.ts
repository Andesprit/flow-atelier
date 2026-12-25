import type { InputRequest } from "./runs";

export type Level = "plan" | "ask" | "edits" | "full";
export type SessionState = "working" | "blocked" | "failed" | "done" | "idle" | "ended";

/** One line in the sidebar: a chat, a terminal, or a workflow run that no chat asked for. */
export interface Session {
  id: string;
  kind: "agent" | "terminal" | "run";
  space: string;
  state: SessionState;
  title: string;
  /** Who answers in a chat: an agent, or `workflow:` and a name, with `@` and its folder when that is another one. */
  harness?: string;
  level?: Level;
  createdAt?: number;
  updatedAt?: number;
  archived?: boolean;
  /** Kept at the top of the list. */
  pinned?: boolean;
  /** Out of the list until this time. */
  snoozed?: number | null;
  /** The agent a terminal reported, if any. */
  agent?: string | null;
  program?: string | null;
  /** For a run, the workflow it runs. */
  workflow?: string;
  /** The flow this one belongs to. */
  parent?: string | null;
  /** What it does now, or what it said last. */
  line?: string;
  /** Why its last turn ended. */
  ended?: string | null;
  /** The project of its worktree, when that is deleted. */
  was?: string | null;
}

/** Another computer of the person that runs Atelier, and its flows. */
export interface Computer {
  id: string;
  name: string;
  url: string;
  /** `refused` when it does not know this computer any more. */
  state: "connecting" | "open" | "away" | "refused";
  /** `space` is only the name of the folder. */
  flows: Session[];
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
  /** Commands the person runs often here and in its worktrees. */
  actions?: FolderAction[];
}

/** A folder that is not where it was. */
export interface LostFolder {
  path: string;
  /** The person added it to the list. Others only have flows. */
  listed: boolean;
  /** Its worktrees with flows, which are still where they were. */
  trees?: string[];
}

export interface FolderAction {
  name: string;
  command: string;
  /** Runs by itself in each new worktree. */
  setup: boolean;
}

/** A file from outside the folder, given to one message. */
/** A message in which something was found. */
export interface Hit { id: string; mine: boolean; at?: number; text: string }

export interface Attached {
  id: string;
  name: string;
}

export interface CommitInfo {
  id: string;
  parent: string | null;
  author: string;
  at: number;
  subject: string;
  /** False when no branch on the server has it. */
  pushed: boolean;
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
  /** The repository that this folder is only a part of. */
  inside?: string | null;
}

export interface AskOption {
  id: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

interface Base {
  id: string;
  at: number;
  /** In a run, the step this belongs to. */
  step?: string | null;
  /** The step of an agent's own subagent that this belongs to. */
  within?: string;
  /** Its long output or its pictures were left out, and can be asked for. */
  held?: boolean;
}
export interface UserItem extends Base {
  kind: "user";
  text: string;
  files: string[];
  images: { mime: string; data: string }[];
  attached?: Attached[];
  snapshot?: string;
  to?: string;
  /** What a workflow was given beside the text. */
  inputs?: Record<string, string>;
  /** Other flows that the text names. */
  about?: Named[];
  /** Set when no person wrote this: it says how these subflows ended. */
  flows?: Report[];
  /** It asks for a workflow of the whole flow. */
  makes?: boolean;
}
/** A flow that a message names. */
export interface Named { id: string; title: string }

/** An open issue or pull request on GitHub. */
export interface Issue { number: number; title: string; kind: "issue" | "pr" }

/** Who reported: a subflow, or with an address something else, such as a pull request. */
export interface Report {
  id: string;
  title: string;
  url?: string;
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
  /** Such as a screenshot. */
  pictures?: Attached[];
  exitCode?: number;
  /** Which of Atelier's own tools this is. */
  name?: string;
  /** The lines changed, when the patch was left out. */
  added?: number;
  removed?: number;
  /** What a subagent did in this step. */
  inside?: Item[];
}
/** Something the agent shows: a picture, a video, a PDF or a page. */
export interface ShownItem extends Base {
  kind: "shown";
  text: string;
  attached: Attached[];
}
/** An agent saved a workflow. */
export interface WorkflowItem extends Base {
  kind: "workflow";
  name: string;
  /** What it does. */
  text: string;
  /** The folder that has it. */
  space: string;
  steps: number;
}
/** An agent started another flow. */
export interface FlowItem extends Base {
  kind: "flow";
  flow: string;
  title: string;
  harness: string;
  /** Set when a person gave one message to several agents: the message. */
  group?: string;
}
export interface FormField {
  id: string;
  text: string | null;
  label: string | null;
  type: "choice" | "choices" | "string" | "number" | "integer" | "boolean";
  default: string | number | boolean | string[] | null;
  /** The choice that this text field adds words to. */
  of: string | null;
  secret: boolean;
  required: boolean;
  options: { value: string; name: string; about: string | null; preview: string | null }[];
}
export type FormValue = string | number | boolean | string[];
/** Questions from the agent. An empty answer means they were skipped. */
export interface FormItem extends Base {
  kind: "form";
  text: string;
  fields: FormField[];
  /** A page that the person should open, instead of questions. */
  url?: string;
  answer: [string, FormValue][] | null;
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
  /** Set when the agent's subscription is used up: when it can go on, if it said so. */
  resets?: number | null;
  /** How to sign in to the agent, when that is what it lacks. */
  ways?: { id: string; name: string; about: string }[];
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
  /** Other flows that worked in the same folder at the same time. */
  beside?: string[];
}
/** A workflow's run that answered in a chat. The run keeps its own steps. */
export interface RunItem extends Base {
  kind: "run";
  flow: string;
  name: string;
  status: RunStatus;
  /** What went wrong. */
  text: string;
  /** What the last steps gave. */
  results?: RunEndItem["results"];
  /** A later message went on with this run, which shows there. */
  continued?: boolean;
}
/** One round of one step in a run. */
export interface StepItem extends Base {
  kind: "step";
  name: string;
  tool: string;
  about: string;
  round: number;
  of: number;
  state: "pending" | "running" | "completed" | "failed" | "skipped" | "cancelled" | "stopped";
  flow: string;
  seconds: number | null;
  prompt: string | null;
  reason: string | null;
}
/** A question the workflow asked a person, and the answer. */
export interface GateItem extends Base {
  kind: "gate";
  prompt: string;
  answer: string;
  allowed: boolean;
}
export interface RequestItem extends Base {
  kind: "request";
  request: InputRequest;
}
export interface RunEndItem extends Base {
  kind: "run_end";
  status: RunStatus;
  seconds: number | null;
  results: { task: string; text: string; code: boolean }[];
}
export type RunStatus = "running" | "completed" | "failed" | "crashed" | "stopped";
export type Item =
  | RunItem
  | FlowItem
  | ShownItem
  | WorkflowItem
  | FormItem
  | StepItem
  | GateItem
  | RequestItem
  | RunEndItem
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
  attached?: Attached[];
  inputs?: Record<string, string>;
  about?: Named[];
  flows?: Report[];
}

export type Every = "hour" | "day" | "weekday" | "week";

/** A message that is sent at a later time. */
export interface Planned {
  id: string;
  text: string;
  at: number;
  /** It repeats. */
  every: Every | null;
  /** The flow it goes to. Without one, it opens a new flow each time. */
  chat: string | null;
  space: string;
  harness: string;
  apart?: boolean;
  /** False while it is held back, or when it failed. */
  on: boolean;
  /** When it was sent last, and the flow it opened. */
  ran: number | null;
  flow: string | null;
  error: string | null;
}

/** How much of a subscription is used. */
export interface PlanLimit {
  name: string;
  /** From 0 to 1. */
  used: number | null;
  resets: number | null;
  status: string;
}

export interface ChatDetail extends Session {
  options: AgentOption[];
  commands: { name: string; description: string }[];
  images: boolean;
  usage: { used: number; size: number; cost: number | null; plan?: PlanLimit[] } | null;
  /** The limits of the person's plan with this agent, when it tells them. */
  plan?: PlanLimit[];
  queue: QueuedMessage[];
  paused: boolean;
  /** An agent started this workflow, and the person has to allow it. */
  held?: boolean;
  /** The number of the pull request it looks after. */
  minds?: number | null;
  connecting: boolean;
  /** It was told to stop, and has not yet. */
  stopping?: boolean;
  /** Set when the agent cannot be held to the chosen permissions. */
  note: string | null;
}

/** What surrounds a run's conversation. */
export interface RunDetail {
  id: string;
  kind: "run";
  space: string;
  state: SessionState;
  flow: string;
  title: string;
  workflow: string;
  status: RunStatus;
  startedAt: number | null;
  finishedAt: number | null;
  parent: string | null;
  inputs: Record<string, string>;
  /** This server runs it, so it can be stopped from here. */
  here: boolean;
}

export interface WorkflowInfo {
  name: string;
  source: "project" | "global";
  /** Why its file cannot be used. The rest is missing then. */
  error: string | null;
  description?: string;
  /** The input a message fills in. */
  main?: string | null;
  inputs?: { name: string; about: string; default: string | null }[];
  steps?: { name: string; tool: string; about: string }[];
}

export interface Harness {
  /** The limits of the person's plan, once the agent told them. */
  plan?: PlanLimit[];
  id: string;
  available: boolean;
  /** The person has it. Many others can be fetched when they are first used. */
  installed: boolean;
}
