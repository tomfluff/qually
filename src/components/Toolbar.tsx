// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "../state/store";
import { useDialogFocus } from "../useDialogFocus";
import { SettingsButton } from "./SettingsButton";
import { AboutButton } from "./AboutButton";
import { DataFormatButton } from "./DataFormatButton";
import { ExportMenu } from "./ExportMenu";
import { ProjectMenu } from "./ProjectMenu";
import { announce } from "../announce";
import { onProjectSwap } from "../sessionReset";
import { Icon } from "./Icon";
import { Logo } from "./Logo";
import { OVERLAY_SELECTOR, useToggleMenu } from "../usePopover";
import { fitLevels } from "../fitLevels";

const GITHUB = "https://github.com/tomfluff/qually";
// The collapse steps, in order (toolbar.css has one [data-fit~=N] rule per step):
// 1 tagline, 2 button labels, 3 a shorter project name, 4 the Import and Export
// labels, 5 GitHub, File format and Help into More, 6 the wordmark, 7 the
// project name (icon only) and tighter gaps, 8 the row scrolls — the last
// resort, below about 480px, still never a wrap.
const TOOLBAR_LEVELS = 8;

const countPending = (s: { pendingImports: unknown[]; pendingProject: unknown }) =>
  s.pendingImports.length + (s.pendingProject ? 1 : 0);

// "Who's coding?" — raised when a transcript loads (or is already loaded at startup) and
// the coder is still (default). Fires per transcript-load, not once ever, so it keeps
// reminding until you name yourself. Deferred while an import "whose are these?" dialog is
// up, so you attribute the imported rows before signing your own work.
function CoderPrompt() {
  const pending = useStore((s) => s.pendingCoderAsk);
  const signPending = useStore((s) => !!s.pendingImportSign);
  const resolve = useStore((s) => s.resolveCoderAsk);
  const [name, setName] = useState("");
  const dialogRef = useDialogFocus();
  const show = pending && !signPending;
  const done = (nm: string | null) => { resolve(nm); setName(""); };

  useEffect(() => {
    if (!show) return;
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); done(null); } };
    document.addEventListener("keydown", onEsc, true);
    return () => document.removeEventListener("keydown", onEsc, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show]);
  if (!show) return null;

  return (
    <div className="about-backdrop" onMouseDown={() => done(null)}>
      <div className="about imp" ref={dialogRef} role="dialog" aria-modal="true"
        aria-labelledby="coder-prompt-title" onMouseDown={(e) => e.stopPropagation()}>
        <div className="about-head">
          <h2 id="coder-prompt-title">Who's coding?</h2>
          <button className="btn iconbtn" onClick={() => done(null)} title="Not now (Esc)"><Icon name="x" size={16} /></button>
        </div>
        <p className="about-lede">
          Your name is written as <code>proposed_by</code> on every segment you code — it's how your
          coding is told apart from a second coder's in the export. Set it now, or code as{" "}
          <code>(default)</code> and decide later (the chip and export will remind you).
        </p>
        <label className="signfield"><span>Your name</span>
          <input className="signinput" autoFocus value={name} placeholder="Your name"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) done(name); }} />
        </label>
        <div className="imp-actions">
          <button className="btn primary" disabled={!name.trim()} onClick={() => done(name)}>Save</button>
          <button className="btn" onClick={() => done(null)}>Not now — code as (default)</button>
        </div>
      </div>
    </div>
  );
}

