// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { useCallback, useLayoutEffect, useRef } from "react";
import { useStore } from "../state/store";
import { lensOf, spanLens, isRepair, type Flag } from "../ai/flag";
import { useDialogFocus } from "../useDialogFocus";
import { useDismiss, useClampToViewport } from "../usePopover";
import { announce } from "../announce";
import { Icon } from "./Icon";
import { Provenance } from "./Provenance";

// Clicking an AI mark opens this instead of a pinned tooltip: the tooltip is
// pointer-events:none by design, and this needs buttons (apply fix, dismiss)
// and selectable text. Same conventions as SegmentPopover: fixed at the mark,
// sized from the sidebar text setting, outside-click / Escape to close.
export function AiMarkPopover({ pid, line, span, x, y, onClose, onCycle }: {
  pid: string; line: number; span: Flag; x: number; y: number; onClose: () => void;
  onCycle?: () => void; // M pressed inside the popover: advance to the line's next mark
}) {
  const sidebarFontSize = useStore((s) => s.ui.sidebarFontSize);
  const rejectMark = useStore((s) => s.rejectMark);
  const applyFix = useStore((s) => s.applyFix);
  const rec = useStore((s) => s.aiFlags[`${pid}:${line}`]);
  // the repair follows the reading, so the mark and the text it corrects are
  // always the same text — see applyFix
  const lang = useStore((s) => s.ui.lang);
  const ref = useRef<HTMLDivElement>(null);
  const dialogRef = useDialogFocus({ initialFocus: "container" });
  const setRef = useCallback((el: HTMLDivElement | null) => { ref.current = el; return dialogRef(el); }, [dialogRef]);

  const canFix = isRepair(span) && !!span.fix;
  const lens = lensOf(spanLens(span));

  // reset the inline anchor before the clamp measures: if this instance is ever
  // reused for a new mark, React can skip the style write when the inline value
  // is unchanged, leaving the previous clamp's manual left/top in place
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.left = Math.min(x, window.innerWidth - 300) + "px";
    el.style.top = Math.min(y, window.innerHeight - 200) + "px";
  }, [sidebarFontSize, x, y]);
  useClampToViewport(ref, [sidebarFontSize, x, y]);
  // a mousedown on any AI mark is the toggle's business, not an outside click
  useDismiss(ref, onClose, { ignore: (e) => !!(e.target as Element | null)?.closest?.("[data-ai]") });

  return (
    <div className="pop aipop" ref={setRef} role="dialog" tabIndex={-1}
      // focus lives in here while open, so the transcript's own M handler can't
      // hear the key — forward it to keep the open→cycle→cycle rhythm working
      onKeyDown={(e) => { if (e.key === "m" || e.key === "M") { e.preventDefault(); onCycle?.(); } }}
      aria-label={`${lens?.label ?? "AI observation"} on line ${line}`}
      style={{ left: Math.min(x, window.innerWidth - 300), top: Math.min(y, window.innerHeight - 200), fontSize: sidebarFontSize }}>
      <div className="row aipop-head">
        <span className="swatch" style={{ background: lens?.color ?? "#999" }} aria-hidden="true" />
        <strong>{lens?.label ?? spanLens(span)}</strong>
        <button className="btn iconclose" onClick={() => {
          rejectMark(pid, line, spanLens(span), span.quote);
          announce("Mark rejected. Ctrl+Z takes it back.");
          onClose();
        }} data-tip="Reject this mark (it won't return on a re-scan; Ctrl+Z takes it back)"
          aria-label={`Reject: “${span.quote}” on line ${line}`}><Icon name="trash" size={16} /></button>
        <button className="btn iconclose" onClick={onClose} data-tip="close" aria-label="Close"><Icon name="x" size={16} /></button>
      </div>
      <div className="aipop-quote">“{span.quote}”</div>
      <div className="aipop-reason">{span.reason}</div>
      <Provenance model={rec?.model} at={rec?.at} />
      {canFix && (
        <div className="row">
          {/* The announcement follows what actually happened: a mark whose quote
              an edit has since moved cannot be applied, and the button used to
              say "Fixed" anyway. */}
          <button className="btn primary"
            onClick={() => {
              const done = applyFix(pid, line, span.quote, span.fix!, lang);
              // the verb the button said: a substitution is written in, not fixed
              announce(done
                ? `${spanLens(span) === "transcription" ? "Fixed" : "Written in"}: “${span.quote}” is now “${span.fix}”`
                : `Could not apply: “${span.quote}” is no longer in this line`);
              onClose();
            }}>{spanLens(span) === "transcription" ? "Apply fix" : "Write in"}: “{span.fix}”</button>
        </div>
      )}
    </div>
  );
}
