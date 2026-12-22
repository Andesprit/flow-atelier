import { useEffect, useMemo, useState } from "react";
import { Code, Workflow } from "lucide-react";
import { useTheme } from "@/context/ThemeContext";
import { dress } from "@/theme/themes";
import { CodeBlock, CopyIcon } from "./Markdown";
import { Picture } from "./Shown";
import { IconButton } from "./ui";

/** Diagrams drawn lately, so that one which comes back into view is there at once. */
const drawn = new Map<string, string>();
let count = 0;

/** The page's own colours. Mermaid mixes shades from them, so it takes only plain values. */
function tones(all: Record<string, string>, night: boolean) {
  const [page, box, edge, line, text, soft, mark, note] =
    ["background", "muted", "border-strong", "muted-foreground", "foreground", "field", "flow", "ask"].map((name) => all[`--color-${name}`]);
  return {
    darkMode: night, background: page, fontSize: "14px",
    primaryColor: box, primaryBorderColor: edge, primaryTextColor: text, secondaryColor: soft, secondaryBorderColor: edge, secondaryTextColor: text,
    tertiaryColor: soft, tertiaryBorderColor: edge, tertiaryTextColor: text, textColor: text, titleColor: text, lineColor: line,
    mainBkg: box, nodeBorder: edge, nodeTextColor: text, clusterBkg: soft, clusterBorder: edge, edgeLabelBackground: page, defaultLinkColor: line, arrowheadColor: line,
    actorBkg: box, actorBorder: edge, actorTextColor: text, actorLineColor: edge, signalColor: line, signalTextColor: text,
    labelBoxBkgColor: box, labelBoxBorderColor: edge, labelTextColor: text, loopTextColor: text, activationBkgColor: soft, activationBorderColor: mark,
    noteBkgColor: note, noteBorderColor: mark, noteTextColor: text,
  };
}

/** Draw a Mermaid diagram as a picture. Inside a picture nothing can run, whatever its text says. */
async function draw(code: string, colours: ReturnType<typeof tones>): Promise<string> {
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({ startOnLoad: false, theme: "base", themeVariables: colours, fontFamily: "system-ui, sans-serif" });
  count += 1;
  const { svg, width, height } = await mermaid.render(`diagram-${count}`, code);
  const sized = svg.replace('width="100%"', `width="${Math.ceil(width)}" height="${Math.ceil(height)}"`);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized)}`;
}

/** A diagram that somebody wrote as text. The text shows while it cannot be drawn, such as halfway through. */
export function Diagram({ code }: { code: string }) {
  const { theme, worn, dark } = useTheme();
  const colours = useMemo(() => tones(dress(worn, dark).page, theme === "dark"), [worn, dark, theme]);
  const key = `${JSON.stringify(colours)}\n${code}`;
  const [picture, setPicture] = useState(drawn.get(key));
  const [asText, setAsText] = useState(false);
  useEffect(() => {
    let active = true;
    // Not on each word while it is being written.
    const timer = setTimeout(() => {
      draw(code, colours).then((src) => {
        drawn.set(key, src);
        if (drawn.size > 60) drawn.delete(drawn.keys().next().value!);
        if (active) setPicture(src);
      }, () => active && setPicture(undefined));
    }, drawn.has(key) ? 0 : 150);
    return () => { active = false; clearTimeout(timer); };
  }, [code, colours, key]);

  const turn = <IconButton label={asText ? "Show the diagram" : "Show its text"} onClick={() => setAsText(!asText)}>{asText ? <Workflow /> : <Code />}</IconButton>;
  if (!picture) return <CodeBlock code={code} name="text" />;
  if (asText) return <CodeBlock code={code} name="text" also={turn} />;
  return (
    <div className="group/code relative my-3 w-fit max-w-full">
      <Picture src={picture} alt="Diagram" className="max-h-[32rem] rounded-md bg-background p-4" />
      {/* On a phone they are always there, so not on top of the drawing. */}
      <div className="absolute right-1 top-1 flex rounded-sm bg-card opacity-0 transition-opacity focus-within:opacity-100 group-hover/code:opacity-100 pointer-coarse:static pointer-coarse:bg-transparent pointer-coarse:opacity-100">
        {turn}
        <CopyIcon text={code} label="Copy its text" />
      </div>
    </div>
  );
}
