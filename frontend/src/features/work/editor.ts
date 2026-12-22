import { basicSetup } from "codemirror";
import { indentWithTab } from "@codemirror/commands";
import { syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";
import { isMac } from "./keys";
import { findLanguage } from "./languages";

/** The editor's look, from the page's own colours, so both themes work. */
const look = EditorView.theme({
  "&": { height: "100%", fontSize: "0.8125rem", backgroundColor: "transparent", color: "var(--color-foreground)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.6" },
  ".cm-gutters": { backgroundColor: "var(--color-background)", color: "var(--color-muted-foreground)", border: "none" },
  ".cm-activeLine": { backgroundColor: "color-mix(in oklab, var(--color-muted) 45%, transparent)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--color-foreground)" },
  ".cm-cursor": { borderLeftColor: "var(--color-primary)", borderLeftWidth: "2px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "color-mix(in oklab, var(--color-primary) 28%, transparent) !important",
  },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in oklab, var(--color-primary) 16%, transparent)" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in oklab, var(--color-warning) 30%, transparent)", outline: "none" },
  ".cm-searchMatch-selected": { backgroundColor: "color-mix(in oklab, var(--color-warning) 60%, transparent)" },
  ".cm-panels": { backgroundColor: "var(--color-card)", color: "var(--color-foreground)", borderColor: "var(--color-border)" },
  ".cm-panels button, .cm-panels input": {
    backgroundImage: "none", backgroundColor: "var(--color-background)", color: "var(--color-foreground)",
    border: "1px solid var(--color-border)", borderRadius: "4px",
  },
  ".cm-tooltip": { backgroundColor: "var(--color-card)", border: "1px solid var(--color-border)", color: "var(--color-foreground)" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--color-muted)", color: "var(--color-foreground)" },
  "&.cm-follow .cm-line": { cursor: "pointer" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--color-muted)", border: "none", color: "var(--color-muted-foreground)" },
  ".cm-matchingBracket": { backgroundColor: "color-mix(in oklab, var(--color-primary) 25%, transparent) !important" },
});

const mod = (event: MouseEvent) => (isMac ? event.metaKey : event.ctrlKey);

/** Follow the name at a place in the text. Says whether there is one. */
export function followAt(view: EditorView, at: number, onFollow: (word: string, line: number) => void): boolean {
  const word = view.state.wordAt(at);
  if (!word) return false;
  onFollow(view.state.sliceDoc(word.from, word.to), view.state.doc.lineAt(at).number);
  return true;
}

export function makeEditor(options: {
  parent: HTMLElement;
  text: string;
  path: string;
  onChange: (view: EditorView) => void;
  onSave: () => void;
  /** The person wants to know where a name is defined. */
  onFollow: (word: string, line: number) => void;
}): EditorView {
  const language = new Compartment();
  const setup: Extension[] = [
    keymap.of([
      { key: "Mod-s", preventDefault: true, run: () => { options.onSave(); return true; } },
      { key: "F12", preventDefault: true, run: (view) => followAt(view, view.state.selection.main.head, options.onFollow) },
      indentWithTab,
    ]),
    EditorView.domEventHandlers({
      mousedown: (event, view) => {
        const at = event.button === 0 && mod(event) ? view.posAtCoords(event) : null;
        return at !== null && followAt(view, at, options.onFollow);
      },
      mousemove: (event, view) => { view.dom.classList.toggle("cm-follow", mod(event)); },
    }),
    // A click with the other key follows a name.
    EditorView.clickAddsSelectionRange.of((event) => event.altKey),
    basicSetup,
    syntaxHighlighting(classHighlighter),
    look,
    language.of([]),
    // Lines that end in different ways are left as they are, so saving changes only what was typed.
    options.text.includes("\r") ? EditorState.lineSeparator.of("\n") : [],
    EditorView.contentAttributes.of({ "aria-label": `Text of ${options.path}` }),
    EditorView.updateListener.of((update) => { if (update.docChanged) options.onChange(update.view); }),
  ];
  const view = new EditorView({ parent: options.parent, doc: options.text, extensions: setup });
  void findLanguage(options.path)
    .then((found) => found?.load())
    .then((support) => support && view.dispatch({ effects: language.reconfigure(support) }), () => {});
  return view;
}

export function goToLine(view: EditorView, line: number) {
  const at = view.state.doc.line(Math.min(Math.max(1, line), view.state.doc.lines)).from;
  view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
}
