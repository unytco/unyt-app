type Published = { published_at?: number };

export function sortVersionsByPublishedAtDesc<T extends Published>(versions: T[]): T[] {
  return [...versions].sort((a, b) => (b.published_at ?? 0) - (a.published_at ?? 0));
}

export function newestVersion<T extends Published>({
  smart_agreement,
  other_versions,
}: {
  smart_agreement: T;
  other_versions: T[];
}): T {
  return sortVersionsByPublishedAtDesc([smart_agreement, ...other_versions])[0]!;
}
