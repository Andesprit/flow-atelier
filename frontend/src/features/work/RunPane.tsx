import { useState } from "react";
import { Bot, GitBranch, MessageSquare, Play, RotateCcw, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RunDetails } from "@/features/run/RunDetails";
import { act, chatAboutRun, open } from "./actions";
import { api } from "./api";
import { useWorkflows } from "./data";
import { Follow, useSeen } from "./follow";
import { Row } from "./Line";
import { Requests, Results, Thread, useRun } from "./RunThread";
import { RUN, useWork } from "./store";
import type { RunDetail, RunEndItem } from "./types";
import { ago, IconButton, StateIcon, took } from "./ui";

/** A workflow's run, read as a conversation or as a map. */
export function RunPane({ flowId, space, focused, visible }: {
  flowId: string; space: string; focused: boolean; visible: boolean;
}) {
  const run = useRun(flowId);
  const gone = useWork((s) => s.gone.includes(RUN + flowId));
  const [map, setMap] = useState(false);
  useSeen(RUN + flowId, visible);
  if (gone) return <p role="status" className="p-6 text-body text-muted-foreground">This run cannot be read. Its record is gone or damaged.</p>;
  if (!run) return <p role="status" className="p-6 text-body text-muted-foreground">Reading the run…</p>;

  const { detail, items } = run;
  const going = detail.status === "running";
  const end = items.find((item): item is RunEndItem => item.kind === "run_end");
  return (
    <div className="flex h-full flex-col">
      <header className="flex min-h-11 shrink-0 items-center gap-2 border-b border-border px-4 text-body">
        <StateIcon state={going ? detail.state : detail.status === "completed" ? "done" : detail.status === "stopped" ? "idle" : "failed"} />
        <h2 className="min-w-0 truncate font-sans font-medium normal-case tracking-normal">{detail.title}</h2>
        <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">
          {going ? "" : { completed: "Done", stopped: "Stopped", failed: "Failed", crashed: "Cut off", running: "" }[detail.status]}
          {!!end?.seconds && ` in ${took(end.seconds)}`}
          {detail.startedAt && `${going ? "Started" : ", started"} ${ago(detail.startedAt)}${ago(detail.startedAt) === "now" ? "" : " ago"}`}
        </span>
        {detail.parent && (
          <Button type="button" size="sm" variant="ghost" onClick={() => open(space, { kind: "run", ref: detail.parent! })}>The run it is part of</Button>
        )}
        {going && detail.here && <Stop flow={flowId} />}
        <IconButton label={map ? "Show it as a conversation" : "Show it as a map"} aria-pressed={map} onClick={() => setMap(!map)}>
          {map ? <MessageSquare /> : <GitBranch />}
        </IconButton>
      </header>
      <div className="min-h-0 flex-1">
        {map ? <RunMap flowId={flowId} space={space} waiting={detail.state === "blocked"} /> : (
          <Follow footer={
            <>
              <Requests flow={flowId} focused={focused} />
              {going && !detail.here && <p className="text-label text-muted-foreground">Another program runs this. Stop it or answer it there.</p>}
              {!going && !detail.parent && <Next detail={detail} space={space} />}
            </>
          }>
            <Given detail={detail} />
            <Thread items={items} going={going} space={space} whole />
            {end && detail.status === "completed" ? <Row line="end" className="min-h-8 pb-2"><Results results={end.results} space={space} /></Row> : detail.state === "blocked" && going ? <Row line="wait" className="min-h-6 flex-1" /> : <div className="min-h-8" />}
          </Follow>
        )}
      </div>
    </div>
  );
}

/** What the run was started with, where a chat shows the message. */
function Given({ detail }: { detail: RunDetail }) {
  const inputs = Object.entries(detail.inputs).filter(([, value]) => value.trim());
  if (!inputs.length) return null;
  return (
    <Row mark="you" line="from" className="pb-5 [--at:32px]"><dl className="grid gap-1.5">
      {inputs.map(([name, value]) => (
        <div key={name}>
          <dt className="text-label text-muted-foreground">{name}</dt>
          <dd className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words text-read font-medium leading-relaxed">{value}</dd>
        </div>
      ))}
    </dl></Row>
  );
}

function Stop({ flow }: { flow: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button type="button" size="sm" variant="outline" disabled={busy}
      onClick={() => { setBusy(true); void act(api.stopRun(flow)).finally(() => setBusy(false)); }}>
      <Square className="size-3" /> {busy ? "Stopping…" : "Stop"}
    </Button>
  );
}

export const FIX = "This run failed. Find the cause and fix it.";

/** Where a run that ended can go from here. */
function Next({ detail, space }: { detail: RunDetail; space: string }) {
  const [busy, setBusy] = useState(false);
  const known = useWorkflows(space)?.find((w) => w.name === detail.workflow);
  const failed = detail.status === "failed" || detail.status === "crashed";
  const go = async (work: Promise<unknown>) => {
    setBusy(true);
    await work;
    setBusy(false);
  };
  const again = () => {
    const { [known?.main ?? ""]: text = "", ...inputs } = detail.inputs;
    return chatAboutRun(space, detail.flow, { text, inputs }, "tab", detail.workflow);
  };
  return (
    <div className="flex flex-wrap gap-2">
      {failed && (
        <>
          <Button type="button" size="sm" disabled={busy} onClick={() => void go(chatAboutRun(space, detail.flow, { text: FIX }, "tab"))}>
            <Bot className="size-3.5" /> Fix with an agent
          </Button>
          <Button type="button" size="sm" variant="outline" title="Keeps the steps that are done" disabled={busy}
            onClick={() => void go(act(api.resumeRun(detail.flow)))}>
            <RotateCcw className="size-3.5" /> Continue
          </Button>
        </>
      )}
      {!failed && (
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void go(chatAboutRun(space, detail.flow, {}, "tab"))}>
          <Bot className="size-3.5" /> Ask an agent about it
        </Button>
      )}
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void go(again())}>
        <Play className="size-3.5" /> Run again
      </Button>
    </div>
  );
}

function RunMap({ flowId, space, waiting }: { flowId: string; space: string; waiting: boolean }) {
  const [task, setTask] = useState<string>();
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
      <RunDetails flowId={flowId} asked={task} onTask={setTask} waiting={waiting} inWorkspace />
    </div>
  );
}
