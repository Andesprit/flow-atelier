import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { act } from "./actions";
import { api, reason, type AgentTools } from "./api";
import { AGENT_BROWSER } from "./BrowserPane";
import { IconButton } from "./ui";

/** What many people want their agents to have, as far as they do not have it yet. */
const READY = [
  { name: "playwright", text: AGENT_BROWSER, about: "A browser: agents open pages, click, and look at what they build" },
  { name: "context7", text: "npx -y @upstash/context7-mcp", about: "The current documentation of libraries" },
];

type Tried = { busy: true } | { tools: string[] } | { failed: string };

/** Tool servers that every agent gets, and the way to add one. */
export function Tools() {
  const [now, setNow] = useState<AgentTools>();
  const [text, setText] = useState("");
  const [wrong, setWrong] = useState("");
  const [tried, setTried] = useState<Record<string, Tried>>({});
  useEffect(() => { void act(api.tools()).then(setNow); }, []);

  const change = async (work: Promise<AgentTools>) => { const next = await act(work); if (next) setNow(next); };
  const test = async (name: string) => {
    const said = (one: Tried) => setTried((all) => ({ ...all, [name]: one }));
    said({ busy: true });
    await api.tryTools(name).then(({ tools }) => said({ tools }), (error) => said({ failed: reason(error) }));
  };
  const add = async (what: string) => {
    try {
      const { added, ...next } = await api.addTools(what);
      setNow(next);
      if (what === text) setText("");
      setWrong("");
      for (const name of added) void test(name);
    } catch (error) { setWrong(reason(error)); }
  };
  if (!now) return null;
  const has = (name: string) => [...now.servers, ...now.found].some((one) => one.name.includes(name) || one.about.includes(name));
  const ready = READY.filter(({ name }) => !has(name));
  return (
    <section aria-label="Tools for agents" className="grid min-w-0 gap-3 border-t border-border pt-5">
      <h3 className="font-sans text-body font-normal">Tools for every agent
        <span className="block text-label text-muted-foreground">MCP servers. Each agent also keeps those of its own. A flow gets a change with its next message.</span>
      </h3>
      {now.servers.length > 0 && (
        <ul className="grid gap-1">
          {now.servers.map((server) => {
            const result = tried[server.name];
            return (
              <li key={server.name} className="min-w-0 rounded-sm border border-border py-1.5 pl-3 pr-1.5">
                <div className="flex items-center gap-2">
                  <label className="flex min-w-0 flex-1 items-start gap-2 text-body pointer-coarse:min-h-11 pointer-coarse:items-center">
                    <input type="checkbox" checked={server.on} onChange={(e) => void change(api.turnTools(server.name, e.target.checked))} className="mt-0.5 accent-primary" />
                    <span className="min-w-0">{server.name}
                      <span className="block truncate font-mono text-label text-muted-foreground" title={server.about}>{server.about}</span>
                    </span>
                  </label>
                  <Button type="button" size="sm" variant="ghost" disabled={!!result && "busy" in result} onClick={() => void test(server.name)}>Test</Button>
                  <IconButton label={`Remove ${server.name}`} onClick={() => void change(api.removeTools(server.name))}><X /></IconButton>
                </div>
                {server.missing.length > 0 && <p className="text-label text-warning">Agents go without it until {server.missing.join(" and ")} {server.missing.length === 1 ? "is" : "are"} set where Atelier starts.</p>}
                {result && !server.missing.length && (
                  <p role="status" className={"failed" in result ? "whitespace-pre-wrap break-words text-label text-destructive" : "text-label text-muted-foreground"}>
                    {"busy" in result ? "Starting it…" : "failed" in result ? result.failed
                      : <><span className="text-ok">It works.</span> {result.tools.length} tool{result.tools.length === 1 ? "" : "s"}: {result.tools.slice(0, 8).join(", ")}{result.tools.length > 8 && ` and ${result.tools.length - 8} more`}</>}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {ready.length > 0 && (
        <ul className="grid grid-cols-1">
          {ready.map((one) => (
            <li key={one.name} className="flex min-h-8 min-w-0 items-center gap-2 text-body">
              <span className="shrink-0">{one.name}</span>
              <span className="min-w-0 flex-1 truncate text-label text-muted-foreground" title={one.text}>{one.about}</span>
              <IconButton label={`Add ${one.name}`} onClick={() => void add(one.text)}><Plus /></IconButton>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(e) => { e.preventDefault(); void add(text); }} className="grid gap-1.5">
        <label className="grid gap-1.5 text-body">Add one
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={text.includes("\n") ? 6 : 2} spellCheck={false}
            placeholder={"npx @playwright/mcp@latest"}
            className="w-full resize-y rounded-sm border border-border-strong bg-background px-3 py-2 font-mono text-body outline-none focus-visible:border-primary pointer-coarse:text-base" />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <p className={wrong ? "min-w-0 flex-1 basis-60 text-label text-destructive" : "min-w-0 flex-1 basis-60 text-label text-muted-foreground"} role={wrong ? "alert" : undefined}>
            {wrong || "Paste its command, its web address, or the JSON from its docs."}
          </p>
          <Button type="submit" size="sm" variant="outline" disabled={!text.trim()}>Add</Button>
        </div>
      </form>
      {now.found.length > 0 && (
        <div>
          <p className="mb-1 text-label text-muted-foreground">Only one agent has these. Give them to all:</p>
          <ul className="grid grid-cols-1">
            {now.found.map((one) => (
              <li key={one.name} className="flex min-h-8 min-w-0 items-center gap-2 text-body">
                <span className="shrink-0">{one.name}</span>
                <span className="min-w-0 flex-1 truncate text-label text-muted-foreground" title={one.about}>{one.agent} · <span className="font-mono">{one.about}</span></span>
                <IconButton label={`Give ${one.name} to every agent`} onClick={() => void change(api.takeTools(one.harness, one.name))}><Plus /></IconButton>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
