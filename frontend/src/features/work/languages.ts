import { LanguageDescription } from "@codemirror/language";
import { classHighlighter, highlightCode } from "@lezer/highlight";
import { plain, type CodeLine } from "./highlight";

// Very long text costs more to colour than it helps.
const LIMIT = 200_000;

/** `name` is a language or a file name. */
export async function findLanguage(name: string): Promise<LanguageDescription | null> {
  const { languages } = await import("@codemirror/language-data");
  return (
    LanguageDescription.matchFilename(languages, name) ??
    LanguageDescription.matchLanguageName(languages, name, false)
  );
}

export async function colour(code: string, name: string): Promise<CodeLine[]> {
  const language = code.length > LIMIT ? null : await findLanguage(name);
  if (!language) return plain(code);
  const support = await language.load();
  const lines: CodeLine[] = [[]];
  highlightCode(
    code,
    support.language.parser.parse(code),
    classHighlighter,
    (text, cls) => lines[lines.length - 1].push({ text, cls }),
    () => lines.push([]),
  );
  return lines;
}
