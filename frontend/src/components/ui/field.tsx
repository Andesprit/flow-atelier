import type { ReactNode } from "react";

/** Something to fill in: its name, the control, and a word on it. `plain` for one that holds more than one control. */
export function Field({ label, hint, plain, end, children }: {
  label: string; hint?: ReactNode; plain?: boolean; end?: ReactNode; children: ReactNode;
}) {
  const Tag = plain ? "div" : "label";
  return (
    <div className="relative">
      <Tag role={plain ? "group" : undefined} aria-label={plain ? label : undefined} className="block">
        <span className="mb-1 block text-label font-medium leading-6">{label}</span>
        {children}
      </Tag>
      {/* Outside of the label, which would press it. */}
      {end && <div className="absolute top-0 right-0">{end}</div>}
      {hint && <p className="mt-1 text-label leading-snug text-muted-foreground">{hint}</p>}
    </div>
  );
}

const BOX = "w-full rounded-sm border border-border bg-background text-foreground transition-colors hover:border-border-strong focus-visible:outline-2 focus-visible:outline-primary";
export const TEXT = `${BOX} field-sizing-content min-h-16 max-h-[50vh] resize-y px-3 py-2 text-body leading-normal placeholder:text-muted-foreground`;
export const CHOICE = `${BOX} h-9 px-2 text-body pointer-coarse:h-11`;
export const CHECK = "flex cursor-pointer items-start gap-2 text-body leading-snug pointer-coarse:min-h-11 [&>input]:mt-0.5";
