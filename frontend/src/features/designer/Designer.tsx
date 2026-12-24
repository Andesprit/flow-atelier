import { useState, useCallback, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { useConduits, getConduitSync } from "@/services/ConduitProvider";
import { createConduit, updateConduit } from "@/services/api/conduits";
import {
  loadDraftConduit,
  saveDraftConduit,
  clearDraftConduit,
} from "@/services/storage/draft-conduit";
import type { Conduit, ConduitTask, ToolType } from "@/types/conduit";
import { escapeRegExp } from "@/utils/regex";
import { Canvas } from "./components/Canvas";
import { ToolPanel } from "./components/ToolPanel";
import { Inspector } from "./components/Inspector";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogTrigger,
  DialogClose,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetTrigger,
} from "@/components/ui/sheet";
import { ScrollArea } from "@/components/ui/scroll-area";
import { IconButton, Menu } from "@/features/work/ui";
import { plural } from "@/features/work/Steps";
import { FlowThumb } from "@/features/flow/FlowMap";
import { renderConduitYaml } from "@/utils/yaml";
import { useUndoState } from "@/hooks/useUndoState";
import { TIGHT, useIsMobile } from "@/hooks/useIsMobile";
import { renameConditionSource, toWireTasks } from "@/utils/conditions";
import { ChevronDown, Ellipsis, FilePlus2, FileCode2, Plus, Redo2, Undo2 } from "lucide-react";

import { interactionError } from "./interaction-policy";

function initConduit(conduits: Conduit[]): Conduit {
  return (
    loadDraftConduit() ??
    structuredClone(getConduitSync("deploy_pipeline", conduits) ?? {
      name: "new_conduit",
      description: "",
      inputs: {},
      tasks: [],
    })
  );
}

