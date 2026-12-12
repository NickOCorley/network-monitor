/** Device tags: cleaning what people type. Client-safe. */

export const MAX_TAG_LENGTH = 40;
export const MAX_TAGS = 20;

/** Trimmed, single-spaced, at most 40 characters; "" when there's nothing left. */
export function cleanTag(input: string): string {
  return input.replace(/\s+/g, " ").trim().slice(0, MAX_TAG_LENGTH).trim();
}

/** Clean, without duplicates that differ only in case (the first spelling wins), in the given order. */
export function cleanTags(list: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const t = cleanTag(raw);
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out.slice(0, MAX_TAGS);
}

/** Matches regardless of case, the way tags are compared everywhere. */
export const hasTag = (tags: readonly string[], tag: string) => tags.some((t) => t.toLowerCase() === tag.toLowerCase());
