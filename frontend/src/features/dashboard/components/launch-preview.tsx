import { useEffect, useState } from "react";
import { BASE_URL, fetchJson } from "@/services/client";
import type { Conduit } from "@/types/conduit";
import { toolLabel } from "@/constants/tools";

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

const MAY: Record<string, string> = { full: "can do everything", edits: "can read and change files", "read-only": "can only read" };

/** One step, from a line like `name.step · harness:codex · full (inherited)` and the text it runs. */
function stepOf(line: string, workflow: string) {
  const [head, ...text] = line.split("\n");
  const [path, tool = "", may = ""] = head.split(" · ");
  const agent = tool.startsWith("harness:") && toolLabel(tool);
  return {
    name: path.startsWith(workflow + ".") ? path.slice(workflow.length + 1) : path,
    does: agent ? `${agent}, ${MAY[may.split(" ")[0]] ?? may}` : tool === "Shell" ? "Command" : tool === "Approval required" ? "Goes on only when you say yes" : tool === "Question" ? "Asks you" : [tool, may].filter(Boolean).join(", "),
    text: text.join("\n"),
  };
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
    panel: !scope ? null : <section aria-label="Review before launch" className="grid gap-2 rounded-md bg-field p-3 text-label text-muted-foreground [overflow-wrap:anywhere]">
      {current?.error ? <div role="alert" className="text-destructive">{current.error}</div> :
        !data ? <div role="status">{path.trim() ? "Checking the folder…" : "Choose a folder."}</div> :
        <>
          <div>
            <h3 className="text-label font-semibold text-foreground">What it will do</h3>
            {data.runPath !== path.trim() && <div>Runs in <code className="text-foreground">{data.runPath}</code></div>}
            <span title={data.recipePath}>{data.source === "global" ? "Global" : "Project"} workflow, {data.recipePath.replace(data.runPath + "/", "")}</span>
          </div>
          {data.effects.map((line, index) => {
            const { name, does, text } = stepOf(line, conduit.name);
            return (
              <div key={index}>
                <div><span className="font-medium text-foreground">{name}</span> {does}</div>
                {text && <pre className="mt-0.5 line-clamp-6 whitespace-pre-wrap font-mono text-mini">{text}</pre>}
              </div>
            );
          })}
          {data.effects.some(line => line.includes(" · Shell · ")) && <div>Commands can change files and use the network.</div>}
          {data.effects.some(line => line.includes("harness:")) && <div>Agents can send data to your provider and use paid quota.</div>}
          {schedule && <div>It runs on its own. Its inputs are saved on this computer. Schedule it again after you change the workflow.</div>}
        </>}
    </section>,
  };
}
