import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, cleanup } from "@testing-library/react";
import type { ClientWsMessage, ServerWsMessage } from "@/types/ws";

// One fake per connection; the test plays the server.
class FakeSocket {
  static all: FakeSocket[] = [];
  sent: ClientWsMessage[] = [];
  onMessage: (msg: ServerWsMessage) => void = () => {};
  onClose: (code: number, reason: string) => void = () => {};
  readyState = 1;
  constructor() {
    FakeSocket.all.push(this);
  }
  send(msg: ClientWsMessage) {
    if (this.readyState > 1) throw new Error("cannot send on a closed connection");
    this.sent.push(msg);
  }
  close() {
    this.readyState = 3;
  }
  waitForOpen() {
    return this.readyState === 1 ? Promise.resolve() : Promise.reject(new Error("no connection"));
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onClose(code, "");
  }
}
vi.mock("@/services/api/run-conduit", () => ({ RunConduitSocket: FakeSocket }));

const { useConduit, ANSWER_NOT_SENT } = await import("@/hooks/useConduit");

const STARTED = "2026-11-29T10:00:00+00:00";
const at = (second: number) => `2026-11-29T10:00:0${second}+00:00`;
const FORM = {
  type: "hitl_request", flowId: "f1", requestId: "q-form", task: "gate",
  inputs: [{ name: "ok", description: "go on?" }],
};
const QUESTION = {
  type: "agent_input_request", flowId: "c1", requestId: "q-agent", task: "talk", prompt: "which colour?",
};
const RUN = {
  flowId: "f1", conduitName: "slow", runPath: "/p", inputs: { some_key: "v" }, startedAt: STARTED,
  events: [
    { type: "step_status", flowId: "f1", step: "call", status: "running", at: at(1) },
    { type: "started", flowId: "c1", parentFlowId: "f1", parentTask: "call", conduitName: "inner", at: at(2) },
    { type: "agent_message", flowId: "c1", task: "talk", text: "Pick one.", at: at(3) },
    { type: "step_status", flowId: "f1", step: "call", status: "completed", at: at(5) },
    FORM,
    QUESTION,
  ],
};
const attached = (...runs: object[]) => ({ type: "attached", runs }) as unknown as ServerWsMessage;

/** A page that just loaded and was told about `runs`. */
function loaded(...runs: object[]) {
  const onError = vi.fn();
  const onFlowComplete = vi.fn();
  const onFlowStarted = vi.fn();
  const hook = renderHook(() =>
    useConduit({ origin: "kanban", onError, onFlowComplete, onFlowStarted }),
  );
  act(() => hook.result.current.attach());
  const sock = FakeSocket.all[0];
  act(() => sock.onMessage(attached(...runs)));
  const run = (id: string) => hook.result.current.liveRuns.find((r) => r.flowId === id);
  return { hook, sock, run, onError, onFlowComplete, onFlowStarted };
}

