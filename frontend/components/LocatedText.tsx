import type { LibraryMatch } from "@/lib/types";
import styles from "./LibrarySearch.module.css";

// Recheck the visible text against the preview: the user may have edited the
// note or regenerated the transcript between submitting and opening a result.
export function LocatedText({ text, hit }: { text: string; hit?: LibraryMatch }) {
  if (!hit) return <>{text}</>;
  const left = hit.before.replace(/^…/, "");
  const right = hit.after.replace(/…$/, "");
  const position = text.indexOf(left + hit.match + right);
  if (position === -1) return <>{text}</>;
  const start = position + left.length;
  return (
    <>
      {text.slice(0, start)}
      <mark className={styles.located} data-library-match="true" tabIndex={-1}>{hit.match}</mark>
      {text.slice(start + hit.match.length)}
    </>
  );
}
