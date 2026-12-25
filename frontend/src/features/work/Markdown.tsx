import { memo, useDeferredValue, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { open as openPane, openNamed } from "./actions";
import { api } from "./api";
import { Diagram } from "./Diagram";
import { useColour, type CodeLine } from "./highlight";
import { Picture, shownAs } from "./Shown";
import { copyText, IconButton } from "./ui";

export function Line({ pieces }: { pieces: CodeLine }) {
  return (
    <>
      {pieces.map((piece, index) =>
        piece.cls ? <span key={index} className={piece.cls}>{piece.text}</span> : piece.text,
      )}
    </>
  );
}

export function CopyIcon({ text, label = "Copy" }: { text: string | (() => string); label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      label={copied ? "Copied" : label}
      onClick={() => {
        void copyText(typeof text === "string" ? text : text()).then((done) => {
          if (!done) return void toast.error("This browser did not let Atelier copy it.");
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check /> : <Copy />}
    </IconButton>
  );
}

export function CodeBlock({ code, name, also }: {
  code: string; name: string;
  /** Another button, before the one that copies. */
  also?: ReactNode;
}) {
  const lines = useColour(code, name);
  return (
    <div className="group/code relative my-3 rounded-md border border-border bg-card">
      <pre className="overflow-x-auto px-3.5 py-3 font-mono text-label leading-relaxed">
        <code>
          {lines.map((pieces, index) => (
            <span key={index} className="block min-h-[1lh]"><Line pieces={pieces} /></span>
          ))}
        </code>
      </pre>
      <div className="absolute right-1 top-1 flex rounded-sm bg-card opacity-0 transition-opacity focus-within:opacity-100 group-hover/code:opacity-100 pointer-coarse:opacity-100">
        {also}
        <CopyIcon text={code} label="Copy code" />
      </div>
    </div>
  );
}

/** A link as the name of a file. An agent may write one that is not a valid address. */
function fileOf(href: string): string {
  let path = href;
  try { path = decodeURI(href); } catch { /* Shown as it was written. */ }
  return path.replace(/#L(\d+).*$/, ":$1");
}

const FILE = /^(?:\.{0,2}\/)?[\w@.-]+(?:\/[\w@.+-]+)*\.\w{1,8}(?::(\d+))?(?::\d+)?$/;

/** A site on the computer, as servers write it when they start. */
const LOCAL = /^(https?:\/\/)(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|\/|$)/;

function parts(space?: string): Components {
  const open = (target: string, children: ReactNode) => {
    const [path, line] = target.split(":");
    return (
      <button
        type="button"
        className="rounded-sm bg-muted px-1 py-px text-left font-mono text-[0.9em] underline decoration-border-strong decoration-dotted underline-offset-3 hover:text-primary hover:decoration-primary"
        onClick={() => space && openNamed(space, path, line ? Number(line) : undefined)}
      >
        {children}
      </button>
    );
  };
  return {
    pre: ({ children }) => <>{children}</>,
    code: ({ className, children }) => {
      const text = String(children);
      const language = /language-(\S+)/.exec(className ?? "")?.[1];
      if (language === "mermaid") return <Diagram code={text.replace(/\n$/, "")} />;
      if (language || text.includes("\n")) {
        return <CodeBlock code={text.replace(/\n$/, "")} name={language ?? "text"} />;
      }
      if (space && text.includes("/") && FILE.test(text)) return open(text, text);
      return <code className="rounded-sm bg-muted px-1 py-px font-mono text-[0.9em]">{children}</code>;
    },
    a: ({ href = "", children }) => {
      if (space && LOCAL.test(href)) {
        return (
          <a href={href} className="text-primary underline underline-offset-2" onClick={(event) => {
            if (event.metaKey || event.ctrlKey) return;
            event.preventDefault();
            openPane(space, { kind: "browser", ref: href.replace(LOCAL, "$1localhost$3") }, "row");
          }}>{children}</a>
        );
      }
      if (/^(https?:|mailto:)/.test(href)) {
        return (
          <a href={href} target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2">
            {children}
          </a>
        );
      }
      return space ? open(fileOf(href), children) : <>{children}</>;
    },
    table: ({ children }) => (
      <div className="my-3 overflow-x-auto"><table className="text-left">{children}</table></div>
    ),
    th: ({ children }) => <th className="border-b border-border-strong px-2 py-1 font-medium">{children}</th>,
    td: ({ children }) => <td className="border-b border-border px-2 py-1 align-top">{children}</td>,
    img: ({ alt, src }) => {
      const path = fileOf(String(src ?? "")).replace(/^\.\//, "");
      const name = alt || path;
      if (space && !/^\w+:/.test(path) && shownAs(path) === "picture") return <Picture src={api.raw(space, path)} alt={name} className="max-h-96" />;
      // A picture from the web would tell its server what is being read here.
      return <span className="text-muted-foreground">[{name}]</span>;
    },
  };
}

/**
 * Cut a text where one part cannot change how the next is read, so that a text being
 * written only has its last part read again. Lists stay whole, and so does all of a text
 * whose links are explained elsewhere in it, or that has HTML that may go on after a gap.
 */
export function pieces(text: string): string[] {
  if (/^ {0,3}(\[[^\]]+\]:|<(!|\?|pre|script|style|textarea))/im.test(text)) return [text];
  const found: string[] = [];
  let begin = 0;
  let fence = "";
  let blank = false;
  let at = 0;
  for (const line of text.split("\n")) {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fence && blank && at > begin && /^[^\s\-*+\d]|^\*\*/.test(line)) {
      found.push(text.slice(begin, at));
      begin = at;
    }
    if (fence) {
      if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = "";
    } else if (mark) fence = mark[1];
    blank = !line.trim();
    at += line.length + 1;
  }
  found.push(text.slice(begin));
  return found;
}

/** Text from an agent. Raw HTML in it is shown, never run. */
export const Markdown = memo(function Markdown({ text, space }: {
  text: string;
  /** The folder whose files the text names. They open with a click. */
  space?: string;
}) {
  const shown = useDeferredValue(text);
  return (
    <div className="work-prose">
      {pieces(shown).map((piece, index) => <Body key={index} text={piece} space={space} />)}
    </div>
  );
});

const Body = memo(function Body({ text, space }: Parameters<typeof Markdown>[0]) {
  // New component functions would rebuild every code block on each new word.
  const components = useMemo(() => parts(space), [space]);
  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown>;
});
