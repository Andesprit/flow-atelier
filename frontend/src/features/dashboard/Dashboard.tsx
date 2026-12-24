import { useState, useEffect, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import { PencilRuler, Plus } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/cn";
import { FlowMap, FlowThumb } from "@/features/flow/FlowMap";
import { ChatPanel } from "@/features/dashboard/components/chat-panel";
import { ConduitPicker } from "@/features/dashboard/components/conduit-picker";
import { InputForm } from "@/features/dashboard/components/input-form";
import { FlowHistory } from "@/features/dashboard/components/flow-history";
import { Button } from "@/components/ui/button";
import { useConduits, getConduitSync } from "@/services/ConduitProvider";
import { BASE_URL } from "@/config/env";
import { SELECTED_CONDUIT_STORAGE_KEY } from "@/constants/dashboard";
import { openRunState, useDashboardRuns } from "@/context/LiveRunsContext";
import { fetchSchedules } from "@/services/conduits";
import { createSchedule, deleteSchedule } from "@/services/api/schedules";
import { ScheduleDialog } from "@/features/dashboard/components/schedule-dialog";
import type { ScheduleConfig, ScheduledJob } from "@/types/schedule";

/** A line that parts and joins, for the empty page. */
const EXAMPLE = [
  { name: "a", dependsOn: [] }, { name: "b", dependsOn: ["a"] }, { name: "c", dependsOn: ["a"] }, { name: "d", dependsOn: ["b", "c"] },
];

export default function Dashboard() {
  const { conduits, broken, loading, error, refresh } = useConduits();
  const chosenRef = useRef<HTMLElement>(null);
  // Only the selection is persisted by default, scoped to this workspace.
  const [selected, setSelected] = useState(
    () => localStorage.getItem(SELECTED_CONDUIT_STORAGE_KEY) ?? conduits[0]?.name ?? "",
  );
  const [scheduledJobs, setScheduledJobs] = useState<ScheduledJob[]>([]);
  const [addScheduleOpen, setAddScheduleOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  // A key as well as the id, so asking again for the same run (the top-bar link
  // to running work) reopens a drawer the person closed.
  const [autoOpen, setAutoOpen] = useState<{ flowId: string; key: string } | undefined>();
  const location = useLocation();
  const conduit = getConduitSync(selected, conduits) ?? conduits[0];

  const { run, cancel, resume, answerHITL, answerAgentInput, liveRuns } = useDashboardRuns({
    onFlowComplete: () => {
      setRefreshKey((k) => k + 1);
    },
    // Runs the user started here — scheduled runs arrive as their own message
    // type, so a background schedule firing never pops the drawer open.
    onFlowStarted: (flowId) => setAutoOpen({ flowId, key: flowId }),
  });

  // Display intent only: it opens the run's drawer and never starts, resumes or
  // re-runs anything, so Back, Forward and reload are safe.
  const openFlowId = openRunState(location.state);
  useEffect(() => {
    if (openFlowId) setAutoOpen({ flowId: openFlowId, key: location.key });
  }, [openFlowId, location.key]);

  // When the API is unreachable both fetches fail for the same reason, and the
  // conduits failure already renders a full cause-level message inline; a
  // second toast repeating it is noise. The two requests race, so we can't
  // decide at rejection time — the conduits result may not be in yet. Record
  // the failure and let an effect fire the toast only once the conduits load
  // has resolved, and only if it resolved successfully.
  const [schedulesFailed, setSchedulesFailed] = useState(false);
  useEffect(() => {
    if (schedulesFailed && !loading && !error) {
      toast.error("Couldn't load schedules", { id: "schedules-load" });
      setSchedulesFailed(false);
    }
  }, [schedulesFailed, loading, error]);

  const refreshAll = () => {
    setRefreshKey((k) => k + 1);
    fetchSchedules()
      .then(setScheduledJobs)
      .catch(() => setSchedulesFailed(true));
  };

  useEffect(() => {
    let ignore = false;
    fetchSchedules()
      .then((jobs) => {
        if (!ignore) setScheduledJobs(jobs);
      })
      .catch(() => {
        if (!ignore) setSchedulesFailed(true);
      });
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    if (conduits.length > 0 && !conduits.find((c) => c.name === selected)) {
      setSelected(conduits[0].name);
    }
  }, [conduits, selected]);

  useEffect(() => {
    if (conduit) localStorage.setItem(SELECTED_CONDUIT_STORAGE_KEY, conduit.name);
  }, [conduit]);

  const handleSchedule = (inputs: Record<string, string>, config: ScheduleConfig, scheduleConduitName?: string, runPath?: string, launchDigest?: string) => {
    const conduitName = scheduleConduitName ?? conduit.name;

    createSchedule({
      conduitName,
      inputs,
      runPath,
      launchDigest,
      schedule: config,
    })
      .then((job) => {
        setScheduledJobs((prev) => [job, ...prev]);
        refreshAll();
        toast.success(`Scheduled ${job.schedule.name || conduitName}`);
      })
      .catch((e) => {
        toast.error(e instanceof Error ? e.message : "Failed to create schedule");
      });
  };

  const handleDeleteJob = (id: string) => {
    const job = scheduledJobs.find((j) => j.id === id);
    deleteSchedule(id).then(() => {
      setScheduledJobs((prev) => prev.filter((j) => j.id !== id));
      refreshAll();
      toast.success(`Deleted schedule ${job?.schedule.name || job?.conduitName || ""}`);
    }).catch(() => {
      toast.error("Failed to delete schedule");
    });
  };

  const startRun = (conduitName: string, inputs: Record<string, string>, runPath: string, digest?: string) => {
    run(conduitName, inputs, runPath, digest);
    toast.success(`${conduitName} starts`);
  };

  const handleRun = (inputs: Record<string, string>, runPath: string, digest?: string) =>
    startRun(conduit.name, inputs, runPath, digest);

  const handleResume = (flowId: string, conduitName?: string) => {
    resume(flowId, conduitName);
    toast.success("Resuming the run");
  };

  const none = !loading && !error && conduits.length === 0;
  const pick = (name: string) => {
    setSelected(name);
    // Where it is all one column, what was chosen is further down.
    if (window.matchMedia("(max-width: 1023px)").matches) chosenRef.current?.scrollIntoView?.({ behavior: "smooth" });
  };

  return (
    <div data-route="dashboard" className="flex min-h-full flex-col lg:h-full">
      <header className="flow-sky flex shrink-0 items-center gap-3 border-b px-4 lg:px-5">
        <h1 className="text-panel font-semibold">Workflows</h1>
        <Link to="/launch" className="ml-auto inline-flex min-h-11 items-center whitespace-nowrap text-body text-primary lg:hidden">Mobile launcher</Link>
        <Button asChild size="sm" variant="outline" className="lg:ml-auto"><Link to="/designer" state={{ create: true }}><Plus className="size-4" aria-hidden /> <span>New<span className="max-sm:sr-only"> workflow</span></span></Link></Button>
      </header>

      {error ? (
        <div data-testid="dashboard-error" className="mx-auto max-w-[560px] px-4 py-16">
          <h2 className="text-panel font-semibold">Flow Atelier does not answer</h2>
          <p className="mt-2 text-body text-muted-foreground">
            This page asked <code className="font-mono text-label text-foreground">{BASE_URL}</code>. Check that the server runs, then try again.
          </p>
          <details className="mt-3">
            <summary className="cursor-pointer text-label text-muted-foreground hover:text-foreground">Details</summary>
            <p className="mt-1 break-words font-mono text-mini leading-relaxed text-muted-foreground">{error}</p>
          </details>
          <Button variant="outline" onClick={refresh} className="mt-5">Try again</Button>
        </div>
      ) : loading ? (
        <p data-testid="dashboard-loading" role="status" className="p-6 text-body text-muted-foreground">Reading the workflows…</p>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[272px_minmax(0,1fr)] xl:grid-cols-[288px_minmax(0,1fr)_352px]" data-testid="dashboard-main">
          {(conduits.length > 0 || broken.length > 0) && (
            <nav aria-label="Workflows" className="border-border p-3 max-lg:border-b lg:overflow-y-auto lg:border-r">
              <ConduitPicker selected={selected} onSelect={pick} />
            </nav>
          )}
          {/* Between the two widths the runs come under the workflow, and both scroll as one. */}
          <div className="contents lg:max-xl:block lg:max-xl:overflow-y-auto">
            <section ref={chosenRef} aria-label="Chosen workflow" className={cn("@container px-4 py-6 sm:px-8 xl:overflow-y-auto", none && !broken.length && "xl:col-span-2")}>
              {conduit ? (
                <>
                  <h2 className="break-words text-head font-semibold leading-tight">{conduit.name}</h2>
                  <p className="mt-1 max-w-[70ch] whitespace-pre-line text-body text-muted-foreground">{conduit.description}</p>
                  <div className="mt-6 grid gap-x-10 gap-y-8 @2xl:grid-cols-[minmax(300px,1fr)_fit-content(52%)]">
                    <InputForm conduit={conduit} onRun={handleRun} onSchedule={handleSchedule} />
                    <div className="min-w-0">
                      <FlowMap steps={conduit.tasks} />
                      <Button asChild size="sm" variant="ghost" className="mt-2 -ml-1 text-muted-foreground"><Link to="/designer" state={{ open: conduit.name }}><PencilRuler className="size-3.5" aria-hidden /> Change it</Link></Button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="mx-auto max-w-[44ch] py-12">
                  <FlowThumb steps={EXAMPLE} className="-ml-4 size-28" />
                  <h2 className="mt-3 text-head font-semibold">Make your first workflow</h2>
                  <p className="mt-1 text-body text-muted-foreground">A workflow is a line of steps: commands, agents and questions to you. It can part in two and come together again.</p>
                  <Button asChild className="mt-4"><Link to="/designer" state={{ create: true }}>Open the Designer</Link></Button>
                </div>
              )}
              <ChatPanel />
            </section>
            <div className="border-border px-4 py-5 max-xl:border-t sm:px-8 xl:overflow-y-auto xl:border-l xl:px-5">
              <FlowHistory
                scheduledJobs={scheduledJobs}
                onDeleteJob={handleDeleteJob}
                onAddSchedule={() => setAddScheduleOpen(true)}
                refreshKey={refreshKey}
                autoOpenFlowId={autoOpen?.flowId}
                autoOpenKey={autoOpen?.key}
                liveRuns={liveRuns}
                onRespondToHitl={answerHITL}
                onAnswerAgentInput={answerAgentInput}
                onCancelRun={cancel}
                onResumeRun={handleResume}
                onRunAgain={startRun}
              />
            </div>
          </div>
        </div>
      )}

      <ScheduleDialog
        conduitName=""
        open={addScheduleOpen}
        onOpenChange={setAddScheduleOpen}
        onConfirm={(config, name, inputs, runPath, digest) => handleSchedule(inputs, config, name, runPath, digest)}
      />
    </div>
  );
}
