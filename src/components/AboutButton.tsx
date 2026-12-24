// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { useEffect, useState } from "react";
import { useStore } from "../state/store";
import { useDialogFocus } from "../useDialogFocus";
import { Icon } from "./Icon";
import { AUTHOR_AVATAR } from "../assets/avatar";

const KEYS: [string, [string, string][]][] = [
  ["Move and select", [
    ["Tab, then ↓", "Go to the transcript and select a line"],
    ["↑ ↓", "Previous or next line"],
    ["Shift + ↑ ↓, Shift + click", "Extend the selection"],
    ["Ctrl + click", "Add or remove one line"],
    ["Home, End", "First or last line"],
    ["Esc", "Close, or clear the selection"],
  ]],
  ["Code", [
    ["1 to 9", "Apply a hotbar code"],
    ["0", "Find or create a code"],
    ["E", "Add an event"],
    ["M", "Open the line's AI observations"],
    ["Ctrl + Z, Ctrl + Shift + Z", "Undo, redo"],
  ]],
  ["Video and audio", [
    ["Enter", "Play from the selected line"],
    ["Space", "Play or pause"],
    ["[ and ]", "Slower, faster"],
  ]],
  ["Find and write", [
    ["Ctrl + F", "Search"],
    ["Ctrl + C", "Copy the selected lines"],
    ["N", "Open Notes, Esc to return"],
    ["Ctrl + M", "In Notes, add a stamp"],
  ]],
];

export function AboutButton() {
  const helpSeen = useStore((s) => s.ui.helpSeen);
  const setUi = useStore((s) => s.setUi);
  const [open, setOpen] = useState(false);
  const dialogRef = useDialogFocus();

  // auto-open once, on the first ever launch (the name ask is a separate prompt — see
  // CoderPrompt in Toolbar — that surfaces after this closes)
  useEffect(() => { if (!helpSeen) setOpen(true); }, [helpSeen]);
  // the toolbar's More menu opens it once the row has no room for this button
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener("qually:help", onOpen);
    return () => window.removeEventListener("qually:help", onOpen);
  }, []);

  const close = () => { setOpen(false); if (!helpSeen) setUi({ helpSeen: true }); };

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    document.addEventListener("keydown", onEsc, true);
    return () => document.removeEventListener("keydown", onEsc, true);
  });

  return (
    <>
      <button className="btn iconlabel helpbtn" title="Help & shortcuts" onClick={() => setOpen(true)}>
        <Icon name="help" size={16} /> <span className="blabel">Help</span>
      </button>
      {open && (
        <div className="about-backdrop" onMouseDown={close}>
          <div className="about" ref={dialogRef} role="dialog" aria-modal="true"
            aria-labelledby="about-title" onMouseDown={(e) => e.stopPropagation()}>
            <div className="about-head">
              <h2 id="about-title">QuAlly help</h2>
              <button className="btn iconbtn" onClick={close} title="Close (Esc)"><Icon name="x" size={16} /></button>
            </div>
            <p className="about-lede">
              Code interview transcripts in your browser. Your work stays on this computer. Nothing is sent
              anywhere unless you add your own OpenAI key and approve a run.
            </p>

            <div className="about-body nicescroll">
              <section>
                <h3>Get started</h3>
                <ol>
                  <li><b>Import</b> a transcript (CSV). No CSV? <b>File format</b> has a prompt that converts what you have.</li>
                  <li><b>Select lines</b> and press <b>1</b> to <b>9</b>, or click a code. Press <b>0</b> to find or create one.</li>
                  <li><b>Export → Project</b> to back up. Clearing this browser's data deletes your work, so do this often. The CSVs are for sharing.</li>
                </ol>
              </section>

              <section>
                <h3>Coding</h3>
                <ul>
                  <li><b>Change a segment:</b> click its bar to add a note, reject, copy or delete it. Drag either end to resize.</li>
                  <li><b>Change a code:</b> right-click it to rename, define, recolour, merge, pin, set aside or delete.</li>
                  <li><b>Fix a line:</b> double-click it. With video or audio loaded, the line repeats while you type. ✱ marks a corrected line. Hover over it to see the original.</li>
                  <li><b>Read a code:</b> open the Codebook. An excerpt keeps the words of whoever spoke most. Click “lines hidden” to see everyone.</li>
                  <li><b>The ! badge:</b> two speakers share the segment almost evenly. Check the excerpt.</li>
                  <li><b>Import a corrected transcript:</b> QuAlly keeps the coding that still matches and shows you what would be lost first.</li>
                </ul>
              </section>

              <section>
                <h3>Two languages</h3>
                <p>If your CSV has a <code>text_en</code> column, pick the language with ⚙ at the bottom right
                  of the transcript. Excerpts, exports and AI runs use the language you pick. Lines without a
                  translation stay as spoken.</p>
              </section>

              <section>
                <h3>Reading comfortably</h3>
                <ul>
                  <li><b>Size:</b> Settings → Appearance. The transcript goes up to 48px and the panels up to 36px.</li>
                  <li><b>Colour:</b> codes are told apart by colour. To add patterns, turn on Settings → Coding → <i>Code patterns</i>. Other cues also use shape or line style.</li>
                  <li><b>Contrast and motion:</b> QuAlly follows your system settings. Text meets WCAG AA in both themes.</li>
                  <li><b>Focus:</b> zen mode (in Settings) hides the toolbar, tabs, sidebar and hotbar. The eye button hides AI observations.</li>
                </ul>
              </section>

              <section>
                <h3>AI (optional)</h3>
                <ul>
                  <li>Off until you add your OpenAI key in <b>Settings → AI</b>.</li>
                  <li>Before each run you see what will be sent and the estimated cost. Nothing goes until you approve.</li>
                  <li>Names you list in Settings are replaced first. Code names, section labels and [terms] are sent as written.</li>
                  <li>Most results are suggestions, and nothing counts until you accept them. Evidence quotes, themes and areas are added at once, and you can undo them.</li>
                  <li>Every request is logged, even one you stop. Export the AI log for your methods section.</li>
                </ul>
              </section>

              <section>
                <h3>Keyboard</h3>
                <table className="about-keys">
                  {KEYS.map(([group, rows]) => (
                    <tbody key={group}>
                      <tr><th colSpan={2} scope="rowgroup">{group}</th></tr>
                      {rows.map(([k, v]) => (
                        <tr key={k}><td><kbd>{k}</kbd></td><td>{v}</td></tr>
                      ))}
                    </tbody>
                  ))}
                </table>
              </section>
              {/* the credit that used to be the app-wide footer strip */}
            </div>

            <section className="about-credit">
              <span>Made with love and care by</span>
              <a className="foot-author" href="https://tomfluff.github.io/" target="_blank" rel="noreferrer">
                <img className="foot-avatar" src={AUTHOR_AVATAR} alt="Yotam Sechayk" width={20} height={20} />
                <span>Yotam Sechayk</span>
              </a>
              <span>Questions? Get in touch.</span>
            </section>
          </div>
        </div>
      )}
    </>
  );
}
