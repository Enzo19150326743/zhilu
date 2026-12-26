import type { SummaryHighlight } from "./types";

export function excerptRange(start?: number | null, end?: number | null): string | null {
  if (
    start == null || end == null || !Number.isFinite(start) || !Number.isFinite(end) ||
    start < 0 || end <= start || end >= 1_000_000_000
  ) return null;
  return [start, end].map((value) => {
    const ms = Math.round(value * 1000);
    const seconds = Math.floor(ms / 1000);
    const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
    if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
    const suffix = ms % 1000 ? "." + String(ms % 1000).padStart(3, "0").replace(/0+$/, "") : "";
    return parts.map((v) => String(v).padStart(2, "0")).join(":") + suffix;
  }).join("–");
}

export function manualExcerptRange(highlight: SummaryHighlight) {
  return highlight.source === "manual" && highlight.source_type !== "shownotes"
    ? excerptRange(highlight.start, highlight.end)
    : null;
}

// Overlapping subtitles can share start times. An exact, unique interval
// wins. Otherwise only a unique, ordered pair of boundaries can be trusted.
export function excerptPositions(
  segments: Array<{ start: number; end: number }>,
  highlights: SummaryHighlight[],
  sourceType?: string | null
): Map<string, number> {
  const starts = new Map<number, number | null>();
  const ends = new Map<number, number | null>();
  const ranges = new Map<string, number | null>();
  const positions = new Map<string, number>();
  if (sourceType === "shownotes" || !highlights.length) return positions;
  segments.forEach(({ start, end }, index) => {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return;
    const key = start + ":" + end;
    ranges.set(key, ranges.has(key) ? null : index);
    starts.set(start, starts.has(start) ? null : index);
    ends.set(end, ends.has(end) ? null : index);
  });
  for (const note of highlights) {
    if (note.source !== "manual" || note.start == null || note.end == null || note.start >= note.end) continue;
    if (note.source_type && note.source_type !== sourceType && note.source_type !== "transcript") continue;
    const exact = ranges.get(note.start + ":" + note.end);
    if (exact === null) continue;
    if (exact !== undefined) {
      positions.set(note.id, exact);
      continue;
    }
    const first = starts.get(note.start);
    const last = ends.get(note.end);
    if (first != null && last != null && first < last) positions.set(note.id, first);
  }
  return positions;
}
