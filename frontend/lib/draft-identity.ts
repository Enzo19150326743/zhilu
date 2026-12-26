import type { LibraryMatch, NoteDraft, SummaryHighlight } from "./types";

// A candidate describes a source suggestion; each insertion is its own editable
// note. Deriving its ID from the candidate aliases edits and deletions.
export function newDraftEntry(
  entry: SummaryHighlight,
  existing: SummaryHighlight[]
): SummaryHighlight {
  const base = "draft-" + (globalThis.crypto?.randomUUID?.() ??
    Date.now() + "-" + Math.random().toString(36).slice(2));
  const occupied = new Set(existing.map((highlight) => highlight.id));
  return { ...entry, id: availableId(base, occupied) };
}

function availableId(base: string, used: Set<string>) {
  let id = base;
  for (let suffix = 1; used.has(id); suffix++) id = base + "-" + suffix;
  return id;
}

// Older clients reused candidate IDs. Preserve order, all text and the first
// occurrence. Repair only in memory until the user explicitly saves a change.
export function repairDraftIds(draft?: NoteDraft | null): NoteDraft | null {
  if (!draft) return null;
  const occupied = new Set(draft.highlights.map((highlight) => highlight.id));
  if (occupied.size === draft.highlights.length) return draft;
  const seen = new Set<string>();
  const highlights = draft.highlights.map((entry, index) => {
    if (!seen.has(entry.id)) {
      seen.add(entry.id);
      return entry;
    }
    const id = availableId("recovered-" + index, occupied);
    occupied.add(id);
    return { ...entry, id };
  });
  return { ...draft, highlights };
}

export function resolveDraftMatch(
  hit: LibraryMatch | undefined,
  original: NoteDraft | null | undefined,
  repaired: NoteDraft | null
) {
  if (hit?.kind !== "note" || original === repaired) return hit;
  // The backend returned the original ID plus the absolute position, not the
  // filtered preview's index. Never resolve an ambiguous key by text alone.
  const id = repaired?.highlights[hit.index]?.id;
  return id && original?.highlights[hit.index]?.id === hit.note_id
    ? { ...hit, note_id: id }
    : { ...hit, note_id: null };
}
