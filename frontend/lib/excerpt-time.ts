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
