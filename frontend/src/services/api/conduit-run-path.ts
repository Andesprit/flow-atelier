import { CONDUIT_INPUTS_STORAGE_KEY, CONDUIT_RUN_PATHS_STORAGE_KEY } from "@/constants/dashboard";

// Old versions saved arbitrary inputs and paths by conduit name, across projects.
export function forgetLegacyValues() {
  try {
    localStorage.removeItem(CONDUIT_INPUTS_STORAGE_KEY);
    localStorage.removeItem(CONDUIT_RUN_PATHS_STORAGE_KEY);
  } catch { /* Storage may be disabled. */ }
}

export function loadRunPath(scope?: string): string | null {
  if (!scope) return null;
  try {
    const raw = sessionStorage.getItem(CONDUIT_RUN_PATHS_STORAGE_KEY);
    const paths = raw && JSON.parse(raw);
    return paths && typeof paths[scope] === "string" ? paths[scope] : null;
  } catch { return null; }
}

export function saveRunPath(scope: string, path: string | null): boolean {
  if (!scope) return false;
  try {
    const raw = sessionStorage.getItem(CONDUIT_RUN_PATHS_STORAGE_KEY);
    const paths = { ...(raw ? JSON.parse(raw) : {}) };
    if (path === null) delete paths[scope];
    else paths[scope] = path;
    if (Object.keys(paths).length) sessionStorage.setItem(CONDUIT_RUN_PATHS_STORAGE_KEY, JSON.stringify(paths));
    else sessionStorage.removeItem(CONDUIT_RUN_PATHS_STORAGE_KEY);
    return true;
  } catch { return false; }
}
