import { useEffect, useState } from "react";

/** One line of code as pieces of text with the class of their colour. */
export type CodeLine = { text: string; cls: string }[];

export const plain = (code: string): CodeLine[] =>
  code.split("\n").map((text) => (text ? [{ text, cls: "" }] : []));

/** The languages are large, so they load with the first code on the page. */
export const colour = async (code: string, name: string): Promise<CodeLine[]> =>
  (await import("./languages")).colour(code, name);

/** Code lines, plain at first and coloured once its language is loaded. */
export function useColour(code: string, name: string): CodeLine[] {
  const [done, setDone] = useState<{ code: string; name: string; lines: CodeLine[] }>();
  useEffect(() => {
    let active = true;
    colour(code, name).then(
      (lines) => active && setDone({ code, name, lines }),
      () => {},
    );
    return () => { active = false; };
  }, [code, name]);
  if (done?.name !== name || !code.startsWith(done.code)) return plain(code);
  // Text still arriving keeps the colours it has; only its end is plain for a moment.
  const [first, ...rest] = plain(code.slice(done.code.length));
  const last = done.lines.length - 1;
  return [...done.lines.slice(0, last), [...done.lines[last], ...first], ...rest];
}