// Who your codes are signed as. It lived in Settings, which meant a second coder could
// code a whole session and only meet the field after exporting — by which point the
// proposed_by column, the one thing that tells two coders apart, was already wrong.
// It sits in the toolbar for the same reason an account chip does: it answers "who am I".
function CoderChip() {
  const coderName = useStore((s) => s.ui.coderName);
  const setUi = useStore((s) => s.setUi);
  const claimUnattributed = useStore((s) => s.claimUnattributed);
  const [editing, setEditing] = useState(false);
  const name = coderName.trim();
  if (editing) {
    return (
      <input className="coderchip-edit" autoFocus value={coderName} placeholder="Your name"
        aria-label="Your name — stamped on every segment you code"
        onChange={(e) => setUi({ coderName: e.target.value })}
        onBlur={() => { setEditing(false); claimUnattributed(); }}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur(); }} />
    );
  }
  return (
    <button className={"btn iconlabel coderchip" + (name ? "" : " unset")} onClick={() => setEditing(true)}
      title={name
        ? `Coding as "${name}" — the name written as proposed_by on every segment you code. Click to change.`
        : "No name set — your segments are signed (default). Click to sign them as you."}>
      <Icon name="pencil" size={14} /> <span className="blabel">{name || "(default)"}</span>
    </button>
  );
}

