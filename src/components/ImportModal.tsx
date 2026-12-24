// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { useEffect, useState } from "react";
import { uniquePid, useStore, type SegUpdate } from "../state/store";
import { useDialogFocus } from "../useDialogFocus";
import { Icon } from "./Icon";

// Shown when a re-imported CSV would land on a transcript that already has coding.
// The preview is the safety net: the counts are shown before anything is applied.
export function ImportModal() {
  const pending = useStore((s) => s.pendingImports[0]);
  const resolve = useStore((s) => s.resolveImport);
  const newName = useStore((s) => (s.pendingImports[0] ? uniquePid(s, s.pendingImports[0].pid) : ""));
  const dialogRef = useDialogFocus();
  if (!pending) return null;

  const { pid, preview: p } = pending;
  const pct = Math.round(p.overlap * 100);
  // no line is the same, yet the lines pair off one by one (as many, by the same
  // speakers): Update keeps the coding, on whatever is said at each place now
  const byPlace = p.overlap === 0 && p.remapped + p.sections - p.sectionsDropped > 0;
  // "3 segments" / "3 segments and 2 sections" — the buttons promise what they act on,
  // and sections are discarded by Replace exactly as segments are
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
  const both = (segs: number, sections: number) =>
    sections ? `${n(segs, "segment")} and ${n(sections, "section")}` : n(segs, "segment");

  return (
    <div className="about-backdrop" onMouseDown={() => resolve("cancel")}>
      <div className="about imp" ref={dialogRef} role="dialog" aria-modal="true"
        aria-labelledby="import-title" onMouseDown={(e) => e.stopPropagation()}>
        <div className="about-head">
          <h2 id="import-title">“{pid}” is already imported</h2>
          <button className="btn iconbtn" onClick={() => resolve("cancel")} title="Cancel (Esc)">
            <Icon name="x" size={16} />
          </button>
        </div>

        {p.different ? (
          <>
            <div className="imp-warn">
              <b>This looks like a different transcript.</b> Only {pct}% of its lines match
              the new file. {byPlace
                ? <>Updating would put your coding on whatever is now said at the same places. That is
                  right only if this is the same interview with every line edited. Otherwise import
                  it as new.</>
                : p.total + p.sections > 0
                ? <>Updating would lose most of your coding. Import it as new
                  instead.</>
                : <>Updating would replace its text. Import it as new to keep both.</>}
            </div>
            <p className="about-lede">
              <b>{p.remapped}</b> of <b>{n(p.total, "coded segment")}</b> would be kept{byPlace ? ", by position alone" : ""}.
            </p>
          </>
        ) : (
          <>
            <p className="about-lede">
              {pct}% of its lines match the new file. If you update:
            </p>
            <div className="imp-stats">
              <div><b>{p.remapped}</b> coded segment{p.remapped === 1 ? "" : "s"} kept</div>
              {p.dropped > 0 && (
                <div className="imp-drop">
                  <b>{p.dropped}</b> coded segment{p.dropped === 1 ? "" : "s"} lost (no matching lines)
                </div>
              )}
              {p.sections > 0 && (
                <div className={p.sectionsDropped > 0 ? "imp-drop" : undefined}>
                  <b>{p.sections - p.sectionsDropped}</b> section{p.sections - p.sectionsDropped === 1 ? "" : "s"} kept
                  {p.sectionsDropped > 0 && <>, <b>{p.sectionsDropped}</b> lost</>}
                </div>
              )}
            </div>
          </>
        )}

        {p.corrections > 0 && (
          <div className="ai-warn">
            <b>{p.corrections} line {p.corrections === 1 ? "correction or translation" : "corrections or translations"}</b>{" "}
            here {p.corrections === 1 ? "is" : "are"} not in the new file. Update and Replace both
            lose {p.corrections === 1 ? "it" : "them"}.
          </div>
        )}

        <div className="imp-actions">
          <button className={"btn" + (p.different ? "" : " primary")} onClick={() => resolve("update")}>
            Update and keep {both(p.remapped, p.sections - p.sectionsDropped)}{byPlace ? " by position" : ""}
          </button>
          <button className={"btn" + (p.different ? " primary" : "")} onClick={() => resolve("new")}>
            Import as new “{newName}” and keep both
          </button>
          <button className="btn danger" onClick={() => resolve("replace")}>
            Replace and lose {both(p.total, p.sections)}
          </button>
          <button className="btn" onClick={() => resolve("cancel")}>Cancel</button>
        </div>
        <div className="imp-note">You can't undo this.</div>
      </div>
    </div>
  );
}

