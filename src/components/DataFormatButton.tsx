// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { useEffect, useState } from "react";
import { useStore } from "../state/store";
import { useDialogFocus } from "../useDialogFocus";
import { saveBlob } from "../download";
import { Icon } from "./Icon";

// The prompt a user pastes into an AI (ChatGPT / Claude) to turn any transcript
// into the CSV this app imports. Kept in sync with DATA-FORMAT.md.
const AI_PROMPT = `You are a data-formatting assistant. Convert my interview/session transcript into a CSV
for a qualitative-coding app. Write a Python 3 script (standard library only, csv module)
that reads input.txt in the same folder and writes transcript.csv with EXACTLY these
columns, in this order:

line_id,timestamp,end_timestamp,speaker,text,text_en,codes

Requirements:
- One row per digestible chunk of speech, not per whole speaker turn.
  * Always start a new row when the speaker changes.
  * If the transcript already contains timecodes INSIDE a long turn, honor them:
    each mid-turn timecode starts a new row, with that timecode as its timestamp.
    The same speaker may therefore appear on several consecutive rows.
  * If a long turn has no mid-turn timecodes, split it anyway at the finest
    time-stamped boundary the format offers (per-segment timings, cue anchors, etc.),
    once a row passes ~300 characters, preferring a break after a sentence end.
    Hard-cut at ~600 characters if no sentence end appears. Never split mid-segment
    and never invent a timestamp — every row's timestamp must come from a real
    boundary in the source.
- line_id: whole numbers, unique within the file (gaps are fine; rows are sorted by it).
- timestamp: that row's start time as H:MM:SS, or MM:SS under an hour. Drop milliseconds.
  Empty if the row has no time.
- end_timestamp: when the row's speech ENDS, same shape, only if the source carries end
  times (per-segment end timings, cue end anchors, ...). A row split from a longer
  segment takes the end of its last source segment. Never compute or guess one — leave
  the column empty when the source has no real end boundary.
- speaker: consistent label per speaker; reuse the exact same label. If the source uses
  speaker codes (S01, S2, A15, SPEAKER_01, ...), prompt me for a real name for each code,
  showing two sample lines from that speaker so I can tell them apart. Blank input keeps
  the code.
- text: spoken text, whitespace-trimmed, with any speaker-label prefix and inline
  timecode markers removed.
- text_en: leave every cell EMPTY. It is a column for an English translation of the
  text column, added later by a translator or by me — never machine-translate it
  here, and never copy the text column into it. If my transcript is already in
  English, keep the column and leave it empty rather than duplicating the text.
- codes: always empty.
- Use csv.writer so fields containing commas, quotes, or newlines are correctly quoted
  (RFC 4180). Header row first.
- Print the row count and the first 5 output rows for a sanity check.
- Leave the chunk-size thresholds as named constants at the top so I can tune them.

Adapt the parsing to my transcript format:
<<paste or attach a sample>>`;

const EXAMPLE_CSV = `line_id,timestamp,end_timestamp,speaker,text,text_en,codes
1,00:00:03,00:00:06,R,So how do you usually read a chart?,,
2,00:00:07,00:00:11,P,"I zoom in really close, then pan across to follow the line.",,
3,00:00:12,00:00:15,P,Then I lose track of where the axis labels are.,,
`;

export function DataFormatButton() {
  const open = useStore((s) => s.formatOpen);
  const setOpen = useStore((s) => s.setFormatOpen);
  const [copied, setCopied] = useState(false);
  const dialogRef = useDialogFocus();

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("keydown", onEsc, true);
    return () => document.removeEventListener("keydown", onEsc, true);
  });

  const copyPrompt = () => {
    navigator.clipboard.writeText(AI_PROMPT);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  const downloadExample = () => {
    saveBlob(new Blob([EXAMPLE_CSV], { type: "text/csv" }), "example-transcript.csv");
  };

  return (
    <>
      <button className="btn dfbtn" title="What files work, and how to convert yours" onClick={() => setOpen(true)}>
        <Icon name="file-text" size={15} /> <span className="blabel">File format</span>
      </button>
      {open && (
        <div className="about-backdrop" onMouseDown={() => setOpen(false)}>
          <div className="about" ref={dialogRef} role="dialog" aria-modal="true"
            aria-labelledby="data-format-title" onMouseDown={(e) => e.stopPropagation()}>
            <div className="about-head">
              <h2 id="data-format-title">File format</h2>
              <button className="btn iconbtn" onClick={() => setOpen(false)} title="Close (Esc)"><Icon name="x" size={16} /></button>
            </div>
            <p className="about-lede">
              QuAlly reads transcripts as CSV, one row per line. No CSV? Use the prompt below to convert what you have.
            </p>

            <div className="about-body nicescroll">
              <section>
                <h3>Convert a transcript with AI</h3>
                <p>Paste this into ChatGPT or Claude and add a sample of your transcript. Run the script it gives you, then import the CSV.</p>
                <div className="aiprompt-wrap">
                  <button className="btn copyprompt" onClick={copyPrompt}>
                    <Icon name="copy" size={14} /> {copied ? "Copied!" : "Copy prompt"}
                  </button>
                  <pre className="aiprompt nicescroll">{AI_PROMPT}</pre>
                </div>
              </section>

              <section>
                <h3>Columns</h3>
                <p>The first row holds the column names.</p>
                <table className="fmt-table">
                  <tbody>
                    <tr><td><code>line_id</code></td><td><b>Required.</b> A whole number, different on every row. Gaps are fine. Lines are sorted by it.</td></tr>
                    <tr><td><code>text</code></td><td><b>Required.</b> What was said.</td></tr>
                    <tr><td><code>speaker</code></td><td>A name or label, the same each time.</td></tr>
                    <tr><td><code>timestamp</code></td><td>Start time, <code>H:MM:SS</code> or <code>MM:SS</code>. Lets you play from a line.</td></tr>
                    <tr><td><code>end_timestamp</code></td><td>End time. Makes merging by pause exact.</td></tr>
                    <tr><td><code>text_en</code></td><td>An English translation. You can then switch languages.</td></tr>
                    <tr><td><code>codes</code></td><td>Codes you already have, separated by <code>;</code>.</td></tr>
                  </tbody>
                </table>
                <p className="fmt-note">Put quotes around any text that has a comma, quote or line break.</p>
                <p className="fmt-note">Speakers named <code>R</code>, <code>I</code>, <code>Int</code>, <code>Interviewer</code>, <code>Researcher</code>, <code>Moderator</code> or <code>Facilitator</code> (or <code>R1</code>, <code>R2</code>…) are dimmed. Change this in <b>Settings → Speakers</b>.</p>
                <button className="btn" onClick={downloadExample}>Download example-transcript.csv</button>
              </section>

              <section>
                <h3>Events (optional)</h3>
                <p>Notes and markers recorded during the session, in their own CSV. Right-click the
                  transcript's tab and choose <b>Import events…</b></p>
                <p className="fmt-note">It needs an <code>event</code> column and a time on the video
                  clock: <code>video_time_s</code>, <code>rec_offset_s</code> or <code>video_time_hms</code>.
                  Put the note in <code>label</code>. <code>code</code> groups and colours events. Other
                  columns are kept and exported again.</p>
              </section>

              <section>
                <h3>Keeping your work safe</h3>
                <ul>
                  <li>Everything is saved in this browser. Clearing its data deletes it.</li>
                  <li><b>Export → Project</b> is your backup. It holds everything except video and audio.</li>
                  <li><code>coded-segments.csv</code> holds only the coding. You can import it again if the same transcripts are loaded.</li>
                </ul>
              </section>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
