import { memo, useDeferredValue, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";
import { useColour, type CodeLine } from "./highlight";
import { IconButton } from "./ui";

export function Line({ pieces }: { pieces: CodeLine }) {
  return (
    <>
      {pieces.map((piece, index) =>
        piece.cls ? <span key={index} className={piece.cls}>{piece.text}</span> : piece.text,
      )}
    </>
  );
}

export function CopyIcon({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      label={copied ? "Copied" : label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check /> : <Copy />}
    </IconButton>
  );
}

export function CodeBlock({ code, name }: { code: string; name: string }) {
  const lines = useColour(code, name);
  return (
    <div className="group/code relative my-3 rounded-sm border border-border bg-card">
      <pre className="overflow-x-auto p-3 font-mono text-label leading-relaxed">
        <code>
          {lines.map((pieces, index) => (
            <span key={index} className="block min-h-[1lh]"><Line pieces={pieces} /></span>
          ))}
        </code>
      </pre>
      <div className="absolute right-1 top-1 rounded-sm bg-card opacity-0 transition-opacity focus-within:opacity-100 group-hover/code:opacity-100 pointer-coarse:opacity-100">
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

function parts(onFile?: (path: string, line?: number) => void): Components {
  const open = (target: string, children: ReactNode) => {
    const [path, line] = target.split(":");
    return (
      <button
        type="button"
        className="rounded-sm text-left font-mono text-[0.92em] text-primary underline-offset-2 hover:underline"
        onClick={() => onFile?.(path, line ? Number(line) : undefined)}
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
      if (language || text.includes("\n")) {
        return <CodeBlock code={text.replace(/\n$/, "")} name={language ?? "text"} />;
      }
      if (onFile && text.includes("/") && FILE.test(text)) return open(text, text);
      return <code className="rounded-sm bg-muted px-1 py-px font-mono text-[0.92em]">{children}</code>;
    },
    a: ({ href = "", children }) => {
      if (/^(https?:|mailto:)/.test(href)) {
        return (
          <a href={href} target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2">
            {children}
          </a>
        );
      }
      return onFile ? open(fileOf(href), children) : <>{children}</>;
    },
    table: ({ children }) => (
      <div className="my-3 overflow-x-auto"><table className="text-left">{children}</table></div>
    ),
    th: ({ children }) => <th className="border-b border-border-strong px-2 py-1 font-medium">{children}</th>,
    td: ({ children }) => <td className="border-b border-border px-2 py-1 align-top">{children}</td>,
    // A picture from the web would tell its server what is being read here.
    img: ({ alt, src }) => <span className="text-muted-foreground">[{alt || src}]</span>,
  };
}

/** Text from an agent. Raw HTML in it is shown, never run. */
export const Markdown = memo(function Markdown({ text, onFile }: {
  text: string;
  onFile?: (path: string, line?: number) => void;
}) {
  const shown = useDeferredValue(text);
  return (
    <div className="work-prose">
      <Body text={shown} onFile={onFile} />
    </div>
  );
});

const Body = memo(function Body({ text, onFile }: Parameters<typeof Markdown>[0]) {
  // New component functions would rebuild every code block on each new word.
  const components = useMemo(() => parts(onFile), [onFile]);
  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown>;
});
