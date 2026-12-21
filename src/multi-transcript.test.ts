// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useStore } from "./state/store";
import { RequestPreview } from "./components/TranscriptList";
import { AiCheckModal } from "./components/AiCheckModal";
import { SuggestModal } from "./components/SuggestModal";
import { SectionsModal } from "./components/SectionsModal";
import { ContextualizeModal } from "./components/ContextualizeModal";
import { SummarizeModal } from "./components/SummarizeModal";
import { expect, it, vi } from "vitest";
import { jobFingerprint, lineInputs, progressLine, requestStory, scanFingerprint,
  speakerCounts, transcriptJobs, windowJobs } from "./ai/run";
import { renderContext } from "./ai/contextualize";
import { redactor } from "./ai/redact";
import { parseBrief } from "./sections";

const pids = ["P01", "参加者２"];
const line = (id: number, speaker: string, text: string) => ({ id, speaker, text, ts: "" });
const read = (pid: string) => [line(1, " 司会 ", "どちら？"), line(2, "P", pid)];
const briefs = { "": "- phase: warm-up", "参加者２": "- phase: task" };

it("labels each session and parses its own brief or the study default", () => {
  const jobs = transcriptJobs(pids, read, briefs);
  expect(jobs.map((j) => [j.pid, j.lines[1].text, parseBrief(j.brief).axes[0].values])).toEqual([
    ["P01", "P01", ["warm-up"]], ["参加者２", "参加者２", ["task"]],
  ]);
});

it("checks the second transcript's text and brief but ignores unticked edits", () => {
  const fp = (edit: string, saved: Record<string, string> = briefs) => jobFingerprint(
    transcriptJobs(pids, (p) => read(p === edit ? "edited" : p), saved), [], lineInputs);
  expect(fp("参加者２")).not.toBe(fp(""));
  expect(fp("", { ...briefs, "参加者２": "new" })).not.toBe(fp(""));
  expect(fp("P03", { ...briefs, P03: "new" })).toBe(fp(""));
});

it("detects saved brief changes beneath a run-only draft", () => {
  for (const owner of ["", "参加者２"]) {
    const jobs = transcriptJobs(pids, read, { ...briefs, [owner]: "draft" });
    const fp = (saved: Record<string, string>) => jobFingerprint(jobs, [], (j) => lineInputs(j, saved));
    expect(fp({ ...briefs, [owner]: "changed" })).not.toBe(fp(briefs));
    expect(fp({ ...briefs, P03: "changed" })).toBe(fp(briefs));
  }
});

it("ignores inherited brief overrides but honors explicit empty ones", () => {
  const jobs = transcriptJobs(["constructor", "toString"], read, { "": "default", toString: "" });
  expect(jobs.map((j) => j.brief)).toEqual(["default", ""]);
});

it("skips context-only Suggest transcripts and windows but keeps mixed windows", () => {
  const sources = transcriptJobs(pids, (p) => p === "P01" ? read(p).slice(0, 1) : read(p));
  const jobs = windowJobs(sources, (lines) => [lines.slice(0, 1), lines], undefined, new Set(["司会"]));
  expect(jobs.map((j) => [j.pid, j.lines])).toEqual([["参加者２", read("参加者２")]]);
});

it("shares context and exclusion by speaker name across sessions", () => {
  const jobs = transcriptJobs(pids, read);
  expect(speakerCounts(jobs)).toEqual([["司会", 2], ["P", 2]]);
  for (const j of jobs) {
    expect(renderContext(j.lines, "[A]", redactor([]), new Set(["司会"]))).toContain("[context]  司会 \tどちら？");
  }
  expect(transcriptJobs(pids, read, {}, new Set(["司会"])).map((j) => j.lines.map((l) => l.id))).toEqual([[2], [2]]);
});

it("packs windows separately and scopes a selection only to its owner", () => {
  const jobs = windowJobs(transcriptJobs(pids, read), (lines) => lines.map((l) => [l]),
    { pid: "P01", lines: new Set([2]) });
  expect(jobs.map((j) => [j.pid, j.lines[0].id, [...(j.omitted ?? [])]])).toEqual([
    ["P01", 2, [1]], ["参加者２", 1, []], ["参加者２", 2, []],
  ]);
});

it("rechecks duplicate line IDs inside the second frozen Scan job", () => {
  const now = (p: string) => [...read(p), line(2, "P", "again")];
  const jobs = transcriptJobs(pids, now);
  const approved = scanFingerprint(jobs, now, []);
  const edited = scanFingerprint(jobs, (p) => now(p === "P01" ? p : "edited"), []);
  expect(edited).not.toBe(approved);
  expect(scanFingerprint(jobs.slice(1), now, [])).not.toBe(approved);
});

it("names transcripts in progress and grouped unsent requests", () => {
  const label = (i: number) => pids[i];
  expect(progressLine(["done", "inflight"], 1, ["mark", "marks"], { label })).toContain("参加者２");
  expect(requestStory(["never", "never"], { kind: "stopped" }, 0, ["mark", "marks"], label)[0])
    .toContain("P01, 参加者２");
});

it("offers every request for a single transcript split into windows", () => {
  const preview = (...ids: string[]) => renderToStaticMarkup(createElement(RequestPreview, {
    jobs: ids.map((pid) => ({ pid })), model: "M", render: (job) => job.pid,
    singleNote: "Single note",
  }));
  const windows = preview("P01", "P01");
  expect(windows).toContain("P01 · request 2");
  expect(windows).not.toContain("across");
  expect(preview(...pids)).toContain("across 2 transcripts");
  // one request is shown whole, under the same heading as several
  expect(preview("P01")).toContain("Exactly what leaves your device");
  expect(preview("P01")).toContain("Single note");
});

it("offers checkboxes only in choose mode and ticks only the caller's pid", () => {
  // React's server renderer reads Zustand's initial snapshot.
  const state = useStore.getInitialState();
  const previous = state.transcripts;
  vi.stubGlobal("HTMLElement", class {});
  state.transcripts = Object.fromEntries(pids.map((p) => [p, { lines: read(p) }]));
  try {
    for (const Gate of [AiCheckModal, SuggestModal, SectionsModal, ContextualizeModal, SummarizeModal]) {
      const list = (choose: boolean, pid?: string) => renderToStaticMarkup(createElement(Gate, { choose, pid, onClose: () => {} }))
        .match(/<div class="ai-tlist".*?<\/div>/s)?.[0] ?? "";
      const empty = list(true);
      expect(empty).toContain('role="group" aria-label=');
      expect(empty.match(/type="checkbox"/g)).toHaveLength(2);
      expect(empty).not.toContain("checked");
      const seeded = list(true, pids[1]);
      expect(seeded.match(/checked/g)).toHaveLength(1);
      expect(seeded).toContain('checked=""/><span class="tName">参加者２');
      expect(list(false, pids[0])).toBe("");
    }
  } finally {
    state.transcripts = previous;
    vi.unstubAllGlobals();
  }
});