beforeEach(() => {
  FakeSocket.all = [];
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a page that loads while the server has runs going", () => {
  it("asks for the runs of its own screen and shows them as they are", () => {
    const { sock, run, onFlowStarted } = loaded(RUN);
    expect(sock.sent).toEqual([{ type: "attach", origin: "kanban" }]);
    expect(run("f1")).toMatchObject({
      conduitName: "slow", runPath: "/p", inputs: { some_key: "v" }, status: "running",
      startedAt: Date.parse(STARTED), taskStatuses: { call: "done" },
    });
    expect(run("f1")!.hitlRequest).toMatchObject({ taskName: "gate", inputs: FORM.inputs });
    expect(run("c1")).toMatchObject({ parentFlowId: "f1", parentTask: "call", status: "running" });
    expect(run("c1")!.agentRequests).toMatchObject([{ requestId: "q-agent", prompt: "which colour?" }]);
    // Times are when it happened, not when the page loaded.
    const line = (id: string, text: string) => run(id)!.logLines.find((l) => l.text === text)?.t;
    expect(line("f1", "▸ call")).toBe(Date.parse(at(1)));
    expect(line("f1", "✓ call")).toBe(Date.parse(at(5)));
    expect(line("c1", "Pick one.")).toBe(Date.parse(at(3)));
    // Nothing started here, so nothing pops open.
    expect(onFlowStarted).not.toHaveBeenCalled();
  });

  it("answers the waiting questions by their ids", () => {
    const { hook, sock, run, onError } = loaded(RUN);
    act(() => hook.result.current.answerHITL("f1", { ok: "yes" }));
    act(() => hook.result.current.answerAgentInput("c1", "q-agent", "blue"));
    expect(sock.sent.slice(1)).toEqual([
      { type: "hitl_answer", flowId: "f1", requestId: "q-form", answers: { ok: "yes" } },
      { type: "agent_input_answer", flowId: "c1", requestId: "q-agent", answer: "blue" },
    ]);
    expect(run("f1")!.hitlRequest).toBeUndefined();
    expect(run("c1")!.agentRequests).toEqual([]);
    expect(onError).not.toHaveBeenCalled();
  });

  it("stops asking once a question was answered somewhere else", () => {
    const { sock, run } = loaded(RUN);
    act(() => {
      sock.onMessage({ type: "input_closed", flowId: "f1", requestId: "an-older-form" });
      sock.onMessage({ type: "input_closed", flowId: "c1", requestId: "q-agent" });
    });
    expect(run("f1")!.hitlRequest).toBeDefined();
    expect(run("c1")!.agentRequests).toEqual([]);
    act(() => sock.onMessage({ type: "input_closed", flowId: "f1", requestId: "q-form" }));
    expect(run("f1")!.hitlRequest).toBeUndefined();
  });

  it("cancels a run it did not start, and keeps showing it when that cannot be sent", async () => {
    const { hook, sock, run, onError } = loaded(RUN);
    sock.readyState = 0;
    sock.waitForOpen = () => Promise.reject(new Error("no connection"));
    await act(async () => hook.result.current.cancel("f1"));
    expect(onError).toHaveBeenCalledWith("no connection");
    expect(run("f1")!.status).toBe("running");
    sock.readyState = 1;
    sock.waitForOpen = () => Promise.resolve();
    await act(async () => hook.result.current.cancel("f1"));
    expect(sock.sent.at(-1)).toEqual({ type: "cancel", flowId: "f1" });
    expect(run("f1")!.status).toBe("cancelled");
  });

  it("lets the page leave without asking: its runs go on", () => {
    loaded(RUN);
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);
  });
});

describe("a connection that drops while a run goes on", () => {
  it("comes back, keeps the same question and what the person typed in it", () => {
    const { hook, sock, run, onError } = loaded(RUN);
    const key = run("f1")!.hitlRequest!.key;
    act(() => sock.drop());
    act(() => hook.result.current.answerHITL("f1", { ok: "yes" }));
    expect(onError).toHaveBeenCalledWith(ANSWER_NOT_SENT);
    expect(run("f1")!.hitlRequest).toBeDefined();

    act(() => void vi.advanceTimersByTime(5_000));
    const next = FakeSocket.all[1];
    expect(next.sent).toEqual([{ type: "attach", origin: "kanban" }]);
    act(() => next.onMessage(attached(RUN)));
    expect(hook.result.current.liveRuns).toHaveLength(2);
    expect(run("f1")!.hitlRequest!.key).toBe(key);
    expect(run("f1")!.logLines.filter((l) => l.text === "▸ call")).toHaveLength(1);
    act(() => hook.result.current.answerHITL("f1", { ok: "yes" }));
    expect(next.sent.at(-1)).toMatchObject({ type: "hitl_answer", requestId: "q-form" });
  });

  it("drops a run that ended meanwhile, so the history says how", () => {
    const { hook, sock, run, onFlowComplete } = loaded(RUN, { ...RUN, flowId: "f2", events: [] });
    act(() => sock.drop());
    act(() => void vi.advanceTimersByTime(5_000));
    act(() => FakeSocket.all[1].onMessage(attached({ ...RUN, flowId: "f2", events: [] })));
    expect(hook.result.current.liveRuns.map((r) => r.flowId)).toEqual(["f2"]);
    expect(run("f1")).toBeUndefined();
    expect(onFlowComplete.mock.calls).toEqual([["f1"]]);
  });

  it("keeps a finished run on screen", () => {
    const { sock, run } = loaded(RUN, { ...RUN, flowId: "f2", events: [] });
    act(() => sock.onMessage({ type: "flow_complete", flowId: "f2" }));
    act(() => sock.drop());
    act(() => void vi.advanceTimersByTime(5_000));
    act(() => FakeSocket.all[1].onMessage(attached(RUN)));
    expect(run("f2")!.status).toBe("done");
  });

  it.each([
    ["nothing is running", [], 1006],
    ["the server refused it", [RUN], 1008],
  ])("does not come back when %s", (_, runs, code) => {
    const { sock } = loaded(...runs);
    act(() => sock.drop(code));
    act(() => void vi.advanceTimersByTime(60_000));
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("does not come back after the tab is gone", () => {
    const { hook, sock } = loaded(RUN);
    act(() => sock.drop());
    hook.unmount();
    act(() => void vi.advanceTimersByTime(60_000));
    expect(FakeSocket.all).toHaveLength(1);
  });
});
