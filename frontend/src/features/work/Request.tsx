import { useCallback, useState } from "react";
import { Archive, Bot, ChevronDown, CircleCheck, CircleX, Eye, GitMerge, GitPullRequest, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/cn";
import { act } from "./actions";
import { api, type PullRequest } from "./api";
import { useData, usePoll } from "./data";
import { IconButton, Menu } from "./ui";

/** The pull request of a folder's branch, read again while the page is on screen. */
export function useRequest(space: string, repo: string, on = true) {
  const [request, setRequest] = useState<PullRequest | null>();
  const stamp = useData((s) => s.stamp);
  const read = useCallback(() => {
    api.pullRequest(space, repo).then((found) => setRequest(found.pullRequest), () => setRequest(null));
  }, [space, repo, stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  const runs = request?.checks.some((check) => check.state === "running");
  usePoll(read, runs ? 20_000 : 60_000, on);
  return { request: on ? request : null, read };
}

const REVIEWS = { approved: "Approved", changes: "Changes asked", needed: "Needs a review" };
const MERGES = [["squash", "Squash and merge", "One commit"], ["merge", "Create a merge commit", "Keeps every commit"], ["rebase", "Rebase and merge", "Every commit, in one line"]] as const;
const button = "inline-flex min-h-7 items-center gap-1 rounded-sm px-1.5 text-label hover:bg-muted disabled:opacity-40 pointer-coarse:min-h-10 [&_svg]:size-3.5";

function Checks({ checks }: { checks: PullRequest["checks"] }) {
  if (!checks.length) return null;
  const count = (state: string) => checks.filter((check) => check.state === state).length;
  const failed = count("failed");
  const running = count("running");
  return (
    <Menu label="Checks" heading="Checks" items={checks.map((check) => ({
      label: check.name,
      icon: check.state === "failed" ? <CircleX className="text-destructive" /> : check.state === "running" ? <LoaderCircle className="animate-spin text-primary" /> : <CircleCheck className="text-ok" />,
      onSelect: () => { if (check.url) window.open(check.url, "_blank", "noopener"); },
    }))}>
      <button type="button" className={cn(button, failed ? "text-destructive" : "text-muted-foreground")}>
        {failed ? <><CircleX /> {failed} failed</> : running ? <><LoaderCircle className="animate-spin" /> {checks.length - running} of {checks.length} done</> : <><CircleCheck className="text-ok" /> Checks passed</>}
      </button>
    </Menu>
  );
}

/** How a pull request stands, and what can be done about it. */
export function RequestStrip({ request, space, repo, minds, onMinds, onFix, onDone, onChange, className }: {
  request: PullRequest; space: string; repo: string;
  /** A flow looks after it. Without `onMinds`, no flow is here to do so. */
  minds?: boolean; onMinds?: (on: boolean) => void;
  onFix?: (text: string) => Promise<unknown>;
  /** Puts the flow away once the pull request is merged. */
  onDone?: () => void;
  onChange: () => void;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const opened = request.state === "OPEN";
  const wait = request.checks.some((check) => check.state === "running");
  const go = async (work: Promise<unknown>, said?: string) => {
    setBusy(true);
    if (await act(work.then(() => true)) && said) { toast.success(said); onChange(); }
    setBusy(false);
  };
  const merge = (method: "squash" | "merge" | "rebase", name: string) => {
    if (!window.confirm(`${name}: pull request #${request.number}, “${request.title}”${wait ? ", once its checks pass" : ""}?`)) return;
    void go(api.mergePullRequest(space, repo, method, request.head, wait), wait ? "It will be merged once its checks pass" : `Merged #${request.number}`);
  };
  return (
    <section aria-label={`Pull request ${request.number}`} className={cn("flex flex-wrap items-center gap-x-1 text-label", className)}>
      <a href={request.url} target="_blank" rel="noreferrer" title={request.title}
        className="flex min-h-7 min-w-0 flex-1 basis-40 items-center gap-2 rounded-sm text-primary hover:underline pointer-coarse:min-h-10">
        <GitPullRequest className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">#{request.number} {request.title}</span>
      </a>
      {!opened && <span className="px-2 text-muted-foreground">{request.state === "MERGED" ? "Merged" : "Closed"}</span>}
      {request.state === "MERGED" && onDone && <button type="button" className={cn(button, "text-primary")} onClick={onDone}><Archive /> Archive this flow</button>}
      {opened && (
        <span className="flex flex-wrap items-center">
          {request.conflicts && <span className="px-1.5 text-destructive">Conflicts</span>}
          {request.review && <span className={cn("px-1.5", request.review === "changes" ? "text-warning" : request.review === "approved" ? "text-ok" : "text-muted-foreground")}>{REVIEWS[request.review]}</span>}
          <Checks checks={request.checks} />
          {request.fix && onFix && <button type="button" className={cn(button, "text-primary")} disabled={busy} onClick={() => void go(onFix(request.fix!))}><Bot /> Fix it</button>}
          {onMinds && (
            <IconButton label={minds ? "The agent looks after this pull request. Stop that" : "Let the agent look after it: fix failed checks and answer reviews"}
              aria-pressed={!!minds} onClick={() => onMinds(!minds)} className={cn(minds && "text-primary!")}><Eye /></IconButton>
          )}
          {request.draft ? (
            <button type="button" disabled={busy} className={button} onClick={() => void go(api.readyPullRequest(space, repo), "It is ready for review")}>Draft. Mark as ready</button>
          ) : (
            <Menu label="Merge" align="end" heading={wait ? "Merge once the checks pass" : request.fix ? "It is not in order yet" : "Merge"} items={MERGES.map(([method, name, hint]) => ({
              label: name, hint, disabled: request.conflicts, onSelect: () => merge(method, name),
            }))}>
              <button type="button" aria-label="Merge" disabled={busy} className={button}><GitMerge /> <span className="max-sm:hidden">Merge</span><ChevronDown className="size-3!" /></button>
            </Menu>
          )}
        </span>
      )}
    </section>
  );
}
