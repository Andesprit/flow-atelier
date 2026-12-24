import { workspaceKey } from "@/config/workspace";
import type { ColumnId } from "@/types/task";

export const KANBAN_COLUMNS: Array<{ id: ColumnId; title: string }> = [
  { id: "todo", title: "To do" },
  { id: "in_progress", title: "In progress" },
  { id: "done", title: "Done" },
];

export const STATUS_BORDER: Record<string, string> = {
  idle: "border-border/60",
  needs_human: "border-warning",
  complete: "border-ok",
};

export const PROJECTS_KEY = workspaceKey("atelier-projects");
export const ACTIVE_PROJECT_KEY = workspaceKey("atelier-active-project");
export const TASKS_KEY = workspaceKey("atelier-tasks");