export function Designer() {
  const { conduits: allConduits, refresh } = useConduits();
  const [conduit, setConduit, undo, redo] = useUndoState<Conduit>(() => initConduit(allConduits));
  const [saving, setSaving] = useState(false);
  const conduitName = useRef(conduit.name);
  conduitName.current = conduit.name;

  // Single place the browser draft is written. Persisting inside the setter
  // instead missed Undo and Redo, which change the canvas without going
  // through it — so reloading resurrected an edit the user had visibly undone.
  // Skipping the mount pass keeps "opened the designer and touched nothing"
  // from leaving a draft behind.
  const persisted = useRef(false);
  useEffect(() => {
    if (!persisted.current) {
      persisted.current = true;
      return;
    }
    saveDraftConduit(conduit);
  }, [conduit]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((mod && e.key === "y") || (mod && e.shiftKey && e.key === "z")) {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  const [selectedName, setSelectedName] = useState<string | undefined>();
  const [yamlOpen, setYamlOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createDesc, setCreateDesc] = useState("");
  const [createTimeout, setCreateTimeout] = useState("3600");
  const [createMaxConcurrency, setCreateMaxConcurrency] = useState("1");
  const navigate = useNavigate();
  const isMobile = useIsMobile(TIGHT);
  const [toolPanelOpen, setToolPanelOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);

  const updateTask = useCallback(
    (name: string, partial: Partial<ConduitTask>) => {
      const newName = partial.name && partial.name !== name ? partial.name : null;
      setConduit((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) => {
          if (t.name === name) return { ...t, ...partial };
          if (!newName) return t;
          return {
            ...t,
            dependsOn: t.dependsOn.map((d) => (d === name ? newName : d)),
            conditions: renameConditionSource(t.conditions, name, newName),
          };
        }),
      }));
      if (newName) setSelectedName(newName);
    },
    [setConduit],
  );

  const deleteTask = useCallback((name: string) => {
    setConduit((prev) => ({
      ...prev,
      tasks: prev.tasks
        .filter((t) => t.name !== name)
        .map((t) => ({
          ...t,
          dependsOn: t.dependsOn.filter((d) => d !== name),
        })),
    }));
    setSelectedName((prev) => (prev === name ? undefined : prev));
  }, [setConduit]);

  const addTask = useCallback((tool: ToolType, after?: string) => {
    // A name of its own at once, for the canvas tells steps apart by it.
    const taken = new Set(conduit.tasks.map((t) => t.name));
    let n = 1;
    while (taken.has(`step_${n}`)) n++;
    const name = `step_${n}`;
    setConduit((prev) => ({
      ...prev,
      tasks: [...prev.tasks, { name, tool, description: "", task: "", dependsOn: after ? [after] : [] }],
    }));
    setSelectedName(name);
    if (isMobile) setInspectorOpen(true);
  }, [conduit.tasks, setConduit, isMobile]);

  const tidy = useCallback(() => {
    setConduit((prev) => prev.tasks.some((t) => t.position)
      ? { ...prev, tasks: prev.tasks.map(({ position: _, ...task }) => task) } : prev);
  }, [setConduit]);

  const addInput = useCallback(
    (name: string, hint: string) => {
      setConduit((prev) => ({
        ...prev,
        inputs: { ...prev.inputs, [name]: hint },
      }));
    },
    [setConduit],
  );

  const removeInput = useCallback(
    (name: string) => {
      const ref = `{{inputs.${name}}}`;
      const esc = escapeRegExp(name);
      const refRe = new RegExp(`\\$\\{inputs\\.${esc}\\}|\\{\\{inputs\\.${esc}\\}\\}`, "g");
      setConduit((prev) => {
        const { [name]: _, ...rest } = prev.inputs;
        return {
          ...prev,
          inputs: rest,
          tasks: prev.tasks.map((t) => ({
            ...t,
            task: t.task.replaceAll(ref, ""),
            ...(t.inputs
              ? {
                  inputs: Object.fromEntries(
                    Object.entries(t.inputs).map(([k, v]) => [k, v.replaceAll(refRe, "")]),
                  ),
                }
              : {}),
          })),
        };
      });
    },
    [setConduit],
  );

  const selectedTask = conduit.tasks.find((t) => t.name === selectedName);

  const handleSelect = useCallback(
    (task: ConduitTask | undefined) => {
      setSelectedName(task?.name);
      if (task && isMobile) setInspectorOpen(true);
    },
    [isMobile],
  );

  const handleSelectConduit = useCallback((name: string) => {
    const c = getConduitSync(name, allConduits);
    if (c) {
      setConduit(structuredClone(c));
      setSelectedName(undefined);
    }
  }, [setConduit, allConduits]);

  // The Dashboard asks for one of its workflows, or for a new one. Undo brings back what was here.
  const { state: wanted } = useLocation() as { state?: { open?: string; create?: boolean } | null };
  useEffect(() => {
    if (!wanted?.create && !(wanted?.open && getConduitSync(wanted.open, allConduits))) return;
    if (wanted.create) setCreateOpen(true);
    else if (wanted.open !== conduitName.current) handleSelectConduit(wanted.open!);
    navigate(".", { replace: true, state: null });
  }, [wanted, allConduits, handleSelectConduit, navigate]);

  const handlePickerSelect = useCallback((name: string) => {
    handleSelectConduit(name);
    setPickerOpen(false);
  }, [handleSelectConduit]);

  const handleCreate = () => {
    const name = createName.trim();
    if (!name) return;
    const timeout = Number(createTimeout) || undefined;
    const maxConcurrency = Number(createMaxConcurrency) || undefined;
    const draft: Conduit = {
      name,
      description: createDesc.trim(),
      timeout,
      maxConcurrency,
      runPath: "",
      inputs: {},
      tasks: [],
    };
    setConduit(draft);
    setCreateOpen(false);
    setCreateName("");
    setCreateDesc("");
    setCreateTimeout("3600");
    setCreateMaxConcurrency("1");
  };

  const isNew = !allConduits.some((c) => c.name === conduit.name);
  /** What it still needs before it can be saved. */
  const lacks = !conduit.name.trim() ? "Give it a name first"
    : !conduit.tasks.length ? "Add a step first"
    : !conduit.description.trim() ? "Say what it does first"
    : interactionError(conduit.interaction);

  const handleSave = async () => {
    const policyError = interactionError(conduit.interaction);
    if (policyError) {
      toast.error(policyError);
      return;
    }
    setSaving(true);
    const payload = {
      name: conduit.name,
      description: conduit.description,
      inputs: conduit.inputs,
      timeout: conduit.timeout,
      maxConcurrency: conduit.maxConcurrency,
      interaction: conduit.interaction,
      // Fold the conditions map back into `depends_on` DSL strings — the
      // backend has no `conditional_on` field and would silently drop it,
      // turning every gate the designer drew into a plain dependency.
      tasks: toWireTasks(conduit.tasks),
    };
    try {
      if (!isNew) {
        await updateConduit({ ...payload, ...(conduit.recipeScope && { recipeScope: conduit.recipeScope }) });
      } else {
        await createConduit(payload);
      }
      refresh();
      clearDraftConduit();
      toast.success(`Saved ${conduit.name}`);
      // Navigate straight away rather than on a timer: the toast outlives the
      // route change, and the old setTimeout could fire after unmount.
      navigate("/dashboard");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save it");
    } finally {
      setSaving(false);
    }
  };

  const panel = (
    <ToolPanel conduit={conduit} isNew={isNew}
      onChange={(patch) => setConduit((prev) => ({ ...prev, ...patch }))}
      onAddTask={(tool) => { setToolPanelOpen(false); addTask(tool); }}
      onAddInput={addInput} onRemoveInput={removeInput} />
  );
  const inspector = selectedTask && (
    <Inspector task={selectedTask} conduit={conduit} conduits={allConduits} onUpdateTask={updateTask}
      conduitInputs={conduit.inputs} onAddInput={addInput}
      onDelete={() => { deleteTask(selectedTask.name); setInspectorOpen(false); }}
      onClose={isMobile ? undefined : () => setSelectedName(undefined)} />
  );

  return (
    <div data-route="designer" className="flex h-full w-full flex-col">
      <header data-testid="designer-actions" className="flow-sky flex shrink-0 items-center gap-1 border-b px-2 lg:pl-3 lg:pr-3">
        <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
          <DialogTrigger asChild>
            <button type="button" data-testid="open-conduit" aria-label={`${conduit.name || "No name yet"}, open another workflow`}
              className="flex h-10 min-w-0 shrink-0 items-center gap-2 rounded-sm pl-2 pr-1.5 transition-colors hover:bg-muted max-lg:shrink">
              <h1 className="truncate text-panel font-semibold">{conduit.name || "No name yet"}</h1>
              <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </button>
          </DialogTrigger>
          <OpenConduitDialogContent
            allConduits={allConduits}
            currentName={conduit.name}
            onSelect={handlePickerSelect}
          />
        </Dialog>
        <p className="min-w-0 flex-1 truncate text-body text-muted-foreground max-lg:invisible" title={conduit.description}>{conduit.description}</p>

        <IconButton label="Undo (Ctrl+Z)" onClick={() => undo()} className="size-9"><Undo2 /></IconButton>
        <IconButton label="Redo (Ctrl+Shift+Z / Ctrl+Y)" onClick={() => redo()} className="size-9"><Redo2 /></IconButton>
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogTrigger asChild>
            <Button variant="ghost" size="sm" data-testid="new-conduit" className="max-lg:hidden">New</Button>
          </DialogTrigger>
          <CreateConduitDialogContent
            name={createName}
            setName={setCreateName}
            desc={createDesc}
            setDesc={setCreateDesc}
            timeout={createTimeout}
            setTimeout={setCreateTimeout}
            maxConcurrency={createMaxConcurrency}
            setMaxConcurrency={setCreateMaxConcurrency}
            onCreate={handleCreate}
          />
        </Dialog>
        <Sheet open={yamlOpen} onOpenChange={setYamlOpen}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="sm" data-testid="preview-yaml" className="max-lg:hidden">Workflow file</Button>
          </SheetTrigger>
          <PreviewYamlSheetContent conduit={conduit} />
        </Sheet>
        <Menu label="Workflow actions" align="end" items={[
          { label: "New workflow", icon: <FilePlus2 />, onSelect: () => setCreateOpen(true) },
          { label: "Workflow file", icon: <FileCode2 />, onSelect: () => setYamlOpen(true) },
        ]}>
          <IconButton label="Workflow actions" className="size-9 lg:hidden"><Ellipsis /></IconButton>
        </Menu>
        {/* The reason is in the title of what holds the button, for a button that is off shows none. */}
        <span title={lacks ?? undefined} className="ml-1 shrink-0">
          <Button size="sm" onClick={handleSave} disabled={!!lacks || saving} data-testid="designer-save">
            {saving ? "Saving…" : <span>Save<span className="max-lg:sr-only"> workflow</span></span>}
          </Button>
        </span>
      </header>

      <div className="flex min-h-0 flex-1">
        <section aria-label="Canvas" className="relative min-w-0 flex-1">
          <Canvas
            conduit={conduit}
            onSelect={handleSelect}
            onUpdateTask={updateTask}
            onDeleteTask={deleteTask}
            onAddTask={addTask}
            onTidy={tidy}
          />
          {isMobile && (
            <Button type="button" variant="outline" onClick={() => setToolPanelOpen(true)} className="absolute top-3 right-3 z-dropdown shadow-md">
              <Plus className="size-4" aria-hidden /> Steps and inputs
            </Button>
          )}
        </section>
        {/* As wide with a step as without one, so that the canvas stays where it is. */}
        {!isMobile && <aside className="w-[332px] shrink-0 overflow-y-auto border-l border-border">{inspector || panel}</aside>}
      </div>

      <Sheet open={toolPanelOpen} onOpenChange={setToolPanelOpen}>
        <SheetContent side="right" className="w-full overflow-auto sm:max-w-md" aria-describedby={undefined}>
          <SheetTitle className="sr-only">Steps and inputs</SheetTitle>
          {panel}
        </SheetContent>
      </Sheet>
      <Sheet open={isMobile && inspectorOpen && !!selectedTask} onOpenChange={setInspectorOpen}>
        <SheetContent side="right" className="w-full overflow-auto sm:max-w-md" aria-describedby={undefined}>
          <SheetTitle className="sr-only">Step</SheetTitle>
          {inspector}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function OpenConduitDialogContent({
  allConduits,
  currentName,
  onSelect,
}: {
  allConduits: Conduit[];
  currentName: string;
  onSelect: (name: string) => void;
}) {
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Open a workflow</DialogTitle>
        <DialogDescription>What is on the canvas now is replaced. Undo brings it back.</DialogDescription>
      </DialogHeader>
      <div className="-mx-2 max-h-[min(26rem,60dvh)] overflow-auto">
        {allConduits.map((c) => (
          <button
            key={c.name}
            type="button"
            aria-current={c.name === currentName || undefined}
            onClick={() => onSelect(c.name)}
            className="flex w-full items-center gap-3 rounded-sm px-2 py-2 text-left transition-colors hover:bg-muted aria-current:bg-muted"
          >
            <FlowThumb steps={c.tasks} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-item font-semibold leading-tight">{c.name}</span>
              {c.description && <span className="line-clamp-2 text-label leading-snug text-muted-foreground">{c.description}</span>}
            </span>
            <span className="shrink-0 text-label tabular-nums text-muted-foreground">{plural(c.tasks.length, "step")}</span>
          </button>
        ))}
        {allConduits.length === 0 && <p className="px-2 py-4 text-body text-muted-foreground">No workflows are saved yet.</p>}
      </div>
    </DialogContent>
  );
}

