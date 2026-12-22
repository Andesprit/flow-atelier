import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Bot, Play, RotateCcw, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RunDetails } from "@/features/run/RunDetails";
import type { RunSummary, RunView } from "@/types/run";
import { act, open, tellAgent } from "./actions";
import { api } from "./api";
import { loadRuns, usePoll } from "./data";
import { Markdown } from "./Markdown";
import type { InputRequest } from "./runs";

export function RunPane({ flowId, space, visible }: { flowId: string; space: string; visible: boolean }) {
  const [task, setTask] = useState<string>();
  const [ended, setEnded] = useState(false);
  const [requests, setRequests] = useState<InputRequest[]>([]);
  const read = useCallback(() => {
    api.runInputs(flowId).then(
      (found) => setRequests((was) => (JSON.stringify(was) === JSON.stringify(found) ? was : found)),
      () => {},
    );
  }, [flowId]);
  usePoll(read, 1500, visible && !ended);
  return (
    <div
      className="h-full overflow-y-auto"
      onClickCapture={(event) => {
        // A link to a sub-run opens here instead of leaving the workspace.
        const link = (event.target as HTMLElement).closest?.("a")?.getAttribute("href");
        const target = /^\/runs\/([^?]+)/.exec(link ?? "");
        if (!target || event.metaKey || event.ctrlKey) return;
        event.preventDefault();
        event.stopPropagation();
        open(space, { kind: "run", ref: decodeURIComponent(target[1]) });
      }}
    >
      <RunDetails flowId={flowId} asked={task} onTask={setTask} waiting={requests.length > 0} inWorkspace>
        {(view, summary) => (
          <>
            <Controls view={view} summary={summary} space={space} onEnded={setEnded} />
            {!ended && requests.map((request) => (
              <Request key={request.requestId} request={request} onDone={() => {
                setRequests((was) => was.filter((r) => r.requestId !== request.requestId));
                void loadRuns();
              }} />
            ))}
          </>
        )}
      </RunDetails>
    </div>
  );
}

function Controls({ view, summary, space, onEnded }: {
  view: RunView; summary?: RunSummary; space: string; onEnded: (ended: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const status = view.displayStatus ?? view.status;
  const going = view.status === "running" && status !== "crashed";
  const failed = status === "failed" || status === "crashed";
  useEffect(() => {
    onEnded(!going);
    void loadRuns();
  }, [going, onEnded]);
  const ask = async (work: Promise<unknown>) => {
    setBusy(true);
    await act(work);
    setBusy(false);
    void loadRuns();
  };
  const fix = () => {
    const parts = (summary?.failures ?? []).map((failure) =>
      `Step "${failure.task}":\n\`\`\`\n${(failure.excerpt ?? failure.reason ?? "no output").trim()}\n\`\`\``);
    void tellAgent(space, [
      `The workflow "${view.conduitName}" failed. Find the cause and fix it.`,
      ...parts,
      `Run \`atelier diagnose ${view.flowId}\` to read more.`,
    ].join("\n\n"), "new");
  };
  const resumes = failed && summary?.nextSteps.some((step) => step.acts && step.copyText?.includes("--resume"));
  if (view.parentFlowId && !failed) return null;
  return (
    <div className="-mt-2 flex flex-wrap gap-2">
      {going && (
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void ask(api.stopRun(view.flowId))}>
          <Square className="size-3" /> {busy ? "Stopping…" : "Stop"}
        </Button>
      )}
      {failed && <Button type="button" size="sm" onClick={fix}><Bot className="size-3.5" /> Fix with an agent</Button>}
      {resumes && !view.parentFlowId && (
        <Button type="button" size="sm" variant="outline" title="Keeps the steps that are done" disabled={busy}
          onClick={() => void ask(api.resumeRun(view.flowId))}>
          <RotateCcw className="size-3.5" /> Continue
        </Button>
      )}
      {!going && !view.parentFlowId && (
        <Button type="button" size="sm" variant="outline" onClick={() => open(space, { kind: "workflow", ref: view.conduitName, again: view.flowId })}>
          <Play className="size-3.5" /> Run again
        </Button>
      )}
    </div>
  );
}

function Request({ request, onDone }: { request: InputRequest; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const send = async (body: Parameters<typeof api.answerRun>[2]) => {
    setBusy(true);
    const done = await act(api.answerRun(request.flowId, request.requestId, body).then(() => true));
    if (done) onDone();
    else setBusy(false);
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    void send(request.kind === "question" ? { answer: values.answer } : { answers: values });
  };
  return (
    <form onSubmit={submit} aria-label={`${request.task} needs you`} className="grid gap-3 rounded-md border border-warning bg-card p-4">
      <p className="text-label text-warning">{request.task} needs you</p>
      <div className="text-sm"><Markdown text={request.prompt} /></div>
      {request.approval && request.fields[0] ? (
        <p className="text-body">{request.fields[0].description?.replace(/ \[y or yes.*\]$/, "")}</p>
      ) : request.kind === "question" ? (
        <textarea name="answer" required rows={3} aria-label="Answer" placeholder="Your answer"
          className="resize-y rounded-sm border border-border-strong bg-background p-2 text-body outline-none focus:border-primary" />
      ) : (
        request.fields.map((field) => (
          <label key={field.name} className="grid gap-1 text-body">
            {field.name}
            {field.description && <span className="text-label text-muted-foreground">{field.description}</span>}
            <Input name={field.name} />
          </label>
        ))
      )}
      {request.approval && request.fields[0] ? (
        <div className="flex gap-2">
          <Button type="button" size="sm" disabled={busy} onClick={() => void send({ answers: { [request.fields[0].name]: "yes" } })}>Approve</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void send({ answers: { [request.fields[0].name]: "no" } })}>Reject</Button>
        </div>
      ) : (
        <div><Button type="submit" size="sm" disabled={busy}>{busy ? "Sending…" : "Send"}</Button></div>
      )}
    </form>
  );
}
