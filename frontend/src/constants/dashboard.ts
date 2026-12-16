import { workspaceKey } from "@/config/workspace";
export const FLOW_HISTORY_SCROLL_THRESHOLD = 8;

export const FLOW_LOGS_SCROLL_THRESHOLD = 2;

export const CONDUIT_INPUTS_STORAGE_KEY = "atelier.conduitInputs";

export const CONDUIT_RUN_PATHS_STORAGE_KEY = "atelier.runPaths";

export const DRAFT_CONDUIT_STORAGE_KEY = workspaceKey("atelier.draftConduit");

export const CONDUIT_STORAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const SELECTED_CONDUIT_STORAGE_KEY = workspaceKey("atelier.selectedConduit");

/** Set when the person turned desktop notifications on from the top bar. */
export const NOTIFY_STORAGE_KEY = workspaceKey("atelier.notify");
