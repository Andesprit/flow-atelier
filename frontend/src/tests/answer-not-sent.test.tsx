import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import type { ClientWsMessage, ServerWsMessage } from "@/types/ws";
import type { HitlRequest } from "@/types/task";

// Each fake stands for one connection; the test moves it through readyState
// values and can make send throw.
class FakeSocket {
  static all: FakeSocket[] = [];
  sent: ClientWsMessage[] = [];
  throwOnSend = false;
  onMessage: (msg: ServerWsMessage) => void = () => {};
  onClose: (code: number, reason: string) => void = () => {};
  readyState = 1;
  constructor() {
    FakeSocket.all.push(this);
  }
  send(msg: ClientWsMessage) {
    if (this.throwOnSend || this.readyState > 1) throw new Error("cannot send on a closed connection");
    this.sent.push(msg);
  }
  close() {}
  waitForOpen() {
    return Promise.resolve();
  }
}

vi.mock("@/services/api/run-conduit", () => ({ RunConduitSocket: FakeSocket }));

const { useConduit, ANSWER_NOT_SENT } = await import("@/hooks/useConduit");
const { HitlSection } = await import("@/components/FlowDrawer");

afterEach(() => {
  cleanup();
  FakeSocket.all = [];
});

const answers = (s: FakeSocket) => s.sent.filter((m) => m.type.endsWith("_answer"));

/** One run on one session, parked on a gate, a nested gate and two agent turns. */
async function waiting() {
  const onError = vi.fn();
  const hook = renderHook(() => useConduit({ onError }));
  await act(async () => {
    hook.result.current.run("c", {}, "/p");
  });
  const sock = FakeSocket.all[0];
  act(() => {
    sock.onMessage({ type: "started", flowId: "f1" });
    sock.onMessage({ type: "hitl_request", flowId: "f1", requestId: "h-1", task: "gate", inputs: [] });
    sock.onMessage({ type: "agent_input_request", flowId: "f1", requestId: "r-1", prompt: "a?", task: "t1" });
    sock.onMessage({ type: "agent_input_request", flowId: "child", requestId: "r-2", prompt: "b?", task: "t2" });
  });
  const run = () => hook.result.current.liveRuns.find((r) => r.flowId === "f1")!;
  return { hook, sock, onError, run };
}

describe("answers need an open connection", () => {
  it("sends each answer once, to its own question, and clears only that question", async () => {
    const { hook, sock, onError, run } = await waiting();
    act(() => hook.result.current.answerAgentInput("child", "r-2", "large"));
    act(() => hook.result.current.answerHITL("f1", { response: "yes" }));
    expect(answers(sock)).toEqual([
      { type: "agent_input_answer", flowId: "child", requestId: "r-2", answer: "large" },
      { type: "hitl_answer", flowId: "f1", requestId: "h-1", answers: { response: "yes" } },
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(run().hitlRequest).toBeUndefined();
    expect(run().agentRequests.map((r) => r.requestId)).toEqual(["r-1"]);
  });

  it.each([
    ["connecting", 0],
    ["closing", 2],
    ["closed", 3],
  ])("refuses on a %s connection and keeps every question", async (_, state) => {
    const { hook, sock, onError, run } = await waiting();
    sock.readyState = state;
    act(() => hook.result.current.answerHITL("f1", { response: "secret" }));
    act(() => hook.result.current.answerAgentInput("f1", "r-1", "secret"));
    expect(answers(sock)).toEqual([]);
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledWith(ANSWER_NOT_SENT);
    expect(ANSWER_NOT_SENT).not.toContain("secret");
    expect(run().hitlRequest).toBeDefined();
    expect(run().agentRequests.map((r) => r.requestId)).toEqual(["r-1"]);
  });

  it("refuses when the connection is gone or its send throws", async () => {
    const { hook, sock, onError, run } = await waiting();
    sock.throwOnSend = true;
    act(() => hook.result.current.answerHITL("f1", { response: "x" }));
    act(() => {
      sock.readyState = 3;
      sock.onClose(1006, "");
    });
    act(() => hook.result.current.answerAgentInput("f1", "r-1", "x"));
    expect(onError).toHaveBeenNthCalledWith(1, ANSWER_NOT_SENT);
    expect(onError).toHaveBeenNthCalledWith(2, ANSWER_NOT_SENT);
    expect(run().hitlRequest).toBeDefined();
    expect(run().agentRequests.map((r) => r.requestId)).toEqual(["r-1"]);
  });

  it("answers on the next connection, still by the question's own id", async () => {
    const { hook, sock, onError, run } = await waiting();
    act(() => {
      sock.readyState = 3;
      sock.onClose(1006, "");
    });
    await act(async () => {
      hook.result.current.run("c", {}, "/p");
    });
    act(() => hook.result.current.answerHITL("f1", { response: "yes" }));
    act(() => hook.result.current.answerAgentInput("f1", "r-1", "small"));
    expect(answers(sock)).toEqual([]);
    expect(answers(FakeSocket.all[1])).toEqual([
      { type: "hitl_answer", flowId: "f1", requestId: "h-1", answers: { response: "yes" } },
      { type: "agent_input_answer", flowId: "f1", requestId: "r-1", answer: "small" },
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(run().hitlRequest).toBeUndefined();
  });
});

describe("HITL form draft", () => {
  const question = (key: string): HitlRequest => ({ fromTool: "tool:hitl", comment: "ok?", taskName: "gate", key });

  it("keeps the typed text after submit and starts empty for a new question", () => {
    const onRespond = vi.fn();
    const view = render(<HitlSection hitl={question("q1")} onRespond={onRespond} />);
    const field = () => screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(field(), { target: { value: "ship it" } });
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    expect(onRespond).toHaveBeenCalledWith({ response: "ship it" });
    view.rerender(<HitlSection hitl={question("q1")} onRespond={onRespond} />);
    expect(field().value).toBe("ship it");
    view.rerender(<HitlSection hitl={question("q2")} onRespond={onRespond} />);
    expect(field().value).toBe("");
  });

  it("still rejects an empty answer", () => {
    const onRespond = vi.fn();
    render(<HitlSection hitl={question("q1")} onRespond={onRespond} />);
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    expect(onRespond).not.toHaveBeenCalled();
    expect(screen.getByText("response is required")).toBeTruthy();
  });

  it("asks for a yes or a no when that is all that counts", () => {
    const onRespond = vi.fn();
    const inputs = [{ name: "ok", description: "Release it? [y or yes approves, anything else rejects]" }];
    render(<HitlSection hitl={{ ...question("q1"), inputs }} onRespond={onRespond} />);
    expect(screen.getByText("Release it?")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(onRespond).toHaveBeenLastCalledWith({ ok: "no" });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(onRespond).toHaveBeenLastCalledWith({ ok: "yes" });
  });
});
