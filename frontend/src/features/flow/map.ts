import type { ConduitTask } from "@/types/conduit";

type Joined = Pick<ConduitTask, "name" | "dependsOn">;
export interface Spot { x: number; y: number }

/** One dependency as water: from a step to the next, through `via` when it passes other steps on its way. */
export interface Stream {
  from: string;
  to: string;
  via: Spot[];
  /** All of the flow is in it, for nothing runs beside it. */
  whole: boolean;
}

export interface FlowMap {
  /** The middle of each step's mark. */
  at: Map<string, Spot>;
  streams: Stream[];
  /** Steps that wait for nothing, and steps that nothing waits for. */
  first: Set<string>;
  last: Set<string>;
  /** Steps that all of the flow goes through. */
  necks: Set<string>;
  /** The marks lie from 0 to here. */
  width: number;
  height: number;
}

/**
 * Longest-path layering: each task sits one row under its deepest
 * dependency, so a row holds tasks that could run in the same wave. Matches
 * how `atelier plan` renders the DAG on the CLI.
 *
 * Returns task name -> row.
 */
export function layerTasks(tasks: Joined[]): Map<string, number> {
  const byName = new Map(tasks.map((t) => [t.name, t]));
  const depth = new Map<string, number>();
  const visiting = new Set<string>();

  const depthOf = (name: string): number => {
    const cached = depth.get(name);
    if (cached !== undefined) return cached;
    // A cycle or a dangling dependency name anchors at row 0 rather than
    // recursing forever. The engine rejects both, but the designer edits YAML
    // that may not be valid yet, and a layout pass must never hang the UI.
    if (visiting.has(name)) return 0;
    const task = byName.get(name);
    if (!task) return 0;

    visiting.add(name);
    const deps = task.dependsOn.filter((d) => byName.has(d) && d !== name);
    const own = deps.length ? Math.max(...deps.map(depthOf)) + 1 : 0;
    visiting.delete(name);

    depth.set(name, own);
    return own;
  };

  for (const t of tasks) depthOf(t.name);
  return depth;
}

const mean = (of: number[]) => of.reduce((sum, one) => sum + one, 0) / of.length;

/**
 * Where every step and stream of a workflow is drawn, from top to bottom. `step` is the room from
 * one row to the next, `words` the room at the right of a mark for what the step is.
 */
