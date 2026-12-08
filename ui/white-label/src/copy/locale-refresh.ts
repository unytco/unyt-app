const registry = new Set<{ requestUpdate: () => void }>();
export const registerForLocaleRefresh = (c: { requestUpdate: () => void }) => (
  registry.add(c),
  () => registry.delete(c)
);
export const refreshAllForLocale = () => {
  for (const c of registry) c.requestUpdate();
};
