import type { ToolType } from "@/types/conduit";

/**
 * How a task's text reads a conduit input when it is inserted after `before`.
 *
 * A shell step reads an environment variable, because a template value would be
 * put into the command and run as code (docs/reference/conduit-yaml.md, "Values
 * in shell steps"). The name mirrors `env_var_name` in modules/templating.py.
 */
export function inputRef(tool: ToolType, name: string, before: string): string {
  if (tool !== "tool:bash") return `{{inputs.${name}}}`;
  const variable = `INPUT_${name.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}`;
  const quotes = before.replace(/\\./g, "").split('"').length - 1;
  // Inside quotes the author opened, more quotes would close them.
  return quotes % 2 ? `\${${variable}}` : `"$${variable}"`;
}
