// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Runs applied as a whole (grounding, theme groups, map areas, a used summary)
// leave a Decisions row; the AI log CSV carries the cache columns; and the
// methods paragraph counts definition verdicts and applied runs apart from the
// codebook and the coding verdicts. Transcription errors join the Observations list.
import { describe, it, expect, beforeEach } from "vitest";
import { liveCodes, logRunDecision, reviseRunDecision, useStore, type AiCall, type Decision } from "./state/store";
import { parseProject } from "./project";
import { methodsParagraph } from "./provenance";
import { decisionKindLabel, decisionMovedLabel } from "./components/DecisionsPanel";
import { collectNotices } from "./notices";
import { hashLine, SUBST_LENS } from "./ai/flag";

const reset = () => {
  useStore.setState({
    transcripts: { P01: { lines: [{ id: 1, ts: "0:00", speaker: "P", text: "the labels are tiny" }] } },
    segments: [{ sid: 1, pid: "P01", start: 1, end: 1, code: "small text", notes: "", proposedBy: "me", status: "accepted" }],
    codebook: { "small text": { color: "#4477aa", def: "", status: "candidate" } },
    tabs: ["P01"], active: "P01", ledger: [], stretches: [], aiGrounds: {}, aiLog: [],
    studyBrief: {}, substBrief: {}, codeGroups: [], codeAreas: [], summaries: {},
    undoStack: [], redoStack: [],
  });
};
const para = () => {
  const s = useStore.getState();
  return methodsParagraph(s.ledger, liveCodes(s.codebook), { segments: s.segments, stretches: s.stretches });
};

describe("AI log CSV", () => {
  beforeEach(reset);

  it("carries the cache columns after outTok, blank on rows written before them", () => {
    const row: AiCall = { at: "2026-12-18T00:00:00.000Z", model: "m", task: "suggest", pid: "P01",
      lines: 3, redactions: 0, inTok: 900, outTok: 40, costUsd: 0.01 };
    useStore.setState({ aiLog: [row, { ...row, cachedTok: 600, writeTok: 200 }] });
    const [head, old, cached] = useStore.getState().exportAiLog().trim().split(/\r?\n/);
    expect(head).toBe("at,model,task,pid,lines,redactions,inTok,outTok,cachedTok,writeTok,costUsd,outcome,runId");
    expect(old).toBe("2026-12-18T00:00:00.000Z,m,suggest,P01,3,0,900,40,,,0.01,,");
    expect(cached).toBe("2026-12-18T00:00:00.000Z,m,suggest,P01,3,0,900,40,600,200,0.01,,");
  });
});

