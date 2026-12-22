import { useEffect, useState } from "react";
import { BASE_URL, fetchJson } from "@/services/client";
import type { Conduit } from "@/types/conduit";

interface LaunchPreview {
  runPath: string;
  recipePath: string;
  source: "global" | "project";
  launchDigest: string;
  effects: string[];
  timezone: string;
}

interface State {
  key: string;
  data?: LaunchPreview;
  error?: string;
}

/** A response for an older path must never enable the current button. */
export function useLaunchPreview(conduit: Conduit | undefined, path: string, schedule = false, mobile = false) {
  const scope = conduit?.recipeScope;
  const name = conduit?.name;
  const [state, setState] = useState<State>();
  const key = JSON.stringify([scope, name, path, schedule, mobile]);
  useEffect(() => {
    if (!scope || !name || !path.trim()) return;
    let active = true;
    const timeout = window.setTimeout(() => {
      fetchJson<LaunchPreview>(
        BASE_URL + (mobile ? "/mobile" : "") + "/conduits/" + encodeURIComponent(name) + "/preview",
        { recipeScope: scope, runPath: path, schedule },
      ).then(data => {
        if (active) setState({ key, data });
      }).catch(error => {
        if (active) setState({ key, error: error instanceof Error ? error.message : "Review unavailable" });
      });
    }, 180);
    return () => { active = false; window.clearTimeout(timeout); };
  }, [scope, name, key, path, schedule, mobile]);
  const current = state?.key === key ? state : undefined;
  const data = current?.data;
  return {
    ready: !scope || !!data?.launchDigest,
    data,
    panel: !scope ? null : <section aria-label="Review before launch" className="mt-4 space-y-2 rounded-md border border-border p-3 text-sm text-muted-foreground [overflow-wrap:anywhere]">
      {current?.error ? <div role="alert" className="text-destructive">{current.error}</div> :
        !data ? <div role="status">{path.trim() ? "Checking the project…" : "Choose a working folder."}</div> :
        <>
          {data.runPath !== path.trim() && <div>Runs in <code className="text-foreground">{data.runPath}</code></div>}
          <div>
            {data.source === "global" ? "Global" : "Project"} recipe{" "}
            <code title={data.recipePath}>{data.recipePath.replace(data.runPath + "/", "")}</code>
          </div>
          {data.effects.map((line, index) => <div key={index} className="whitespace-pre-wrap font-mono text-xs">{line}</div>)}
          {data.effects.some(line => line.includes("harness:")) && <div>Agents can send data to your provider and use paid quota.</div>}
          {schedule && <div>Schedules run unattended. Inputs are saved on this computer. Review changes before rescheduling.</div>}
        </>}
    </section>,
  };
}
