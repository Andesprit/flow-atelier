import type { LogEntry } from "./task";

// ── Client → Server ─────────────────────────────────────────────────────────

/** The screen a run belongs to; a page that attaches gets only its own. */
export type RunOrigin = "dashboard" | "kanban";

export interface WsRunMessage {
  type: "run";
  conduitName: string;
  inputs: Record<string, string>;
  runPath: string;
  launchDigest?: string;
  origin?: RunOrigin;
}

/** Ask for the runs still going, and follow them from here. */
export interface WsAttachMessage {
  type: "attach";
  origin?: RunOrigin;
}

export interface WsHitlAnswerMessage {
  type: "hitl_answer";
  flowId: string;
  requestId?: string;
  answers: Record<string, string>;
}

export interface WsCancelMessage {
  type: "cancel";
  flowId: string;
}

export interface WsResumeMessage {
  type: "resume";
  flowId: string;
  origin?: RunOrigin;
}

/** Next turn for an interactive harness task, correlated by requestId. */
export interface WsAgentInputAnswerMessage {
  type: "agent_input_answer";
  flowId: string;
  requestId: string;
  answer: string;
}

export type ClientWsMessage =
  | WsRunMessage
  | WsAttachMessage
  | WsHitlAnswerMessage
  | WsCancelMessage
  | WsResumeMessage
  | WsAgentInputAnswerMessage;

// ── Server → Client ─────────────────────────────────────────────────────────

/** When a replayed message was first sent; live messages happen now. */
interface Replayable {
  at?: string;
}

export interface WsStartedMessage extends Replayable {
  type: "started";
  flowId: string;
  parentFlowId?: string;
  parentTask?: string;
  conduitName?: string;
}

/** A run still going, and the messages that tell its story so far. */
export interface WsLiveRun {
  flowId: string;
  conduitName: string;
  runPath: string;
  inputs: Record<string, string>;
  startedAt: string;
  events: ServerWsMessage[];
}

/** Every run still going from the screen that asked. */
export interface WsAttachedMessage {
  type: "attached";
  runs: WsLiveRun[];
}

export interface BackendTask {
  kind: "thinking" | "tool_call" | "tool_result" | "interaction";
  timestamp: string;
  text: string;
  toolCallId: string;
  toolName: string;
  toolKind: string;
  toolStatus: string;
  toolInput: string;
  toolOutput: string;
  locations: string[];
}

export interface BackendLogEntry {
  task: string;
  tool: string;
  iteration: number;
  of: number;
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number;
  output: string;
  startedAt: string;
  finishedAt: string;
  durationSeconds: number;
  extra: Record<string, unknown>;
  tasks: BackendTask[];
}

export interface WsLogMessage {
  type: "log";
  flowId: string;
  entry: BackendLogEntry | LogEntry;
}

export interface WsTaskStatusMessage extends Replayable {
  type: "step_status";
  flowId: string;
  step: string;
  status: string;
}

export interface WsTaskMessage {
  type: "step";
  flowId: string;
  task: string;
  step: BackendTask;
}

export interface WsHitlRequestInput {
  name: string;
  description: string;
}

export interface WsHitlRequestMessage {
  type: "hitl_request";
  flowId: string;
  requestId?: string;
  task?: string;
  inputs?: WsHitlRequestInput[];
}

/** One chunk of an interactive agent's prose, streamed as it speaks. */
export interface WsAgentMessageMessage extends Replayable {
  type: "agent_message";
  flowId: string;
  task?: string;
  text: string;
}

/** The interactive agent handed the turn back and wants a reply. */
export interface WsAgentInputRequestMessage {
  type: "agent_input_request";
  flowId: string;
  task?: string;
  requestId: string;
  prompt: string;
}

/** The question no longer waits: answered here or elsewhere, or the turn is over. */
export interface WsInputClosedMessage {
  type: "input_closed";
  flowId: string;
  requestId: string;
}

export interface WsFlowCompleteMessage {
  type: "flow_complete";
  flowId: string;
}

export interface WsFlowFailedMessage {
  type: "flow_failed";
  flowId: string;
  error: string;
}

export interface WsErrorMessage {
  type: "error";
  flowId?: string;
  message: string;
}

export type ServerWsMessage =
  | WsStartedMessage
  | WsAttachedMessage
  | WsLogMessage
  | WsTaskStatusMessage
  | WsTaskMessage
  | WsHitlRequestMessage
  | WsAgentMessageMessage
  | WsAgentInputRequestMessage
  | WsInputClosedMessage
  | WsFlowCompleteMessage
  | WsFlowFailedMessage
  | WsErrorMessage;
