// The local server embeds only a hash. Keep separate projects on the same port
// from opening one another's drafts, selections or cards.
export function workspaceKey(key: string) {
  const id = typeof document !== "undefined"
    ? document.querySelector<HTMLMetaElement>('meta[name="atelier-workspace"]')?.content
    : undefined;
  return id && /^[a-f0-9]{64}$/.test(id) ? key + ":" + id : key;
}