describe("applied-run decisions", () => {
  beforeEach(reset);

  const cases: [Parameters<typeof logRunDecision>[0], Parameters<typeof logRunDecision>[1], string][] = [
    ["ground", { codes: ["small text"], moved: 3, model: "Terra" }, "grounded"],
    ["group", { codes: ["small text", "tiny text"], moved: 2, model: "Terra" }, "grouped into themes"],
    ["areas", { codes: ["small text"], moved: 1, model: "Terra" }, "sorted into areas"],
    ["summary", { codes: [], model: "Terra", pid: "P01" }, "used drafted summary"],
  ];

  for (const [kind, args, label] of cases) {
    it(`logs a ${kind} row as an AI decision and round-trips it through the project file`, () => {
      logRunDecision(kind, args);
      const [row] = useStore.getState().ledger;
      expect(row).toMatchObject({ kind, codes: args.codes, source: "ai", model: "Terra" });
      expect(row.why).not.toBe("");
      if (args.moved !== undefined) expect(row.moved).toBe(args.moved);
      if (args.pid) expect(row.pid).toBe("P01");
      expect(decisionKindLabel(row)).toBe(label);

      const p = parseProject(useStore.getState().exportProject());
      // v2 reads every AI row as a codebook proposal; v3 and up count from a
      // fixed list and keep an unknown kind as written
      expect(p.version).toBe(3);
      expect(p.ledger).toEqual([row]);
      reset();
      useStore.getState().openProject(p);
      expect(useStore.getState().ledger).toEqual([row]);
    });
  }

  it("says what moved in words", () => {
    const row = (kind: Decision["kind"], moved: number): Decision =>
      ({ at: "", kind, codes: [], why: "", source: "ai", moved });
    expect(decisionMovedLabel(row("ground", 1))).toBe("1 coding grounded");
    expect(decisionMovedLabel(row("group", 3))).toBe("3 groups");
    expect(decisionMovedLabel(row("areas", 2))).toBe("2 areas");
  });

  it("exports the transcript as the last ledger column", () => {
    logRunDecision("summary", { codes: [], model: "gpt-5.6-terra", pid: "P01" });
    const [head, line] = useStore.getState().exportLedger().trim().split(/\r?\n/);
    expect(head).toBe("at,kind,codes,why,source,model,count,excerpts_after,blind,undone,transcript");
    expect(line.endsWith(",summary,,Used the drafted session summary,ai,gpt-5.6-terra,,,,,P01")).toBe(true);
  });

  it("opens a file whose run row carries a pid that is not text by dropping the pid", () => {
    logRunDecision("summary", { codes: [], model: "Terra", pid: "P01" });
    const raw = JSON.parse(useStore.getState().exportProject());
    raw.ledger[0].pid = { evil: true };
    raw.ledger.push({ at: "2026-12-18T00:00:00.000Z", kind: "from-a-newer-build", codes: [], why: "", source: "ai" });
    const p = parseProject(JSON.stringify(raw));
    expect(p.ledger![0]).not.toHaveProperty("pid");
    expect(p.ledger![1].kind).toBe("from-a-newer-build");
  });

  it("is reversed by undoing the change it records, like any ledger row", () => {
    const st = useStore.getState();
    st.setCodeGroups([{ name: "Legibility", codes: ["small text"] }]);
    logRunDecision("group", { codes: ["small text"], moved: 1, model: "Terra" });
    useStore.getState().undo();
    expect(useStore.getState().codeGroups).toEqual([]);
    expect(useStore.getState().ledger[0].undone).toBe(true);
    useStore.getState().redo();
    expect(useStore.getState().ledger[0].undone).toBe(false);
  });

  it("never marks a used summary reversed, since undo does not take the summary back", () => {
    useStore.getState().setCodeGroups([{ name: "Legibility", codes: ["small text"] }]);
    useStore.getState().setSummary("P01", "drafted text");
    logRunDecision("summary", { codes: [], model: "Terra", pid: "P01" });
    useStore.getState().undo();
    expect(useStore.getState().summaries.P01).toBe("drafted text");
    expect(useStore.getState().ledger[0].undone).toBeFalsy();
  });

  it("takes a Ground run back with Ctrl+Z, grounding and row together", () => {
    const st = useStore.getState();
    // the run's own undo step, then its landing, then its row (as GroundModal does)
    st.pushUndo();
    st.addGrounds({ 7: { hash: "h", quotes: ["tiny"] } as never });
    logRunDecision("ground", { codes: ["small text"], moved: 1, model: "Terra" });
    useStore.getState().undo();
    expect(useStore.getState().aiGrounds[7]).toBeUndefined();
    expect(useStore.getState().ledger[0].undone).toBe(true);
  });

  it("revises a retried run's row instead of adding a second", () => {
    logRunDecision("ground", { codes: ["small text"], moved: 5, model: "Terra" });
    reviseRunDecision(0, { codes: ["small text", "low contrast"], moved: 8 });
    const l = useStore.getState().ledger;
    expect(l).toHaveLength(1);
    expect(l[0].moved).toBe(8);
    expect(l[0].why).toBe("Applied the model's grounding to 8 codings (highlighted or cleared)");
  });
});