// GitHub, File format and Help, once the row has no room for them (level 5).
// They stay mounted in the row, hidden, because File format and Help own their
// dialogs; an item here opens the same dialog, and it closes back to More.
function MoreMenu() {
  const { open, setOpen, btnRef, menuRef, arrows } = useToggleMenu();
  const fs = useStore((s) => s.ui.sidebarFontSize);
  const pick = (run: () => void) => { setOpen(false); run(); };
  // the row can widen past level 5 with the menu up (Ctrl+-, a wider window):
  // its trigger is gone then, and the menu would hang off nothing
  useEffect(() => {
    const btn = btnRef.current;
    if (!open || !btn) return;
    const ro = new ResizeObserver(() => {
      if (btn.getClientRects().length) return;
      const inMenu = !!menuRef.current?.contains(document.activeElement);
      setOpen(false);
      // focus can't go back to a hidden trigger: Help, back in the row, takes it
      if (inMenu) document.querySelector<HTMLElement>("#toolbar .helpbtn")?.focus();
    });
    ro.observe(btn);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return (
    <>
      <button ref={btnRef} className="btn iconbtn tbmore" aria-haspopup="menu" aria-expanded={open}
        aria-label="More" title="More: GitHub, file format, help" onClick={() => setOpen((o) => !o)}>
        <Icon name="dots" size={16} />
      </button>
      {open && (
        <div className="ctxmenu" ref={menuRef} role="menu" aria-label="More" onKeyDown={arrows}
          style={{ fontSize: fs }}>
          <button role="menuitem" onClick={() => pick(() => window.open(GITHUB, "_blank", "noreferrer"))}>
            <Icon name="github" size={fs + 2} /> QuAlly on GitHub
          </button>
          <button role="menuitem" onClick={() => pick(() => useStore.getState().setFormatOpen(true))}>
            <Icon name="file-text" size={fs + 2} /> File format
          </button>
          <button role="menuitem" onClick={() => pick(() => window.dispatchEvent(new Event("qually:help")))}>
            <Icon name="help" size={fs + 2} /> Help &amp; shortcuts
          </button>
        </div>
      )}
    </>
  );
}

// lead: a control App owns but the toolbar shows first — the narrow-screen
// Codes button, whose drawer lives in App's layout, not here
export function Toolbar({ lead }: { lead?: ReactNode }) {
  const importFiles = useStore((s) => s.importFiles);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  const canUndo = useStore((s) => s.undoStack.length > 0);
  const canRedo = useStore((s) => s.redoStack.length > 0);
  const fileRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState("");
  // what an import refused, or has to say about a file: a paragraph, and the
  // status line has a few letters' room ("0…" at 1333px)
  const [problem, setProblem] = useState("");

  // One row, always (see fitLevels). Re-measured when the window resizes and
  // when anything in the row changes size: the status line, the coder's or the
  // project's name, the drawer's Codes button. Mutations inside a dialog or
  // menu opened from here are not the row's, so they don't trigger a measure.
  const barRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const fit = () => fitLevels(el, TOOLBAR_LEVELS);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    const mo = new MutationObserver((recs) => {
      if (recs.some((r) => !(r.target instanceof Element ? r.target : r.target.parentElement)
        ?.closest(OVERLAY_SELECTOR))) fit();
    });
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, []);

  // files parked behind a confirmation modal (project open, coded re-import)
  const pendingCount = useStore(countPending);
  // once every modal is resolved the "awaiting" status is stale either way
  // (cancelled: nothing happened; confirmed: the workspace itself shows it)
  useEffect(() => {
    if (!pendingCount) setStatus((cur) => (cur.endsWith("awaiting your decision") ? "" : cur));
  }, [pendingCount]);
  // "imported 3 file(s)" is about the project it happened in; the toolbar
  // outlives a project switch, so the line must not
  useEffect(() => onProjectSwap(() => { setStatus(""); setProblem(""); }), []);

  const doImport = async (files: FileList | null) => {
    if (!files?.length) return;
    const n = files.length; // capture before await; the caller clears the live FileList (value="")
    const before = countPending(useStore.getState());
    setProblem("");
    try {
      await importFiles(files);
      // a project file or a coded re-import is only STAGED by importFiles — a modal
      // confirms (or cancels) it later, so don't claim those were imported
      const staged = countPending(useStore.getState()) - before;
      const msg = staged
        ? n > staged
          ? `imported ${n - staged} file(s); ${staged} awaiting your decision`
          : `${staged} file(s) awaiting your decision`
        : `imported ${n} file(s)`;
      setStatus(msg); announce(msg);
    } catch (e) {
      // a bad/newer project file must say so, not fail silently — and an error is the
      // one thing that should interrupt the reader, not queue behind it.
      // Shown as written, no "import:" in front: the batch's list also carries notes
      // about files that DID land (renamed, or sent to another door)
      const msg = (e as Error).message;
      setStatus(""); setProblem(msg); announce(msg, { assertive: true });
    }
  };

  return (
    // data-focus-owner: a dialog opened from Help, File format or More can
    // outlive its opener's visibility (zooming moves the row across level 5);
    // closing it then lands on whichever of them is showing
    <div id="toolbar" ref={barRef} data-focus-owner=".tbmore, .helpbtn, .dfbtn">
      {lead}
      <span className="brand">
        <Logo size={22} />
        <span className="brandname">Qu<span className="brand-ally">Ally</span></span>
        <span className="brandtag">Thematic analysis, made accessible</span>
      </span>
      <span className="tbdiv" />
      <ProjectMenu />
      <button className="btn primary iconlabel" onClick={() => fileRef.current?.click()}
        title="Import transcript/codebook/segment CSVs, or open a .qually.json project">
        <Icon name="upload" size={16} /> <span className="xlabel">Import</span>
      </button>
      <ExportMenu />
      <span className="tbdiv" />
      <button className="btn iconbtn" onClick={undo} disabled={!canUndo} title="Undo (Ctrl+Z)">
        <Icon name="undo" size={16} />
      </button>
      <button className="btn iconbtn" onClick={redo} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)">
        <Icon name="redo" size={16} />
      </button>
      {/* visual only — the SR announcement is fired imperatively in doImport (polite for
          results, assertive for failures) so it isn't also spoken by a live region here */}
      <span className="status" title={status || undefined}>{status}</span>
      <CoderChip />
      {/* right-edge cluster, left→right: GitHub · File format · Help · (More) · Settings */}
      <a className="btn iconlabel ghlink" href={GITHUB} target="_blank"
        rel="noreferrer" title="Code on GitHub" aria-label="View QuAlly on GitHub">
        <Icon name="github" size={16} /> <span className="blabel">GitHub</span>
      </a>
      <DataFormatButton />
      <AboutButton />
      <MoreMenu />
      <SettingsButton />
      <input ref={fileRef} type="file" multiple accept=".csv,.json" style={{ display: "none" }}
        onChange={(e) => { doImport(e.target.files); e.target.value = ""; }} />
      <CoderPrompt />
      {/* visual only, as the status line is: announced in doImport */}
      {problem && (
        <div className="savewarn importwarn">
          <Icon name="alert-triangle" size={16} />
          <span>{problem}</span>
          <button className="btn iconbtn" onClick={() => setProblem("")} title="Dismiss"
            aria-label="Dismiss import message"><Icon name="x" size={14} /></button>
        </div>
      )}
    </div>
  );
}
