import { useState } from "react";
import { Bell, BellOff } from "lucide-react";
import { toast } from "sonner";
import { notificationsOn } from "@/hooks/useRunNotifications";
import { NOTIFY_STORAGE_KEY } from "@/constants/dashboard";
import { cn } from "@lib/cn";

/**
 * Opt in to desktop notifications for runs. The browser's permission prompt
 * only ever appears from `toggle`, on a click, never from a run or a page load.
 */
export function useNotify() {
  const [on, setOn] = useState(notificationsOn);
  const toggle = async () => {
    if (on) {
      // Only the local choice; the browser permission is the person's to keep.
      localStorage.removeItem(NOTIFY_STORAGE_KEY);
      setOn(false);
      return;
    }
    const permission =
      Notification.permission === "default"
        ? await Notification.requestPermission()
        : Notification.permission;
    if (permission === "granted") {
      localStorage.setItem(NOTIFY_STORAGE_KEY, "1");
      setOn(true);
      toast.success("You'll be notified when a run finishes or waits on you");
    } else if (permission === "denied") {
      toast.error("Notifications are blocked for this site in your browser settings");
    }
    // A dismissed prompt leaves the permission undecided: stay off, say nothing.
  };
  return {
    // Missing in iOS Safari outside a home-screen app, and on a page served over plain http on a LAN address.
    supported: typeof Notification !== "undefined",
    on,
    toggle,
  };
}

export function NotifyToggle({ className }: { className?: string }) {
  const { supported, on, toggle } = useNotify();
  if (!supported) return null;

  const label = on
    ? "Turn off run notifications"
    : "Notify me when a run finishes or waits on me";

  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={on}
      aria-label={label}
      title={label}
      data-testid="notify-toggle"
      className={cn(
        "inline-flex size-11 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground lg:size-8 pointer-coarse:size-11 focus-visible:outline-2 focus-visible:outline-primary",
        on && "text-primary",
        className,
      )}
    >
      {on ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
    </button>
  );
}
