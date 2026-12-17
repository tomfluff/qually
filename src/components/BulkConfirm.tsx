import { useEffect, type ReactNode } from "react";
import { useDialogFocus } from "../useDialogFocus";
import { Icon } from "./Icon";

/** One flagged item, spelled out in words: where, what would change, and why
    it was flagged. Never only a strikethrough or an arrow (D8). */
export interface BulkFlag { key: string; where: string; change: ReactNode; why: string }

/** The one confirm every AI bulk action goes through (D8): it keeps the
    feature's verb ("Write in all 3 in P01?"), names each flagged item in
    words, and puts the safer choice first: all except these, then all, then
    Cancel. The caller reads `flags` and `total` live, so what the dialog lists
    is what its buttons apply; when nothing is left flagged it closes itself
    (the caller stops rendering it). Bulk actions warn, they don't block. */
export function BulkConfirm({ verb, where, total, flags, lede, onAll, onExcept, onCancel }: {
  /** the feature's own verb: "Write in", "Accept" */
  verb: string;
  /** the transcript or list it applies to, as the title names it */
  where: string;
  total: number;
  flags: BulkFlag[];
  /** why these are flagged, in one sentence */
  lede: ReactNode;
  onAll: () => void; onExcept: () => void; onCancel: () => void;
}) {
  // the heading, read first, says what is asked; no button is one stray Enter away
  const dialogRef = useDialogFocus({ initialFocus: "heading" });
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } };
    document.addEventListener("keydown", onEsc, true);
    return () => document.removeEventListener("keydown", onEsc, true);
  }, [onCancel]);
  const k = flags.length, rest = total - k;
  return (
    <div className="about-backdrop" onMouseDown={onCancel}>
      <div className="about imp bulk" ref={dialogRef} role="dialog" aria-modal="true"
        aria-labelledby="bulk-title" aria-describedby="bulk-lede" onMouseDown={(e) => e.stopPropagation()}>
        <div className="about-head">
          <h2 id="bulk-title" tabIndex={-1}>{verb} all {total} in {where}?</h2>
          <button className="btn iconbtn" onClick={onCancel} title="Close: nothing is applied (Esc)" aria-label="Close">
            <Icon name="x" size={16} />
          </button>
        </div>
        <p className="about-lede" id="bulk-lede">{lede}</p>
        <ul className="writeinList">
          {flags.map((f) => (
            <li key={f.key}><span className="nRef">{f.where}:</span> {f.change}. <i>Flagged: {f.why}</i></li>
          ))}
        </ul>
        <div className="imp-actions">
          {/* the safer choice first; when every item is flagged, "the other 0"
              would apply nothing — that is Cancel, so it is not offered twice */}
          {rest > 0 && (
            <button className="btn primary" onClick={onExcept}>{verb} the other {rest}</button>
          )}
          <button className={"btn" + (rest > 0 ? "" : " primary")} onClick={onAll}>{verb} all {total}</button>
          <button className="btn" onClick={onCancel}>Cancel</button>
        </div>
        <div className="imp-note">
          {rest > 0 && <>“{verb} the other {rest}” leaves {k === 1 ? "the flagged one" : `the ${k} flagged`} in
            the list to decide one by one. </>}One Ctrl+Z takes back whatever is applied.
        </div>
      </div>
    </div>
  );
}
