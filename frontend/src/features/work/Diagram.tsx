import { useEffect, useState } from "react";
import { Code, Workflow } from "lucide-react";
import { useTheme } from "@/context/ThemeContext";
import { CodeBlock, CopyIcon } from "./Markdown";
import { Picture } from "./Shown";
import { IconButton } from "./ui";

/** Diagrams drawn lately, so that one which comes back into view is there at once. */
const drawn = new Map<string, string>();
let count = 0;

/** Draw a Mermaid diagram as a picture. Inside a picture nothing can run, whatever its text says. */
async function draw(code: string, theme: string): Promise<string> {
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({ startOnLoad: false, theme: theme === "dark" ? "dark" : "default", fontFamily: "system-ui, sans-serif" });
  count += 1;
  const { svg, width, height } = await mermaid.render(`diagram-${count}`, code);
  const sized = svg.replace('width="100%"', `width="${Math.ceil(width)}" height="${Math.ceil(height)}"`);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized)}`;
}

/** A diagram that somebody wrote as text. The text shows while it cannot be drawn, such as halfway through. */
export function Diagram({ code }: { code: string }) {
  const { theme } = useTheme();
  const key = `${theme}\n${code}`;
  const [picture, setPicture] = useState(drawn.get(key));
  const [asText, setAsText] = useState(false);
  useEffect(() => {
    let active = true;
    // Not on each word while it is being written.
    const timer = setTimeout(() => {
      draw(code, theme).then((src) => {
        drawn.set(key, src);
        if (drawn.size > 60) drawn.delete(drawn.keys().next().value!);
        if (active) setPicture(src);
      }, () => active && setPicture(undefined));
    }, drawn.has(key) ? 0 : 150);
    return () => { active = false; clearTimeout(timer); };
  }, [code, theme, key]);

  const turn = <IconButton label={asText ? "Show the diagram" : "Show its text"} onClick={() => setAsText(!asText)}>{asText ? <Workflow /> : <Code />}</IconButton>;
  if (!picture) return <CodeBlock code={code} name="text" />;
  if (asText) return <CodeBlock code={code} name="text" also={turn} />;
  return (
    <div className="group/code relative my-3 w-fit max-w-full">
      <Picture src={picture} alt="Diagram" className="max-h-[32rem] bg-card p-3" />
      {/* On a phone they are always there, so not on top of the drawing. */}
      <div className="absolute right-1 top-1 flex rounded-sm bg-card opacity-0 transition-opacity focus-within:opacity-100 group-hover/code:opacity-100 pointer-coarse:static pointer-coarse:bg-transparent pointer-coarse:opacity-100">
        {turn}
        <CopyIcon text={code} label="Copy its text" />
      </div>
    </div>
  );
}
