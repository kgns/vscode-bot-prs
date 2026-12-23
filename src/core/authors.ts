/**
 * Normalizes an author login or a configured author so they can be compared:
 * lowercase, without an `app/` prefix (GitHub search syntax) and without a
 * `[bot]` suffix (GitHub REST login of an app).
 */
export function normalizeAuthor(login: string): string {
  return login
    .trim()
    .toLowerCase()
    .replace(/^app\//, '')
    .replace(/\[bot\]$/, '');
}

/** Returns the configured authors normalized, without empty or duplicate entries, in the given order. */
export function normalizeAuthors(configured: readonly string[]): string[] {
  const result: string[] = [];
  for (const entry of configured) {
    const normalized = normalizeAuthor(entry);
    if (normalized && !result.includes(normalized)) {
      result.push(normalized);
    }
  }
  return result;
}

/** Returns the normalized configured author that `login` matches, or `undefined`. */
export function matchAuthor(login: string, normalizedAuthors: readonly string[]): string | undefined {
  const normalized = normalizeAuthor(login);
  return normalizedAuthors.includes(normalized) ? normalized : undefined;
}

/** Display name for a normalized author id: `dependabot` becomes `Dependabot`. */
export function authorDisplayName(author: string): string {
  return author.charAt(0).toUpperCase() + author.slice(1);
}