// Shown when an imported coded-segments.csv carries different status/notes for
// segments that already exist here — e.g. re-importing an old export after
// reviewing in the app. Applying silently would erase that review work.
const clip = (s: string) => (s.length > 60 ? s.slice(0, 60) + "…" : s);
// both versions, same shape, so the eye can compare line against line
const sideOf = (v: SegUpdate["from"], withNotes: boolean) =>
  v.status + (withNotes ? (v.notes ? ` · “${clip(v.notes)}”` : " · no note") : "");

// Shown when an import brings in coded segments that carry no coder — signed
// "(default)" in the file, or blank. Offers to attribute them to a name you supply
// (you may know whose file this is), touching ONLY the rows that just arrived.
export function ImportSignModal() {
  const pending = useStore((s) => s.pendingImportSign);
  const resolve = useStore((s) => s.resolveImportSign);
  const [name, setName] = useState("");
  const dialogRef = useDialogFocus();
  const done = (nm: string | null) => { resolve(nm); setName(""); };

  useEffect(() => {
    if (!pending) return;
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); done(null); } };
    document.addEventListener("keydown", onEsc, true);
    return () => document.removeEventListener("keydown", onEsc, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending]);
  if (!pending) return null;

  const n = pending.sids.length;
  const it = n === 1 ? "it" : "them";
  return (
    <div className="about-backdrop" onMouseDown={() => done(null)}>
      <div className="about imp" ref={dialogRef} role="dialog" aria-modal="true"
        aria-labelledby="import-sign-title" onMouseDown={(e) => e.stopPropagation()}>
        <div className="about-head">
          <h2 id="import-sign-title">{n} imported segment{n === 1 ? "" : "s"} {n === 1 ? "has" : "have"} no coder name</h2>
          <button className="btn iconbtn" onClick={() => done(null)} title="Leave without a name (Esc)">
            <Icon name="x" size={16} />
          </button>
        </div>
        <p className="about-lede">
          If you know who coded {it}, add their name now.
        </p>
        <label className="signfield"><span>Their name</span>
          <input className="signinput" autoFocus value={name} placeholder="Their name"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) done(name); }} />
        </label>
        <div className="imp-actions">
          <button className="btn primary" disabled={!name.trim() || name.trim() === "(default)"}
            onClick={() => done(name)}>Add “{name.trim() || "…"}”</button>
          <button className="btn" onClick={() => done(null)}>Leave without a name</button>
        </div>
        <div className="imp-note">This changes only the imported segment{n === 1 ? "" : "s"}. You can undo it.</div>
      </div>
    </div>
  );
}

export function SegUpdateModal() {
  const updates = useStore((s) => s.pendingSegUpdates);
  const resolve = useStore((s) => s.resolveSegUpdates);
  const dialogRef = useDialogFocus();
  if (!updates.length) return null;
  const n = updates.length;

  return (
    <div className="about-backdrop" onMouseDown={() => resolve(false)}>
      <div className="about imp" ref={dialogRef} role="dialog" aria-modal="true"
        aria-labelledby="seg-update-title" onMouseDown={(e) => e.stopPropagation()}>
        <div className="about-head">
          <h2 id="seg-update-title">{n} segment{n === 1 ? " differs" : "s differ"} from yours</h2>
          <button className="btn iconbtn" onClick={() => resolve(false)} title="Keep mine (Esc)">
            <Icon name="x" size={16} />
          </button>
        </div>
        <p className="about-lede">
          New segments are in. {n === 1 ? "This one has" : `These ${n} have`} a different status or note in the file:
        </p>
        <div className="imp-stats">
          {updates.slice(0, 5).map((u) => {
            const withNotes = !!(u.from.notes || u.to.notes);
            return (
              <div key={u.sid} className="segdiff">
                <div><b>{u.ref}</b> {u.code}</div>
                <div className="segdiff-side segdiff-yours"><span className="segdiff-k">yours</span>{sideOf(u.from, withNotes)}</div>
                <div className="segdiff-side segdiff-file"><span className="segdiff-k">file</span>{sideOf(u.to, withNotes)}</div>
              </div>
            );
          })}
          {n > 5 && <div>…and {n - 5} more</div>}
        </div>
        <div className="imp-actions">
          <button className="btn" onClick={() => resolve(true)}>
            Use the file's version
          </button>
          <button className="btn primary" onClick={() => resolve(false)}>
            Keep mine
          </button>
        </div>
        <div className="imp-note">You can undo this.</div>
      </div>
    </div>
  );
}