export function layoutFlow(tasks: Joined[], { step, words }: { step: number; words: number }): FlowMap {
  const names = new Set(tasks.map((t) => t.name));
  const joins = tasks.flatMap((t) => [...new Set(t.dependsOn)].filter((d) => names.has(d) && d !== t.name).map((from) => ({ from, to: t.name })));
  const row = layerTasks(tasks);
  const after = new Map<string, string[]>();
  for (const { from, to } of joins) after.set(from, [...(after.get(from) ?? []), to]);
  const last = new Set(tasks.filter((t) => !after.has(t.name)).map((t) => t.name));
  const first = new Set(names);
  for (const { to } of joins) first.delete(to);
  // A spring that is needed late begins late, close to where it comes in.
  for (const name of first) {
    const next = (after.get(name) ?? []).map((one) => row.get(one)!);
    if (next.length) row.set(name, Math.max(0, Math.min(...next) - 1));
  }

  // A stream that passes a row has a place of its own in it, so that it goes round the steps there.
  const rows: string[][] = [];
  const put = (name: string, at: number) => (rows[at] ??= []).push(name);
  for (const t of tasks) put(t.name, row.get(t.name)!);
  const up = new Map<string, string[]>(), down = new Map<string, string[]>();
  const link = (a: string, b: string) => { down.set(a, [...(down.get(a) ?? []), b]); up.set(b, [...(up.get(b) ?? []), a]); };
  const passes = joins.map(({ from, to }) => {
    const through: string[] = [];
    for (let at = row.get(from)! + 1; at < row.get(to)!; at++) {
      const place = `${from}\n${to}\n${at}`;
      put(place, at);
      through.push(place);
    }
    [from, ...through, to].reduce((a, b) => { link(a, b); return b; });
    return through;
  });
  // A circle, which cannot run but can be drawn, leaves the first row empty.
  for (let i = 0; i < rows.length; i++) rows[i] ??= [];

  // Put steps under those they come from, so that streams cross as little as can be.
  const x = new Map<string, number>();
  const spread = () => { for (const line of rows) line.forEach((name, i) => x.set(name, i - (line.length - 1) / 2)); };
  spread();
  const pull = (name: string, side: Map<string, string[]>) => {
    const near = side.get(name);
    return near ? mean(near.map((one) => x.get(one)!)) : x.get(name)!;
  };
  for (let turn = 0; turn < 8; turn++) {
    const upward = turn % 2 === 1;
    for (const line of upward ? [...rows].reverse() : rows) {
      const wish = new Map(line.map((name) => [name, pull(name, upward ? down : up)]));
      line.sort((a, b) => wish.get(a)! - wish.get(b)!);
      line.forEach((name, i) => x.set(name, i - (line.length - 1) / 2));
    }
  }

  // Then draw each as straight as the room allows.
  const right = (name: string) => (names.has(name) ? words : 14);
  const left = (name: string) => (names.has(name) ? 26 : 14);
  for (const line of rows) {
    let sum = 0;
    const off = line.map((name, i) => (i ? (sum += right(line[i - 1]) + left(name)) : 0));
    line.forEach((name, i) => x.set(name, off[i] - sum / 2));
  }
  for (let turn = 0; turn < 40; turn++) {
    for (const line of turn % 2 ? [...rows].reverse() : rows) {
      let sum = 0;
      const off = line.map((name, i) => (i ? (sum += right(line[i - 1]) + left(name)) : 0));
      // Neighbours that would lie over each other move as one.
      const groups: { wish: number; of: number[] }[] = [];
      line.forEach((name, i) => {
        const near = [...(up.get(name) ?? []), ...(down.get(name) ?? [])];
        groups.push({ wish: (near.length ? mean(near.map((one) => x.get(one)!)) : x.get(name)!) - off[i], of: [i] });
        while (groups.length > 1 && groups[groups.length - 2].wish > groups[groups.length - 1].wish) {
          const b = groups.pop()!, a = groups[groups.length - 1];
          a.wish = (a.wish * a.of.length + b.wish * b.of.length) / (a.of.length + b.of.length);
          a.of.push(...b.of);
        }
      });
      for (const { wish, of } of groups) for (const i of of) x.set(line[i], wish + off[i]);
    }
  }

  const least = x.size ? Math.min(...x.values()) : 0;
  const spot = (name: string, at: number): Spot => ({ x: Math.round(x.get(name)! - least), y: at * step });
  const at = new Map(tasks.map((t) => [t.name, spot(t.name, row.get(t.name)!)]));

  const reach = (from: string, side: Map<string, string[]>) => {
    const seen = new Set<string>();
    const go = (name: string) => (side.get(name) ?? []).forEach((one) => { if (!seen.has(one)) { seen.add(one); go(one); } });
    go(from);
    return seen;
  };
  const before = new Map(tasks.map((t) => [t.name, t.dependsOn.filter((d) => names.has(d) && d !== t.name)]));
  const necks = new Set([...names].filter((name) => new Set([name, ...reach(name, after), ...reach(name, before)]).size === names.size));
  const streams = joins.map(({ from, to }, i): Stream => ({
    from, to,
    via: passes[i].map((place, j) => spot(place, row.get(from)! + 1 + j)),
    whole: necks.has(from) && necks.has(to) && after.get(from)!.length === 1 && before.get(to)!.length === 1,
  }));
  const spots = [...at.values(), ...streams.flatMap((s) => s.via)];
  return { at, streams, first, last, necks, width: Math.max(0, ...spots.map((s) => s.x)), height: Math.max(0, rows.length - 1) * step };
}

/** A line that leaves each point downwards and comes into the next from above. */
export function courseOf(points: Spot[]): string {
  return points.map(({ x, y }, i) => {
    if (!i) return `M${x} ${y}`;
    const from = points[i - 1];
    // One that goes up again, such as when a step was dragged above the one before it, needs room to turn.
    const bend = Math.max(Math.abs(y - from.y) / 2, 40);
    return `C${from.x} ${from.y + bend} ${x} ${y - bend} ${x} ${y}`;
  }).join("");
}

/** Leave out a dependency that another path already says, for a picture nobody edits. */
export function plainest<T extends Joined>(tasks: T[]): T[] {
  const by = new Map(tasks.map((t) => [t.name, t]));
  const leads = (from: string, to: string, seen = new Set<string>()): boolean => {
    if (seen.has(from)) return false;
    seen.add(from);
    return (by.get(from)?.dependsOn ?? []).some((d) => d === to || leads(d, to, seen));
  };
  return tasks.map((t) => ({ ...t, dependsOn: t.dependsOn.filter((d) => !t.dependsOn.some((other) => other !== d && leads(other, d))) }));
}
