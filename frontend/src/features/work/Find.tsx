import { useContext, useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { ArrowDown, ArrowUp, Search, X } from "lucide-react";
import { useLayer } from "@/hooks/useLayer";
import { cn } from "@/lib/cn";
import { api } from "./api";
import { Hold, scrollerOf } from "./follow";
import type { Hit } from "./types";
import { ago, IconButton, isTouch, toFront } from "./ui";

interface Goal { item: string; words: string }

/** The flow whose messages are looked through, and the message each flow has to show next. */
const useFind = create<{ flow: string | null; goals: Record<string, Goal> }>(() => ({ flow: null, goals: {} }));

export const findIn = (flow: string) => useFind.setState({ flow });

/** Bring a message into view, wherever in the flow it is. */
export const goTo = (flow: string, item: string, words = "") =>
  useFind.setState((s) => ({ goals: { ...s.goals, [flow]: { item, words } } }));

const reached = (flow: string) => useFind.setState((s) => {
  const { [flow]: _, ...goals } = s.goals;
  return { goals };
});

const talkOf = (flow: string) => document.querySelector<HTMLElement>(`[data-flow="${CSS.escape(flow)}"]`);

/** Where the words are in what is on the page. Text that is partly bold or a link is in several nodes. */
function rangeOf(root: HTMLElement, words: string): Range | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: { node: Node; from: number }[] = [];
  let text = "";
  while (walker.nextNode()) {
    nodes.push({ node: walker.currentNode, from: text.length });
    text += walker.currentNode.nodeValue ?? "";
  }
  const at = text.toLowerCase().indexOf(words.toLowerCase());
  if (!words || at < 0) return null;
  const range = document.createRange();
  const spot = (index: number) => nodes.filter((n) => n.from <= index).pop()!;
  const first = spot(at);
  const last = spot(at + words.length - 1);
  range.setStart(first.node, at - first.from);
  range.setEnd(last.node, Math.min(at + words.length - last.from, last.node.nodeValue?.length ?? 0));
  return range;
}

function mark(range: Range | null) {
  if (!("highlights" in CSS)) return;
  if (range) CSS.highlights.set("found", new Highlight(range));
  else CSS.highlights.delete("found");
}

/** Shows the message that was asked for, once `ready` says that it is drawn. */
export function useGoal(flow: string, ready: (item: string) => boolean) {
  const goal = useFind((s) => s.goals[flow]);
  const letGo = useContext(Hold);
  useEffect(() => {
    if (!goal || !ready(goal.item)) return;
    const message = talkOf(flow)?.querySelector<HTMLElement>(`[data-item="${CSS.escape(goal.item)}"]`);
    reached(flow);
    if (!message) return;
    letGo();
    const range = rangeOf(message, goal.words);
    if (range) message.querySelector<HTMLElement>("[data-unfold]")?.click();
    mark(range);
    const scroller = scrollerOf(message);
    const show = () => {
      const spot = (range ?? message).getBoundingClientRect();
      scroller.scrollTop += spot.top - scroller.getBoundingClientRect().top - (range ? scroller.clientHeight / 3 : 16);
    };
    show();
    // Again when what is above it has its real height.
    requestAnimationFrame(show);
    message.animate?.([{ backgroundColor: "color-mix(in srgb, var(--color-primary) 22%, transparent)" }, { backgroundColor: "transparent" }], 1600);
  });
}

/** Go to the person's message before or after what is on the screen. */
export function stepMessage(flow: string, by: 1 | -1) {
  const talk = talkOf(flow);
  if (!talk) return;
  const area = scrollerOf(talk);
  const top = area.getBoundingClientRect().top + 16;
  const all = [...talk.querySelectorAll<HTMLElement>("[data-mine]")].map((el) => el.getBoundingClientRect().top - top);
  const next = by < 0 ? all.filter((at) => at < -4).pop() : all.find((at) => at > 4);
  area.scrollTop = next !== undefined ? area.scrollTop + next : by < 0 ? 0 : area.scrollHeight;
}

/** Look through a flow's messages, also those that are not on the page yet. */
export function FindBar({ flow, visible = true }: { flow: string; visible?: boolean }) {
  const opened = useFind((s) => s.flow === flow);
  return opened ? <Bar flow={flow} visible={visible} /> : null;
}

