import { useEffect, useState, type ReactNode } from "react";
import { Gauge } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/cn";
import { act } from "./actions";
import { api, type Limits } from "./api";
import { sayWhen } from "./Later";
import type { ChatDetail, PlanLimit } from "./types";
import { ago } from "./ui";

/** From here on a person should know. */
const HIGH = 0.8;

/** A limit in a few words, such as "Weekly 77%". */
export const short = (limit: PlanLimit) => `${limit.name.replace(/ limit$/i, "")} ${limit.used === null ? limit.status.replace("_", " ") : `${Math.round(limit.used * 100)}%`}`;

function Bar({ name, share, children }: { name: string; share: number | null; children?: ReactNode }) {
  const percent = share === null ? null : Math.min(100, Math.round(share * 100));
  return (
    <div className="text-body">
      <p className="flex justify-between gap-3"><span className="min-w-0 truncate">{name}</span>
        {percent !== null && <span className={cn("shrink-0 tabular-nums", share! >= HIGH && "text-warning")}>{percent}% used</span>}
      </p>
      {percent !== null && (
        <div role="meter" aria-label={name} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
          <div className={cn("h-full rounded-full", share! >= HIGH ? "bg-warning" : "bg-primary")} style={{ width: `${percent}%` }} />
        </div>
      )}
      {children && <p className="mt-0.5 text-label text-muted-foreground">{children}</p>}
    </div>
  );
}

const Limit = ({ limit }: { limit: PlanLimit }) => (
  <Bar name={limit.name} share={limit.used}>
    {limit.resets ? `Starts again ${sayWhen(limit.resets)}` : limit.used === null && limit.status.replace("_", " ")}
  </Bar>
);

/** How full the agent's memory is, and what is left of the person's plan with it. */
export function Meter({ chat, className }: { chat: ChatDetail; className: string }) {
  const [opened, setOpened] = useState(false);
  const { usage } = chat;
  const plan = chat.plan?.length ? chat.plan : usage?.plan ?? [];
  const full = usage?.size ? usage.used / usage.size : null;
  if (full === null && !plan.length) return null;
  const tight = plan.filter((limit) => (limit.used ?? 0) >= HIGH).sort((a, b) => b.used! - a.used!)[0];
  const shorter = chat.commands.some((command) => command.name === "compact");
  const words = tight ? short(tight) : full !== null ? `${Math.round(full * 100)}% full` : "";
  return (
    <Popover open={opened} onOpenChange={setOpened}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`What is left${words && `: ${words}`}`} title="What is left" className={cn(className, "tabular-nums", (tight || (full ?? 0) >= HIGH) && "text-warning")}>
          {words || <Gauge />}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="What is left" className="grid w-72 gap-3 p-3">
        {full !== null && (
          <Bar name="Memory of this flow" share={full}>
            {usage!.used.toLocaleString("en")} of {usage!.size.toLocaleString("en")} tokens{usage!.cost ? ` · cost so far ${usage!.cost.toFixed(2)}` : ""}
          </Bar>
        )}
        {full !== null && shorter && chat.state !== "working" && chat.state !== "blocked" && (
          <Button type="button" size="sm" variant="outline" title="The agent writes down what matters and forgets the rest"
            onClick={() => { setOpened(false); void act(api.sendMessage(chat.id, { text: "/compact" })); }}>
            Make room in its memory
          </Button>
        )}
        {plan.length > 0 && <p className="border-t border-border pt-2.5 text-label text-muted-foreground first:border-0 first:pt-0">Your plan with {chat.harness}</p>}
        {plan.map((limit) => <Limit key={limit.name} limit={limit} />)}
      </PopoverContent>
    </Popover>
  );
}

/** What is left of every plan, for the settings. */
export function Plans() {
  const [known, setKnown] = useState<Limits[]>();
  const [busy, setBusy] = useState(false);
  useEffect(() => { void act(api.limits()).then(setKnown); }, []);
  const look = async () => {
    setBusy(true);
    const next = await act(api.lookAtLimits());
    if (next) setKnown(next);
    setBusy(false);
  };
  return (
    <section aria-label="Your plans" className="border-t border-border pt-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-sans text-body font-medium normal-case tracking-normal">What is left of your plans</h3>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void look()}>{busy ? "Asking…" : "Look now"}</Button>
      </div>
      {known && !known.length && <p className="mt-1 text-label text-muted-foreground">Agents tell it while they work. Looking now asks those you have used, and uses nothing of the plan.</p>}
      {known?.map((one) => (
        <div key={one.harness} className="mt-3 grid gap-2.5">
          <p className="text-label text-muted-foreground">{one.harness}, {ago(one.at)}</p>
          {one.limits.map((limit) => <Limit key={limit.name} limit={limit} />)}
        </div>
      ))}
    </section>
  );
}