function CreateConduitDialogContent({
  name,
  setName,
  desc,
  setDesc,
  timeout,
  setTimeout,
  maxConcurrency,
  setMaxConcurrency,
  onCreate,
}: {
  name: string;
  setName: (v: string) => void;
  desc: string;
  setDesc: (v: string) => void;
  timeout: string;
  setTimeout: (v: string) => void;
  maxConcurrency: string;
  setMaxConcurrency: (v: string) => void;
  onCreate: () => void;
}) {
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>New workflow</DialogTitle>
        <DialogDescription>You add its steps on the canvas after this.</DialogDescription>
      </DialogHeader>
      <div className="grid gap-4 py-2">
        <div className="grid gap-2">
          <Label htmlFor="conduit-name">Name</Label>
          <Input
            id="conduit-name"
            placeholder="e.g. my_pipeline"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onCreate();
            }}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="conduit-desc">Description</Label>
          <Input
            id="conduit-desc"
            placeholder="What it does"
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onCreate();
            }}
          />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div className="grid gap-2">
            <Label htmlFor="conduit-timeout">Time limit in seconds</Label>
            <Input
              id="conduit-timeout"
              type="number"
              min={1}
              placeholder="3600"
              value={timeout}
              onChange={(e) => setTimeout(e.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="conduit-max-concurrency">Steps at the same time</Label>
            <Input
              id="conduit-max-concurrency"
              type="number"
              min={1}
              placeholder="1"
              value={maxConcurrency}
              onChange={(e) => setMaxConcurrency(e.target.value)}
            />
          </div>
        </div>
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" size="sm">Cancel</Button>
        </DialogClose>
        <Button size="sm" onClick={onCreate} data-testid="create-conduit-submit">
          Create
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function PreviewYamlSheetContent({ conduit }: { conduit: Conduit }) {
  return (
    <SheetContent
      side="right"
      className="flex w-full flex-col sm:max-w-[560px]"
      data-testid="yaml-sheet"
    >
      <SheetHeader>
        <SheetTitle>Workflow file</SheetTitle>
        <SheetDescription>What the canvas is as a file. It is written when you save.</SheetDescription>
      </SheetHeader>
      <ScrollArea className="flex-1 px-6 py-4">
        <pre
          data-testid="yaml-contents"
          className="whitespace-pre font-mono text-label leading-relaxed text-foreground"
        >
          {renderConduitYaml(conduit)}
        </pre>
      </ScrollArea>
    </SheetContent>
  );
}
