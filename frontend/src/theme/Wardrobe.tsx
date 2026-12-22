import { useRef, useState } from "react";
import { Download, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/cn";
import { dropTheme, keepTheme, useLook, useWorn, type Tone } from "./look";
import { dress, FONTS, isColour, isNight, PARTS, PICTURES, problems, readTheme, THEMES, type Part, type Theme } from "./themes";

const TONES: Record<Tone, string> = { auto: "Like my computer", light: "Light", dark: "Dark" };
const box = "h-9 w-full min-w-0 rounded-sm border border-border-strong bg-background px-2.5 text-body outline-none focus-visible:border-primary pointer-coarse:h-11";

/** Choose a theme, or make one. What is made shows on the whole page at once. */
export default function Wardrobe({ onClose }: { onClose: () => void }) {
  const draft = useLook((s) => s.draft);
  // Which of the person's own themes is being changed. A new one has no key yet.
  const [key, setKey] = useState<string>();
  const close = () => { useLook.setState({ draft: null }); onClose(); };
  return (
    <Sheet open onOpenChange={(next) => !next && close()}>
      <SheetContent side="right" aria-describedby={undefined} className="flex w-full flex-col gap-5 overflow-y-auto p-5 sm:max-w-sm">
        {draft ? <Make theme={draft} name={key} /> : <Choose onMake={(theme, own) => { setKey(own); useLook.setState({ draft: theme }); }} />}
      </SheetContent>
    </Sheet>
  );
}

function Tones() {
  const tone = useLook((s) => s.tone);
  return (
    <div role="radiogroup" aria-label="Light or dark" className="flex shrink-0 rounded-md bg-field p-1">
      {(Object.keys(TONES) as Tone[]).map((one) => (
        <button key={one} type="button" role="radio" aria-checked={tone === one} onClick={() => useLook.setState({ tone: one })}
          className="min-h-8 flex-auto rounded-sm px-2 text-body font-medium text-muted-foreground hover:text-foreground aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-sm pointer-coarse:min-h-11">
          {TONES[one]}
        </button>
      ))}
    </div>
  );
}

function Choose({ onMake }: { onMake: (theme: Theme, key?: string) => void }) {
  const { chosen, own } = useLook();
  const { theme: worn, dark } = useWorn();
  const files = useRef<HTMLInputElement>(null);
  const mine = own[chosen];
  const add = async (file?: File) => {
    if (!file) return;
    const theme = readTheme(await file.text());
    if (typeof theme === "string") return void toast.error(theme);
    keepTheme(theme);
    toast(`“${theme.name}” is added.`);
  };
  const save = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([`${JSON.stringify(worn, null, 2)}\n`], { type: "application/json" }));
    link.download = `${worn.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "theme"}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  const remove = () => {
    const theme = mine;
    dropTheme(chosen);
    toast(`“${theme.name}” is removed.`, { action: { label: "Undo", onClick: () => keepTheme(theme, chosen) } });
  };
  return (
    <>
      <SheetTitle className="font-display text-panel font-semibold">Themes</SheetTitle>
      <Tones />
      <div role="radiogroup" aria-label="Theme" className="grid grid-cols-2 gap-x-3 gap-y-4">
        {Object.entries({ ...THEMES, ...own }).map(([key, theme]) => (
          <button key={key} type="button" role="radio" aria-checked={key === chosen} onClick={() => useLook.setState({ chosen: key })} className="group/theme min-w-0 rounded-md text-left">
            <span className="block overflow-hidden rounded-md border border-border group-hover/theme:border-border-strong group-aria-checked/theme:ring-2 group-aria-checked/theme:ring-primary group-aria-checked/theme:ring-offset-2 group-aria-checked/theme:ring-offset-card">
              <Preview theme={theme} dark={dark} />
            </span>
            <span className={cn("mt-2 block truncate text-body", key === chosen && "font-semibold")}>{theme.name}</span>
          </button>
        ))}
      </div>
      {mine && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => onMake(mine, chosen)}><Pencil className="size-3.5" /> Change it</Button>
          <Button type="button" size="sm" variant="outline" onClick={save}><Download className="size-3.5" /> Save as a file</Button>
          <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={remove}><Trash2 className="size-3.5" /> Remove</Button>
        </div>
      )}
      <div className="grid gap-2 border-t border-border pt-5">
        <Button type="button" onClick={() => onMake({ ...worn, name: `My ${worn.name}`.slice(0, 30) })}><Plus className="size-4" /> Make your own</Button>
        <Button type="button" variant="outline" onClick={() => files.current?.click()}><Upload className="size-4" /> Add a theme file</Button>
        <input ref={files} type="file" accept=".json,application/json" hidden aria-label="Theme file" onChange={(e) => { void add(e.target.files?.[0]); e.target.value = ""; }} />
        <p className="mt-1 text-label text-muted-foreground">A theme is one small file. Send it to your team, and all of you see the same.</p>
      </div>
    </>
  );
}

/** Change a theme. It starts from the one that was on. */
function Make({ theme, name }: { theme: Theme; name?: string }) {
  const { dark } = useWorn();
  const tone = dark ? "dark" : "light";
  const set = (part: Partial<Theme>) => useLook.setState({ draft: { ...theme, ...part } });
  const wrong = problems(theme[tone]);
  const save = () => {
    const good = readTheme(JSON.stringify(theme));
    if (typeof good === "string") return void toast.error(good);
    keepTheme(good, name);
    toast(`“${good.name}” is saved.`);
  };
  return (
    <form className="contents" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <SheetTitle className="font-display text-panel font-semibold">Your theme</SheetTitle>
      <label className="grid gap-1.5 text-body">Name
        <Input value={theme.name} maxLength={30} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <div className="grid gap-2">
        <Tones />
        <p className="text-label text-muted-foreground">A theme has colours for light and for dark. These are the {tone} ones.</p>
      </div>
      <fieldset className="grid gap-1.5">
        <legend className="sr-only">Colours for {tone}</legend>
        {(Object.keys(PARTS) as Part[]).filter((part) => part !== "land" || theme.picture !== "none").map((part) => (
          <Shade key={`${tone} ${part}`} label={PARTS[part]} value={theme[tone][part]} onValue={(value) => set({ [tone]: { ...theme[tone], [part]: value } })} />
        ))}
      </fieldset>
      {wrong.length > 0 && <p role="status" className="rounded-md bg-ask px-3 py-2 text-body">{wrong.join(" ")}</p>}
      <div className="grid gap-3">
        <label className="grid grid-cols-[5rem_1fr] items-center gap-3 text-body">Picture
          <select value={theme.picture} onChange={(e) => set({ picture: e.target.value as Theme["picture"] })} className={box}>
            {Object.entries(PICTURES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label className="grid grid-cols-[5rem_1fr] items-center gap-3 text-body">Font
          <select value={theme.font} onChange={(e) => set({ font: e.target.value as Theme["font"] })} className={box}>
            {Object.keys(FONTS).map((key) => <option key={key} value={key}>{key === "System" ? "Your computer's own" : key}</option>)}
          </select>
        </label>
        <label className="grid grid-cols-[5rem_1fr] items-center gap-3 text-body">Corners
          <input type="range" min={0} max={18} value={theme.corner} onChange={(e) => set({ corner: Number(e.target.value) })} className="w-full pointer-coarse:h-11" />
        </label>
      </div>
      <div className="flex gap-2">
        <Button type="submit" className="flex-1">Save this theme</Button>
        <Button type="button" variant="outline" onClick={() => useLook.setState({ draft: null })}>Cancel</Button>
      </div>
    </form>
  );
}

/** One colour, by eye or by its code. */
function Shade({ label, value, onValue }: { label: string; value: string; onValue: (value: string) => void }) {
  const [typed, setTyped] = useState<string>();
  return (
    <div className="flex items-center gap-3 text-body">
      <input type="color" aria-label={label} value={value} onChange={(e) => { setTyped(undefined); onValue(e.target.value); }}
        className="h-8 w-10 shrink-0 cursor-pointer rounded-sm border border-border-strong bg-transparent p-0.5 pointer-coarse:h-11 pointer-coarse:w-14" />
      <span className="flex-1">{label}</span>
      <input value={typed ?? value} maxLength={7} spellCheck={false} aria-label={`${label}, colour code`} aria-invalid={typed !== undefined && !isColour(typed)}
        onChange={(e) => { setTyped(e.target.value); if (isColour(e.target.value)) onValue(e.target.value.toLowerCase()); }} onBlur={() => setTyped(undefined)}
        className={cn(box, "w-24 font-mono text-label aria-invalid:border-destructive")} />
    </div>
  );
}

/** The app in the colours of a theme, very small. */
function Preview({ theme, dark }: { theme: Theme; dark: boolean }) {
  const { page, frame } = dress(theme, dark);
  const p = (name: string) => page[`--color-${name}`];
  const round = theme.corner / 3;
  const trees = isNight(theme[dark ? "dark" : "light"]) ? "#3f8f5c" : "#4c9a4f";
  return (
    <svg viewBox="0 0 132 80" aria-hidden className="block w-full">
      <rect width="132" height="80" fill={p("frame")} />
      <rect x="4" y="18" width="36" height="12" rx={round} fill={p("card")} />
      {[[12, 22], [24, 25], [36, 18]].map(([y, width], at) => (
        <rect key={y} x="9" y={y - 1.5} width={width} height="3" rx="1.5" fill={at === 1 ? p("foreground") : frame["--color-muted-foreground"]} />
      ))}
      {theme.picture !== "none" && <path d="M0 71C12 63 24 73 44 65V80H0Z" fill={p("hill-near")} />}
      <path d={`M44 ${4 + round}a${round} ${round} 0 0 1 ${round} -${round}H132V80H44Z`} fill={p("background")} />
      {theme.picture === "valley" && (
        <>
          <path d="M44 4H72C70 26 74 52 71 80H44Z" fill={p("land")} />
          {[[49, 22], [66, 38], [49, 58]].map(([x, y]) => <path key={y} d={`M${x} ${y}v5m0-3a4 5 0 1 1 .1 0`} stroke={trees} strokeWidth="1.4" fill={trees} />)}
        </>
      )}
      <path d="M57 16V80" stroke={p("flow")} strokeWidth="4" />
      <circle cx="57" cy="16" r="4.4" fill={p("flow")} />
      <rect x="78" y="14" width="40" height="3.4" rx="1.7" fill={p("foreground")} />
      <rect x="78" y="25" width="46" height="2.6" rx="1.3" fill={p("muted-foreground")} />
      <rect x="78" y="32" width="33" height="2.6" rx="1.3" fill={p("muted-foreground")} />
      <rect x="77" y="46" width="49" height="21" rx={round} fill={p("ask")} />
      <rect x="82" y="51" width="24" height="2.6" rx="1.3" fill={p("foreground")} />
      <rect x="104" y="56" width="18" height="8" rx={round / 1.5} fill={p("primary")} />
      <circle cx="57" cy="56" r="4.4" fill={p("sign")} stroke={p("background")} strokeWidth="1.4" />
    </svg>
  );
}
