import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { HERE } from "@/config/env";
import { useNotify } from "@/layout/NotifyToggle";
import { act, usePrefs } from "./actions";
import { api, type WorkSettings } from "./api";
import { AtLogin } from "./AtLogin";
import { Plans } from "./Meter";
import { showShortcuts } from "./Shortcuts";
import { Tools } from "./Tools";
import { isTouch } from "./ui";

const DAYS = [3, 7, 14, 30];

/** What holds for the whole workspace, on every device. */
export default function Settings({ onClose }: { onClose: () => void }) {
  const [now, setNow] = useState<WorkSettings>();
  const apart = usePrefs((s) => s.apart);
  const notices = useNotify();
  useEffect(() => { void act(api.settings()).then(setNow); }, []);
  const change = async (one: Partial<WorkSettings>) => {
    const next = await act(api.changeSettings(one));
    if (next) setNow(next);
  };
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[92dvh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>For this computer, and every device that opens it.</DialogDescription>
        </DialogHeader>
        {!now && <p role="status" className="text-body text-muted-foreground">Looking…</p>}
        {now && (
          <div className="grid min-w-0 gap-5">
            {HERE && <AtLogin />}
            {now.canStayAwake && (
              <label className="flex items-start gap-2 text-body pointer-coarse:min-h-11">
                <input type="checkbox" checked={now.keepAwake} onChange={(e) => void change({ keepAwake: e.target.checked })} className="mt-0.5 accent-primary" />
                <span>Keep this computer awake while a flow works
                  <span className="block text-label text-muted-foreground">The screen may still turn off. A laptop that is closed sleeps anyway.</span>
                </span>
              </label>
            )}
            <label className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-body">
              <span className="min-w-0 flex-1 basis-60">Move quiet flows to the archive
                <span className="block text-label text-muted-foreground">Not pinned ones, nor those you have not looked at yet.</span>
              </span>
              <select value={now.archiveAfter ?? ""} onChange={(e) => void change({ archiveAfter: Number(e.target.value) || null })}
                className="h-9 rounded-sm border border-border-strong bg-background px-2 text-sm outline-none focus-visible:border-primary pointer-coarse:h-11">
                {DAYS.map((days) => <option key={days} value={days}>After {days} days</option>)}
                <option value="">Never</option>
              </select>
            </label>
            <label className="flex items-start gap-2 text-body pointer-coarse:min-h-11">
              <input type="checkbox" checked={now.tidyWorktrees} onChange={(e) => void change({ tidyWorktrees: e.target.checked })} className="mt-0.5 accent-primary" />
              <span>Delete a flow's worktree when it goes to the archive
                <span className="block text-label text-muted-foreground">Only when all is committed. Files that git ignores go too. The worktree comes back when you open the flow.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-body pointer-coarse:min-h-11">
              <input type="checkbox" checked={apart} onChange={(e) => usePrefs.setState({ apart: e.target.checked })} className="mt-0.5 accent-primary" />
              <span>Start each new flow in a worktree of its own
                <span className="block text-label text-muted-foreground">On this device. You can choose otherwise for each flow, under its first message.</span>
              </span>
            </label>
            {/* A phone has its own, in the menu of the list. */}
            {!isTouch() && notices.supported && (
              <label className="flex items-start gap-2 text-body">
                <input type="checkbox" checked={notices.on} onChange={() => void notices.toggle()} className="mt-0.5 accent-primary" />
                <span>Tell me when a flow needs me or ends
                  <span className="block text-label text-muted-foreground">On this device, while Atelier is open and you look at something else.</span>
                </span>
              </label>
            )}
            {!isTouch() && (
              <button type="button" onClick={() => { onClose(); showShortcuts(); }} className="flex min-h-8 items-center gap-2 text-left text-body hover:text-primary">
                <span className="flex-1">Keyboard shortcuts<span className="block text-label text-muted-foreground">See them all, and choose your own.</span></span>
                <ChevronRight className="size-4 text-muted-foreground" />
              </button>
            )}
            <Plans />
            <Tools />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