function Bar({ flow, visible }: { flow: string; visible: boolean }) {
  const [words, setWords] = useState("");
  const [hits, setHits] = useState<Hit[]>();
  const [picked, setPicked] = useState(0);
  // The list goes away once a message is on show, and comes back with the next letter.
  const [listed, setListed] = useState(true);
  const box = useRef<HTMLInputElement>(null);
  const wanted = words.trim();

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      api.findInChat(flow, wanted).then((found) => {
        if (!active) return;
        setHits(found);
        setPicked(found.length - 1);
      }, () => active && setHits([]));
    }, wanted ? 150 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [flow, wanted]);
  useEffect(() => () => mark(null), []);

  const close = () => {
    useFind.setState({ flow: null });
    if (!isTouch()) toFront();
  };
  useLayer(visible, close);
  const show = (index: number) => {
    const hit = hits?.[index];
    if (!hit) return;
    setPicked(index);
    setListed(false);
    if (!isTouch()) box.current?.focus();
    goTo(flow, hit.id, wanted);
  };
  const step = (by: 1 | -1) => {
    if (!hits?.length) return;
    const next = (picked + by + hits.length) % hits.length;
    if (listed) setPicked(next);
    else show(next);
  };
  return (
    // A row of its own, so that nothing it finds is behind it.
    <div className="relative z-10 flex h-13 shrink-0 justify-end px-3 pt-2">
      <div role="search" aria-label="Find in this flow"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          const act = { Escape: close, ArrowUp: () => step(-1), ArrowDown: () => step(1), Enter: () => (listed ? show(picked) : step(e.shiftKey ? 1 : -1)) }[e.key];
          if (!act || (e.key === "Enter" && e.target !== box.current)) return;
          e.preventDefault();
          e.stopPropagation();
          act();
        }}
        className="flex h-fit w-96 max-w-full flex-col overflow-hidden rounded-md border border-border-strong bg-card shadow-xl">
        <div className="flex items-center gap-0.5 pl-3 pr-1 [&>svg]:size-3.5 [&>svg]:shrink-0">
          <Search className="text-muted-foreground" />
          <input ref={box} autoFocus aria-label="Words to find" value={words} placeholder="Find in this flow"
            onChange={(e) => { setWords(e.target.value); setListed(true); }} onClick={() => setListed(true)}
            className="h-10 min-w-0 flex-1 bg-transparent px-2 text-body outline-none pointer-coarse:text-base" />
          {!!hits?.length && <span role="status" className="shrink-0 px-1 text-label tabular-nums text-muted-foreground">{picked + 1} of {hits.length}</span>}
          <IconButton label="The one before" disabled={!hits?.length} onClick={() => { setListed(false); show((picked - (listed ? 0 : 1) + hits!.length) % hits!.length); }}><ArrowUp /></IconButton>
          <IconButton label="The one after" disabled={!hits?.length} onClick={() => show((picked + 1) % hits!.length)}><ArrowDown /></IconButton>
          <IconButton label="Close" onClick={close}><X /></IconButton>
        </div>
        {listed && hits && (
          <ul aria-label={wanted ? "Messages found" : "Your messages"} className="max-h-[45vh] overflow-y-auto border-t border-border p-1">
            {hits.map((hit, index) => (
              <li key={hit.id}>
                <button type="button" aria-current={index === picked || undefined} onClick={() => show(index)}
                  ref={index === picked ? (el) => el?.scrollIntoView?.({ block: "nearest" }) : undefined}
                  className={cn("flex min-h-8 w-full items-baseline gap-2 rounded-sm px-2 py-1 text-left text-body hover:bg-muted pointer-coarse:min-h-11", index === picked && "bg-muted")}>
                  {!!wanted && <span className="w-10 shrink-0 text-label text-muted-foreground">{hit.mine ? "You" : "Agent"}</span>}
                  <span className="min-w-0 flex-1 truncate">{hit.text}</span>
                  {hit.at && <span className="shrink-0 text-label text-muted-foreground">{ago(hit.at)}</span>}
                </button>
              </li>
            ))}
            {!hits.length && <li className="px-2 py-2 text-body text-muted-foreground">{wanted ? "Nobody said this here." : "No messages yet."}</li>}
          </ul>
        )}
      </div>
    </div>
  );
}
