// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { guessQuiet, linesOf, useStore } from "../state/store";
import { AlsoSent } from "./AiModal";
import { speakerCounts, transcriptJobs } from "../ai/run";

// Only a caller naming a transcript can preselect one.
export function useTranscriptPick(initial?: string, choose?: boolean) {
  const tabs = useStore((s) => s.tabs);
  const transcripts = useStore((s) => s.transcripts);
  const all = useMemo(() => choose
    ? [...new Set([...tabs, ...Object.keys(transcripts)])].filter((p) => transcripts[p])
    : initial ? [initial] : [], [tabs, transcripts, choose, initial]);
  const [picked, setPicked] = useState(() => new Set(initial ? [initial] : []));
  const pids = useMemo(() => all.filter((p) => picked.has(p)), [all, picked]);
  return { all, picked, setPicked, pids, pid: pids.length === 1 ? pids[0] : "" };
}

export function TranscriptList<T extends { pid: string }>({ rows, picked, setPicked, label, meta, blocked }: {
  rows: T[]; picked: Set<string>; setPicked: (next: Set<string>) => void;
  label: string; meta: (row: T) => ReactNode; blocked?: (row: T) => string | undefined;
}) {
  // A larger brief or a change of material can put a ticked row over its cap.
  useEffect(() => {
    if (!blocked) return;
    const allowed = rows.filter((row) => picked.has(row.pid) && !blocked(row)).map((row) => row.pid);
    if (allowed.length !== picked.size) setPicked(new Set(allowed));
  }, [rows, blocked, picked, setPicked]);
  return (
    <>
      <div className="ai-tlist" role="group" aria-label={label}>
        {rows.map((row) => {
          const p = row.pid;
          const reason = blocked?.(row);
          const on = picked.has(p) && !reason;
          return (
            <label key={p} className={"ai-trow" + (on ? " on" : "")}>
              <input type="checkbox" checked={on} disabled={!!reason}
                onChange={() => {
                  const next = new Set(picked);
                  on ? next.delete(p) : next.add(p);
                  setPicked(next);
                }} />
              <span className="tName">{p}</span>
              <span className="tMeta">{meta(row)}{reason && <> · {reason}</>}</span>
            </label>
          );
        })}
      </div>
      <div className="ai-rowbtns">
        <button className="btn" onClick={() => setPicked(new Set(rows.filter((r) => !blocked?.(r)).map((r) => r.pid)))}>All</button>
        <button className="btn" onClick={() => setPicked(new Set())}>None</button>
      </div>
    </>
  );
}

export const tokenLimit = (limit: number) => ({ inTok }: { inTok: number }) =>
  inTok > limit ? `over the ${limit.toLocaleString()} token limit` : undefined;

// Every request is shown whole, one at a time: under "Exactly what leaves
// your device", a sample of a single request's lines was a claim it did not keep.
export function RequestPreview<T extends { pid: string }>({ jobs, model, render, singleNote }: {
  jobs: T[]; model: string; render: (job: T) => string; singleNote?: ReactNode;
}) {
  const [index, setIndex] = useState(0);
  const count = new Set(jobs.map((j) => j.pid)).size;
  const multi = jobs.length > 1;
  const i = multi && jobs[index] ? index : 0;
  return (
    <div className="ai-payload">
      <div className="ai-payload-head">
        <span className="eyebrow">Exactly what leaves your device</span>
        <span className="ai-model">{model}</span>
      </div>
      {multi && <p className="ai-payload-more">
        {i ? `Request ${i + 1} of ${jobs.length}` : `First of ${jobs.length} requests`}
        {count > 1 && ` across ${count} transcripts`}.{" "}
        <select aria-label="Transcript and request to preview" value={i} onChange={(e) => setIndex(+e.target.value)}>
          {jobs.map((j, k) => <option key={k} value={k}>{j.pid} · request {k + 1}</option>)}
        </select>
      </p>}
      <pre className="nicescroll">{render(jobs[i])}</pre>
      <AlsoSent />
      {!multi && singleNote}
    </div>
  );
}

export function useSpeech(pids: string[]) {
  const transcripts = useStore((s) => s.transcripts);
  const lang = useStore((s) => s.ui.lang);
  const sources = useMemo(() => transcriptJobs(pids, (p) => linesOf(transcripts, lang, p)), [pids, transcripts, lang]);
  const speakers = useMemo(() => speakerCounts(sources), [sources]);
  const [roles, setRoles] = useState(new Map<string, "rewrite" | "context" | "exclude">());
  const context = useMemo(() => {
    const quiet = new Set(guessQuiet(speakers.map(([s]) => s)));
    for (const [s, role] of roles) role === "context" ? quiet.add(s) : quiet.delete(s);
    return quiet;
  }, [roles, speakers]);
  const excluded = useMemo(() => new Set([...roles].filter(([, r]) => r === "exclude").map(([s]) => s)), [roles]);
  const setRole = (s: string, role: "rewrite" | "context" | "exclude") => setRoles(new Map(roles).set(s, role));
  return { sources, speakers, context, excluded, setRole };
}

// Keep a run-only edit with its owner when switching between an override
// and the shared brief. A draft written before picking follows the default.
export function useRunBrief(pid: string, saved: Record<string, string>) {
  const hasOwn = !!pid && Object.hasOwn(saved, pid);
  const [drafts, setDrafts] = useState(new Map<string, string>());
  const owner = hasOwn ? pid : "";
  const original = saved[owner] ?? "";
  const brief = drafts.get(owner) ?? original;
  const setBrief = (text: string) => {
    const next = new Map(drafts);
    if (text === original) next.delete(owner);
    else next.set(owner, text);
    setDrafts(next);
  };
  const briefs = useMemo(() => ({ ...saved, [owner]: brief }), [saved, owner, brief]);
  const resetDraft = () => setDrafts((prev) => {
    const next = new Map(prev);
    next.delete(owner);
    return next;
  });
  return { brief, setBrief, briefs, dirty: brief !== original, hasOwn, resetDraft };
}

export function BriefNote() {
  return <p className="settings-note">This brief applies to transcripts without their own brief.
    Those marked “own brief” use their saved version. Tick one alone to edit it.</p>;
}