describe("the methods paragraph", () => {
  beforeEach(reset);

  it("counts applied runs apart from the codebook and the coding verdicts", () => {
    logRunDecision("ground", { codes: ["small text"], moved: 4, model: "Terra" });
    logRunDecision("group", { codes: ["small text"], moved: 2, model: "Terra" });
    logRunDecision("areas", { codes: ["small text"], moved: 3, model: "Terra" });
    logRunDecision("summary", { codes: [], model: "Terra", pid: "P01" });
    const p = para();
    expect(p).toContain("The working codebook holds 1 code.");
    expect(p).not.toContain("consolidated");
    expect(p).not.toContain("proposed by a language model and");
    expect(p).toContain("used model output without a verdict on each item: grounding on 4 codings, "
      + "1 set of theme groups, 1 set of map areas, 1 session summary.");
  });

  it("does not say the model applied nothing once a run was applied", () => {
    useStore.getState().renameCode("small text", "tiny text", "clearer", "ai", "Terra");
    expect(para()).toContain("the model applied nothing");
    logRunDecision("ground", { codes: ["tiny text"], moved: 1, model: "Terra" });
    expect(para()).not.toContain("the model applied nothing");
    expect(para()).toContain("the model applied none of these");
  });

  it("counts drafted definitions accepted, edited and rejected", () => {
    const draft = (text: string) => ({ text, prev: "", model: "Terra", modelName: "Terra",
      at: "2026-12-18T00:00:00.000Z", status: "waiting" as const });
    const book = (text: string) => ({ "small text": { color: "#4477aa", def: "", status: "candidate" as const,
      defDraft: draft(text) } });
    useStore.setState({ codebook: book("one") });
    useStore.getState().acceptDefDraft("small text");
    useStore.setState({ codebook: book("two") });
    useStore.getState().acceptDefDraft("small text", "two, but mine");
    useStore.setState({ codebook: book("three") });
    useStore.getState().rejectDefDraft("small text");
    expect(useStore.getState().ledger.map((d) => d.edited ?? false)).toEqual([false, true, false]);
    expect(para()).toContain("The first author reviewed 3 definitions drafted by a language model: "
      + "1 accepted as written, 1 edited before accepting, 1 rejected.");
  });

  it("reads an edited definition from its reason on rows written before the marker", () => {
    const row = (kind: Decision["kind"], why: string): Decision =>
      ({ at: "", kind, codes: ["a"], why, source: "ai", model: "Terra" });
    const p = methodsParagraph([row("accept-definition", "Edited the drafted definition, then accepted it")],
      ["a"], { segments: [], stretches: [] });
    expect(p).toContain("reviewed 1 definition drafted by a language model: 1 edited before accepting.");
  });
});

describe("the Observations list", () => {
  it("lists transcription errors with their fix, never as coded, and leaves substitutions to Contextualize", () => {
    const text = "i cannot read the ticket marks";
    const transcripts = { P01: { lines: [{ id: 1, ts: "0:00", speaker: "P", text }] } };
    const aiFlags = { "P01:1": { hash: hashLine(text), spans: [
      { quote: "ticket marks", reason: "homophone", lens: "transcription", fix: "tick marks" },
      { quote: "read", reason: "unsure", lens: "transcription" },
      { quote: "cannot read", reason: "frustration", lens: "emotion" },
      { quote: "i", reason: "term", lens: SUBST_LENS, fix: "[Participant]" },
    ] } };
    const segments = [{ sid: 1, pid: "P01", start: 1, end: 1, code: "legibility", notes: "", proposedBy: "me", status: "accepted" as const }];
    const n = collectNotices(["P01"], transcripts, aiFlags, segments, "source");
    expect(n.map((x) => [x.lens, x.fix, x.codedAs])).toEqual([
      ["transcription", "tick marks", null],
      ["transcription", undefined, null],
      ["emotion", undefined, "legibility"],
    ]);
    // a line edited since the scan retires its marks, here and in the badge
    expect(collectNotices(["P01"], { P01: { lines: [{ ...transcripts.P01.lines[0], text: "edited" }] } },
      aiFlags, segments, "source")).toEqual([]);
  });

  it("applies a listed fix with the popover's action and retires the row", () => {
    const text = "i cannot read the ticket marks";
    useStore.setState({
      transcripts: { P01: { lines: [{ id: 1, ts: "0:00", speaker: "P", text }] } },
      aiFlags: { "P01:1": { hash: hashLine(text), spans: [
        { quote: "ticket marks", reason: "homophone", lens: "transcription", fix: "tick marks" }] } },
      segments: [], undoStack: [], redoStack: [],
    });
    const [row] = collectNotices(["P01"], useStore.getState().transcripts, useStore.getState().aiFlags, [], "source");
    expect(useStore.getState().applyFix(row.pid, row.id, row.quote, row.fix!)).toBe(true);
    const s = useStore.getState();
    expect(s.transcripts.P01.lines[0].text).toBe("i cannot read the tick marks");
    expect(collectNotices(["P01"], s.transcripts, s.aiFlags, [], "source")).toEqual([]);
  });
});
