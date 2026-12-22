export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
  old: number | null;
  new: number | null;
}
export interface Hunk {
  heading: string;
  lines: DiffLine[];
}
export interface Diff {
  hunks: Hunk[];
  /** What git says instead of lines, such as a binary file or a mode change. */
  notes: string[];
}

/** Read one file's unified diff. */
export function parseDiff(patch: string): Diff {
  const hunks: Hunk[] = [];
  const notes: string[] = [];
  let hunk: Hunk | null = null;
  let before = 0;
  let after = 0;
  let leftOld = 0;
  let leftNew = 0;
  for (const line of patch.replace(/\n$/, "").split("\n")) {
    const start = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
    if (start) {
      before = Number(start[1]);
      after = Number(start[3]);
      leftOld = Number(start[2] ?? 1);
      leftNew = Number(start[4] ?? 1);
      hunk = { heading: start[5], lines: [] };
      hunks.push(hunk);
    } else if (hunk && (leftOld > 0 || leftNew > 0)) {
      const text = line.slice(1);
      if (line[0] === "+") {
        hunk.lines.push({ kind: "add", text, old: null, new: after++ });
        leftNew -= 1;
      } else if (line[0] === "-") {
        hunk.lines.push({ kind: "del", text, old: before++, new: null });
        leftOld -= 1;
      } else if (line[0] !== "\\") {
        hunk.lines.push({ kind: "same", text, old: before++, new: after++ });
        leftOld -= 1;
        leftNew -= 1;
      }
    } else if (line.startsWith("Binary files")) {
      notes.push("This is not a text file.");
    } else if (line.startsWith("new mode")) {
      notes.push("Its permissions changed.");
    } else if (line.startsWith("\\ This")) {
      notes.push(line.slice(2));
    }
  }
  return { hunks, notes };
}
