// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The Assist tab: everything the AI proposes, in one place. Three panels —
// observations (instances it marked, staged into codes), merge (near-duplicate
// code pairs to fold together) and suggest (candidate codings). Observations and
// suggest are also where their runs START: each groups by transcript or by its own
// axis, and a transcript row carries the sparkle that opens that run's consent gate.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type ReactNode } from "react";
import { draftWaiting, guessQuiet, linesOf, useStore, liveCodes, type Segment, type Line, type LineFlags, type DefDraft, type State } from "../state/store";
import { announce } from "../announce";
import { onProjectSwap, projectGeneration } from "../sessionReset";
import type { Lang } from "../lineText";
import { viewTranscripts } from "../lineText";
import { earcon } from "../earcons";
import { Resizer } from "./Resizer";
import { CodeCombobox } from "./CodeCombobox";
import { LENSES, facing, hashLine, spanLens, lensOf, SUBST_LENS, type Flag } from "../ai/flag";
import { MergeModal } from "./MergeModal";
import { DescribeModal } from "./DescribeModal";
import { AskModal } from "./AskModal";
import { AskList, ScopeGroup } from "./AskPanel";
import { SuggestModal } from "./SuggestModal";
import { FindModal } from "./FindModal";
import { SectionsModal } from "./SectionsModal";
import { ContextualizeModal } from "./ContextualizeModal";
import { suspicious } from "../ai/contextualize";
import { focusGroupRow, refocusNeighbour } from "../useDialogFocus";
import { stretchColorOf, isEvidence } from "../stretches";
import { AiCheckModal } from "./AiCheckModal";
import { SummarizeModal } from "./SummarizeModal";
import { openSummary } from "./SummaryView";
import type { MergeProposal } from "../ai/dedupe";
import { segExcerpt } from "../contract/excerpt";
import { DefEditor, DefLine } from "./CodeDef";
import { codeStats, followOff, sortCodes, SORTS, type CodeStat, type SortBy } from "../codeStats";
import { useDismiss, useMenuArrows, useMenuToggleFocus } from "../usePopover";
import { Icon } from "./Icon";
import { DecisionsList, DecisionsSide } from "./DecisionsPanel";
import { TailQueue, TailSide, type TailLimit } from "./TailQueue";
import { localDay } from "../format";
import { clearReviewRun, useReviewRun } from "../reviewRun";
import { collectNotices, type Notice } from "../notices";
import { pairKey } from "../sweep";
import { Provenance } from "./Provenance";
import { BulkConfirm } from "./BulkConfirm";
import { linesIn, parkOnLeave, unpark, type Parked } from "../segIndex";
import { Virtualizer, type VirtualizerHandle } from "virtua";

// working state survives leaving the tab (the view unmounts on tab change) via
// this module-level cache. Merge proposals are not here: they are study data in
// the store (mergeProposals, D3), saved with the project. The active panel lives
// in the store (ui.assistPanel) — the Assist tab's own menu sets it.
const remembered = {
  obsBy: "lens" as "lens" | "transcript",
  obsSel: null as string | null, // selected lens/transcript, null = all
  onlyUncoded: true,
  suggestBy: "transcript" as "transcript" | "code",
  suggestSel: null as string | null, // selected transcript/code, null = all
  defScope: "all" as DefScope,       // which part of the codebook the panel is working through
  defSel: [] as string[],            // specific codes picked inside that scope; empty = the whole scope
  defAnchor: null as string | null,  // where a Shift-range measures from
  defOpen: { undefined: true, defined: true } as Record<"undefined" | "defined", boolean>,
  // Ask scope. null = "everything", resolved against the project at render — a
  // stored list would silently stop covering a transcript imported afterwards,
  // which is the wrong default for a question about the whole study.
  // what was ticked OFF, so anything not on show at the time, or imported
  // since, is in scope
  askOffPids: [] as string[],
  askOffCodes: [] as string[],
  // the project those names were unticked in, to follow a rename made since
  askSeen: null as (Pick<State, "transcripts" | "codebook" | "segments"> & { gen: number }) | null,
  askQ: "",
  // Where each panel's list was parked. Module scope for the same reason the rest
  // of this cache is: the view unmounts on a tab change, so following a citation
  // (or an "open") into a transcript and coming back landed at the top of a list
  // you were working down — the one thing the round trip can't reconstruct.
  scroll: {} as Record<string, number>,
  leftScroll: {} as Record<string, number>,
  // Suggest's place by row (see segIndex's park): it is virtualized, so its
  // scrollTop alone lands on another candidate once heights are re-estimated
  suggestAt: null as Parked | null,
};
onProjectSwap(() => {
  Object.assign(remembered, {
    obsSel: null, suggestSel: null,
    defSel: [], defAnchor: null, askOffPids: [], askOffCodes: [], askSeen: null, askQ: "",
    scroll: {}, leftScroll: {}, suggestAt: null,
  });
});
type DefScope = "all" | "undefined" | "defined";
// one word each: three segments in a 264px sidebar, and "No definition" wrapped
// to two lines and shoved the control out of shape
const DEF_SCOPES = [
  { id: "all", label: "All" },
  { id: "undefined", label: "Undefined" },
  { id: "defined", label: "Defined" },
] as const;
// stable key for a proposal, direction-independent — the one refusedPairs uses
const mergeKey = (p: MergeProposal) => pairKey(p.from, p.into);

export function AssistView() {
  const transcripts = useStore((s) => s.transcripts);
  const lang = useStore((s) => s.ui.lang);
  const segments = useStore((s) => s.segments);
  const markers = useStore((s) => s.markers);
  const summaries = useStore((s) => s.summaries);
  const codebook = useStore((s) => s.codebook);
  const aiFlags = useStore((s) => s.aiFlags);
  const tabs = useStore((s) => s.tabs);
  const fontSize = useStore((s) => s.ui.fontSize);
  const sidebarFontSize = useStore((s) => s.ui.sidebarFontSize);
  const leftWidth = useStore((s) => s.ui.browseLeftWidth);
  const setUi = useStore((s) => s.setUi);
  const panel = useStore((s) => s.ui.assistPanel);
  // how thin counts as thin lives in ui, so the map's launcher can set it on
  // the way in and it is still there next session
  const tailLimit = useStore((s) => s.ui.tailLimit) as TailLimit;
  const [obsBy, setObsBy] = useState(remembered.obsBy);
  const [obsSel, setObsSel] = useState(remembered.obsSel);
  const [onlyUncoded, setOnlyUncoded] = useState(remembered.onlyUncoded);
  const proposals = useStore((s) => s.mergeProposals);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [describeOpen, setDescribeOpen] = useState(false);
  // null = closed; "" = open with nothing picked; a pid = open on that transcript
  const [suggestFor, setSuggestFor] = useState<string | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [sectionsFor, setSectionsFor] = useState<string | null>(null);
  const [contextFor, setContextFor] = useState<string | null>(null);
  const [scanFor, setScanFor] = useState<string | null>(null);
  const [sumFor, setSumFor] = useState<string | null>(null);
  const [suggestBy, setSuggestBy] = useState(remembered.suggestBy);
  const [suggestSel, setSuggestSel] = useState(remembered.suggestSel);
  // shared with the transcript sidebar's chip and the Codebook's View menu: one
  // "codes are sorted by X" for the whole app, not three controls that disagree
  const defSort = useStore((s) => s.ui.codeSort);
  const setDefSort = (v: SortBy) => setUi({ codeSort: v });
  const [defScope, setDefScope] = useState(remembered.defScope);
  const [defSel, setDefSel] = useState(remembered.defSel);
  const [defAnchor, setDefAnchor] = useState(remembered.defAnchor);
  const [defOpen, setDefOpen] = useState(remembered.defOpen);
  const [askOffPids, setAskOffPids] = useState(remembered.askOffPids);
  const [askOffCodes, setAskOffCodes] = useState(remembered.askOffCodes);
  const [askSeen, setAskSeen] = useState(() => remembered.askSeen ?? { transcripts, codebook, segments, gen: projectGeneration() });
  if ((askSeen.transcripts !== transcripts || askSeen.codebook !== codebook) && askSeen.gen === projectGeneration()) {
    const off = followOff({ pids: askOffPids, codes: askOffCodes }, askSeen, { transcripts, codebook, segments });
    setAskSeen({ transcripts, codebook, segments, gen: askSeen.gen });
    if (off.pids.some((p, i) => p !== askOffPids[i])) setAskOffPids(off.pids);
    if (off.codes.some((c, i) => c !== askOffCodes[i])) setAskOffCodes(off.codes);
  }
  const [askQ, setAskQ] = useState(remembered.askQ);
  const [askOpen, setAskOpen] = useState(false);
  // restore before paint, so the list never flashes at the top on the way back
  const paneRef = useCallback((el: HTMLDivElement | null) => {
    if (el) el.scrollTop = remembered.scroll[panel] ?? 0;
  }, [panel]);
  const listRef = useCallback((el: HTMLDivElement | null) => {
    if (el) el.scrollTop = remembered.leftScroll[panel] ?? 0;
  }, [panel]);
  // which code's definition is open in an editor right now (deliberately NOT
  // remembered across tab changes — the editor unmounts with the view)
  const [editingDef, setEditingDef] = useState<string | null>(null);
  useEffect(() => { Object.assign(remembered, { obsBy, obsSel, onlyUncoded, suggestBy, suggestSel, defScope, defSel, defAnchor, defOpen, askOffPids, askOffCodes, askSeen, askQ }); },
    [obsBy, obsSel, onlyUncoded, suggestBy, suggestSel, defScope, defSel, defAnchor, defOpen, askOffPids, askOffCodes, askSeen, askQ]);

  // Definitions panel: every code, split by whether it has a definition yet —
  // the split IS the worklist, so it's the sidebar's grouping. Both groups (and
  // the main list) take the same sort.
  const stats = useMemo(() => codeStats(segments, transcripts), [segments, transcripts]);
  const defGroups = useMemo(() => {
    const all = liveCodes(codebook);
    const order = (cs: string[]) => sortCodes(cs, stats, defSort);
    return {
      defined: order(all.filter((c) => codebook[c].def)),
      undefined: order(all.filter((c) => !codebook[c].def)),
    };
  }, [codebook, stats, defSort]);
  // The panel answers two different questions, so it has two controls. SCOPE
  // (all / undefined / defined) is "which part of the codebook am I working
  // through" and filters both panes; SELECTION is "these specific codes" and,
  // while it holds any, narrows the list further. Undefined comes first in
  // "all": it's the work left to do.
  const defVisible = useMemo(() => (
    defScope === "undefined" ? defGroups.undefined
    : defScope === "defined" ? defGroups.defined
    : [...defGroups.undefined, ...defGroups.defined]
  ), [defScope, defGroups]);
  // What a Shift-range may span: the codes actually on screen. Measured over
  // defVisible instead, a range across a COLLAPSED group silently swept in every
  // code hidden inside it — "a range means what it looks like" stopped being
  // true the moment groups could close.
  const defReachable = useMemo(() => (
    defScope === "undefined" ? (defOpen.undefined ? defGroups.undefined : [])
    : defScope === "defined" ? (defOpen.defined ? defGroups.defined : [])
    : [...(defOpen.undefined ? defGroups.undefined : []),
       ...(defOpen.defined ? defGroups.defined : [])]
  ), [defScope, defGroups, defOpen]);
  // a selected code that has since been merged or deleted must not filter the
  // list down to nothing
  const liveSel = defSel.filter((c) => Object.hasOwn(codebook, c) && defVisible.includes(c));
  // A row that is mid-edit stays on the list whatever the filters say. Its
  // editor holds unsaved text in local state, so narrowing the list — picking
  // another code in the sidebar, changing the scope — used to unmount it and
  // take everything typed with it, silently and with nothing written.
  const shownDefCodes = (() => {
    const base = liveSel.length ? defVisible.filter((c) => liveSel.includes(c)) : defVisible;
    return editingDef && Object.hasOwn(codebook, editingDef) && !base.includes(editingDef)
      ? [...base, editingDef] : base;
  })();

  // codes carrying an AI draft still waiting for a verdict; the ones the Show
  // filter or a selection hides are counted, or a Review from the gate's
  // receipt could land on a list where none of them is visible
  const draftCodes = liveCodes(codebook).filter((c) => draftWaiting(codebook[c]));
  const hiddenDrafts = draftCodes.filter((c) => !shownDefCodes.includes(c)).length;

  // Same gesture as the Codebook's code list: plain click picks one (or clears
  // it), Ctrl/Cmd toggles, Shift takes the range — over the order on screen, so
  // a range means what it looks like.
  const pickDefCode = (c: string, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
    if (e.shiftKey && defAnchor && defReachable.includes(defAnchor)) {
      const a = defReachable.indexOf(defAnchor), b = defReachable.indexOf(c);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      setDefSel(defReachable.slice(lo, hi + 1));
      return; // keep the anchor
    }
    // functional: a toggle reads the CURRENT selection, not the one this render
    // closed over — two clicks inside one tick would otherwise both see []
    if (e.ctrlKey || e.metaKey) {
      setDefSel((prev) => (prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]));
      setDefAnchor(c); return;
    }
    const clearing = defSel.length === 1 && defSel[0] === c; // clicking the only pick clears it
    setDefSel(clearing ? [] : [c]);
    setDefAnchor(clearing ? null : c);
  };
  // a new scope is a new question — the codes picked under the old one don't carry
  const pickDefScope = (s: DefScope) => { setDefScope(s); setDefSel([]); setDefAnchor(null); };
  const pickSuggestBy = (by: "transcript" | "code") => { setSuggestBy(by); setSuggestSel(null); };
  const pickObsBy = (by: "lens" | "transcript") => { setObsBy(by); setObsSel(null); };
  // open tabs first, then the rest of what's loaded — the order both panels list in
  const allPids = useMemo(() =>
    [...tabs, ...Object.keys(transcripts).filter((p) => !tabs.includes(p))].filter((p) => transcripts[p]),
    [tabs, transcripts]);

  // Ask scope, resolved: everything but what was ticked off, so a transcript or
  // code added after the panel was last touched is in scope by default rather
  // than silently outside it. Codes are those actually USED in the transcripts in scope —
  // offering a code with no excerpts there would be offering nothing.
  const answers = useStore((s) => s.answers);
  const askPidList = allPids;
  // intersected with what EXISTS: the remembered picks outlive transcript/code deletions and
  // a rename, and a scope holding a dead pid would disagree with the sidebar that
  // is meant to be showing it
  const onPids = useMemo(
    () => new Set(askPidList.filter((p) => !askOffPids.includes(p))),
    [askOffPids, askPidList]);
  const askCodeList = useMemo(() => {
    const n = new Map<string, number>();
    for (const g of segments) {
      if (g.status !== "accepted" || !onPids.has(g.pid)) continue;
      n.set(g.code, (n.get(g.code) ?? 0) + 1);
    }
    return [...n.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([id, c]) => ({ id, n: c }));
  }, [segments, onPids]);
  const onCodes = useMemo(
    () => new Set(askCodeList.map((c) => c.id).filter((c) => !askOffCodes.includes(c))),
    [askOffCodes, askCodeList]);
  // filtered to what still EXISTS: a transcript or code deleted since the scope
  // was last touched would otherwise be recorded on the answer as material it
  // covered, which is exactly the claim the stored scope is there to make
  const askScope = useMemo(() => ({
    pids: [...onPids], codes: [...onCodes],
    // both materials, always: the answer cites excerpts and events alike, and
    // "which half of my analysis counts" was never a real question
    events: true, excerpts: true,
  }), [onPids, onCodes]);
  const askWhy = !askQ.trim() ? "Type a question first"
    : !onPids.size ? "Pick at least one transcript on the left"
    : "";

  // definitions are drafted from excerpts: a code without any is listed, not drafted
  const draftable = shownDefCodes.filter((c) => stats[c]?.segs).length;

  // codes with at least one accepted segment — merge needs two to compare. Not
  // the set-aside ones: the gates leave them out
  const mergeableCount = useMemo(() =>
    new Set(segments.filter((s) => s.status === "accepted" && !codebook[s.code]?.parked).map((s) => s.code)).size,
  [segments, codebook]);
  // a proposal is live only while BOTH its codes still exist (accepting one merge
  // can dissolve a code another proposal named — drop those rather than merge into a ghost)
  const liveProposals = proposals.filter((p) => Object.hasOwn(codebook, p.from) && Object.hasOwn(codebook, p.into));

  // candidate codings (F3) for the Suggest panel — only loaded transcripts (an
  // excerpt needs its lines). Grouped either by transcript or by code for navigation.
  const candidates = useMemo(() =>
    segments.filter((s) => s.status === "candidate" && transcripts[s.pid]), [segments, transcripts]);
  const suggestGroups = useMemo(() => {
    const n = new Map<string, number>();
    for (const c of candidates) {
      const k = suggestBy === "transcript" ? c.pid : c.code;
      n.set(k, (n.get(k) ?? 0) + 1);
    }
    // Grouped by transcript the list is the CORPUS, not just what already has
    // candidates: the row is also where a run starts, so a transcript nobody has
    // run yet has to be on it. Open tabs first, then the rest of what's loaded.
    const keys = suggestBy === "transcript" ? allPids : [...n.keys()].sort();
    return keys.map((key) => ({ key, n: n.get(key) ?? 0 }));
  }, [candidates, suggestBy, allPids]);
  const hasCodes = liveCodes(codebook).length > 0;
  // A selection whose row is gone reads as "all", like liveSel and liveProposals
  // already do. Grouped by code the rows come only from codes that still HAVE
  // candidates, so resolving the last one of the code you were working through
  // took its row away and left the pane empty with nothing highlighted and no
  // visible cause.
  const liveSuggestSel = suggestGroups.some((g) => g.key === suggestSel) ? suggestSel : null;
  const shownCandidates = liveSuggestSel == null ? candidates
    : candidates.filter((c) => (suggestBy === "transcript" ? c.pid : c.code) === liveSuggestSel);
  // "Review" on a run's receipt: just what that run landed. The list's own
  // filter is untouched underneath, so Show all puts it back as it was.
  const reviewing = useReviewRun((s) => s.run);
  const runRev = panel === "suggest" && reviewing?.panel === "suggest" ? reviewing : null;
  const runCandidates = useMemo(() => (runRev ? candidates.filter((c) => c.runId === runRev.runId) : null),
    [runRev, candidates]);
  // leaving the panel, or the Assist tab altogether, ends the review: coming
  // back shows the list as you left it, not the run's slice of it
  useEffect(() => { if (useReviewRun.getState().run?.panel !== panel) clearReviewRun(); }, [panel]);
  useEffect(() => clearReviewRun, []);
  const rightRef = useRef<HTMLDivElement | null>(null);
  // arriving from the receipt: focus the first result still waiting
  useEffect(() => {
    if (!runRev) return;
    const f = requestAnimationFrame(() => {
      const pane = rightRef.current;
      (pane?.querySelector<HTMLElement>(".nInst .nActs button") ?? pane?.querySelector<HTMLElement>(".runFilter button"))?.focus();
    });
    return () => cancelAnimationFrame(f);
  }, [runRev]);
  // the run's last candidate decided: the list unmounts under the keyboard
  // (its own hand-off goes with it), so focus Show all, the one way on
  const runLeft = runCandidates?.length ?? null;
  useEffect(() => {
    if (runLeft !== 0) return;
    // focus still somewhere real as the run empties (an undo/redo from the
    // heading you clicked) was put there by you: leave it
    const was = document.activeElement;
    if (was && was !== document.body && was.isConnected) return;
    const f = requestAnimationFrame(() => {
      // the panel heading, by now, is where a closing dialog's fallback put
      // it (the opener it would return to is gone), not a place you chose
      const at = document.activeElement;
      if (at && at !== document.body && !at.matches(".bSideHead")) return;
      rightRef.current?.querySelector<HTMLElement>(".runFilter button")?.focus();
    });
    return () => cancelAnimationFrame(f);
  }, [runLeft]);

  // undoable (each its own step), and the ledger keeps the model's reason and
  // the model that proposed it, not the current default
  const accept = (p: MergeProposal & { flipped?: boolean }) => {
    const from = p.flipped ? p.into : p.from, into = p.flipped ? p.from : p.into;
    useStore.getState().acceptMergeProposal(mergeKey(p));
    earcon.join();
    // the card is gone and focus has moved on; say what happened, once
    announce(`Merged “${from}” into “${into}”`);
  };
  const reject = (p: MergeProposal) => {
    useStore.getState().rejectMergeProposal(mergeKey(p));
    earcon.skip();
    announce(`Rejected merging “${p.from}” and “${p.into}”. Neither Find duplicates nor Consolidate will propose it again.`);
  };
  const toggleFlip = (p: MergeProposal) => useStore.getState().flipMergeProposal(mergeKey(p));

  // every live observation across all LOADED transcripts (not just open tabs — a
  // closed tab's marks are still project data, the same rule the export follows),
  // in tab + line order
  // Transcription errors are listed too, with a repair's actions: a mark alone
  // in the text was the only way to find one, line by line.
  const notices = useMemo(() => collectNotices(allPids, transcripts, aiFlags, segments, lang),
    [aiFlags, allPids, transcripts, lang, segments]);
  const hasNotices = notices.length > 0;

  const lensStats = (id: string) => {
    const of = notices.filter((n) => n.lens === id);
    return { n: of.length, pids: new Set(of.map((x) => x.pid)).size };
  };
  // What the observation list is sliced by. null = all of it; otherwise a lens id
  // or a pid, depending on the grouping. The worklist below then groups by the OTHER
  // axis, which is what makes "one lens across transcripts" and "one transcript
  // across lenses" both reachable.
  // same liveness guard as the Suggest panel: closing a transcript takes its row
  // away, and a selection pointing at it would empty the pane with no row lit
  const obsKeys = obsBy === "lens" ? LENSES.map((l) => l.id) : allPids;
  const liveObsSel = obsSel !== null && obsKeys.includes(obsSel) ? obsSel : null;
  // a Scan's Review: that run's marks, whatever the list's own filters were
  // left on (a transcript, a lens, Only uncoded), which stay underneath
  const obsRev = panel === "observations" && reviewing?.panel === "observations" ? reviewing : null;
  const shownNotices = obsRev ? notices.filter((n) => n.runId === obsRev.runId)
    : liveObsSel == null ? notices
    : notices.filter((n) => (obsBy === "lens" ? n.lens : n.pid) === liveObsSel);

  return (
    // data-focus-owner: a gate opened from here whose opener cannot take focus
    // back (Ask's button, disabled once the question clears) returns it to the
    // panel's heading rather than to <body>; see useDialogFocus
    <div id="browse" style={{ fontSize }} data-focus-owner=".bSideHead">
      <div className="browse-left cbSide" style={{ width: leftWidth, fontSize: sidebarFontSize }}>
        {/* the panel (Observations / Merge / Suggest) is picked from the Assist tab's
            own menu — this heading just names what's showing. It stays fixed; the
            list below scrolls inside cbList so the scrollbar clears the drag divider.
            Focusable from script only: it is where focus lands when a verdict
            empties a list or a gate's opener is gone, so it has to be able to. */}
        <div className="bSideHead" role="heading" aria-level={2} tabIndex={-1}>{panel === "tail" ? "Codes with few excerpts" : panel === "decisions" ? "Decisions" : panel === "merge" ? "Merge duplicates" : panel === "ask" ? "Ask" : panel === "describe" ? "Definitions" : panel === "suggest" ? "Suggest codes" : panel === "sections" ? "Sections" : panel === "contextualize" ? "Contextualize" : panel === "summary" ? "Transcript summary" : "Observations"}</div>

        <div className="cbList nicescroll" ref={listRef}
          onScroll={(e) => { remembered.leftScroll[panel] = e.currentTarget.scrollTop; }}>
        {panel === "tail" ? (
          <TailSide limit={tailLimit} setLimit={(n) => setUi({ tailLimit: n })} />
        ) : panel === "decisions" ? (
          <DecisionsSide />
        ) : panel === "observations" ? (
          <>
            {/* Same two ways in as the Suggest panel: a button that works in every
                state, and a sparkle on each transcript row (grouped by transcript). */}
            <button className="btn groundBtn" onClick={() => setScanFor("")} disabled={allPids.length === 0}
              title={allPids.length
                ? "Pick a transcript and let the AI mark instances under the lenses you tick (sends those lines to OpenAI after your approval)"
                : "Import a transcript first"}>
              <Icon name="sparkle" size={15} /> Scan for observations
            </button>
            <div className="aByLabel" id="obsByLabel">Group by</div>
            <div className="segmented aSuggestBy" role="group" aria-labelledby="obsByLabel">
              <button className={"seg" + (obsBy === "transcript" ? " on" : "")}
                aria-pressed={obsBy === "transcript"}
                onClick={() => pickObsBy("transcript")}>Transcript</button>
              <button className={"seg" + (obsBy === "lens" ? " on" : "")}
                aria-pressed={obsBy === "lens"}
                onClick={() => pickObsBy("lens")}>Lens</button>
            </div>
            {obsBy === "transcript" && allPids.length === 0 ? (
              <div className="bSideNote">No transcripts yet. Import one to scan it.</div>
            ) : (
              <>
                <div className={"nLens" + (liveObsSel === null ? " sel" : "")}
                  tabIndex={0} role="button" aria-pressed={liveObsSel === null}
                  onClick={() => setObsSel(null)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setObsSel(null); } }}>
                  <span className="nName">All</span>
                  <span className="cnt">{notices.length}</span>
                </div>
                {obsBy === "lens" ? LENSES.map((l) => {
                  const st = lensStats(l.id);
                  return (
                    <div key={l.id} className={"nLens" + (liveObsSel === l.id ? " sel" : "") + (st.n === 0 ? " none" : "")}
                      tabIndex={0} role="button" aria-pressed={liveObsSel === l.id}
                      onClick={() => setObsSel(l.id)}
                      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setObsSel(l.id); } }}>
                      <span className="nDot" style={{ background: l.color }} />
                      <span className="nName">{l.label}</span>
                      <span className="cnt" aria-hidden="true">{st.n}·{st.pids}</span>
                    </div>
                  );
                }) : allPids.map((p) => {
                  const n = notices.filter((x) => x.pid === p).length;
                  return (
                    <div key={p} className={"nLens" + (liveObsSel === p ? " sel" : "") + (n === 0 ? " none" : "")}
                      tabIndex={0} role="button" aria-pressed={liveObsSel === p}
                      onClick={() => setObsSel(p)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return; // the run button's keys are its own
                        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setObsSel(p); }
                      }}>
                      <span className="nName">{p}</span>
                      {/* an em dash, not 0: the row is a launcher too, and "0 observations"
                          reads as a result where "never scanned" is the actual state */}
                      <span className="cnt">{n || "—"}</span>
                      <button className="rowRun" aria-label={`Scan ${p} for observations, with OpenAI`}
                        title={`Scan ${p} for observations`}
                        onClick={(e) => { e.stopPropagation(); setScanFor(p); }}>
                        <Icon name="sparkle" size={14} />
                      </button>
                    </div>
                  );
                })}
              </>
            )}
          </>
        ) : panel === "merge" ? (
          <>
            <button className="btn groundBtn" onClick={() => setMergeOpen(true)} disabled={mergeableCount < 2}
              title="Ask the AI to propose near-duplicate codes to merge (sends the codebook to OpenAI after your approval)">
              <Icon name="sparkle" size={15} /> Find duplicates
            </button>
            <div className="bSideNote">
              {mergeableCount < 2
                ? "Use at least two codes first."
                : "Proposes pairs that look like one concept. You accept each merge."}
            </div>
          </>
        ) : panel === "ask" ? (
          <>
            <div className="bSideNote">
              Everything is in scope by default. Narrow it when you mean to.
            </div>
            <ScopeGroup title="Transcripts" items={askPidList.map((p) => ({ id: p, label: p }))}
              on={onPids}
              onToggle={(id) => setAskOffPids((off) => off.includes(id) ? off.filter((p) => p !== id) : [...off, id])}
              onAll={(all) => setAskOffPids(all ? [] : askPidList)} />
            <ScopeGroup title="Codes" unit="excerpts in the transcripts in scope"
              items={askCodeList.map((c) => ({ id: c.id, label: c.id, n: c.n, color: codebook[c.id]?.color }))}
              on={onCodes}
              onToggle={(id) => setAskOffCodes((off) => off.includes(id) ? off.filter((c) => c !== id) : [...off, id])}
              onAll={(all) => setAskOffCodes(all ? [] : Object.keys(codebook))} />
          </>
        ) : panel === "describe" ? (
          <>
            {/* Disabled, with the reason in words, when the list on the right is
                empty: the gate used to open with nothing ticked while this note
                read "Drafts the 0 codes". */}
            <button className="btn groundBtn" onClick={() => setDescribeOpen(true)}
              disabled={mergeableCount < 1 || shownDefCodes.length === 0}
              title="Ask the AI to draft definitions from each code's excerpts (sends them to OpenAI after your approval)">
              <Icon name="sparkle" size={15} /> Draft definitions
            </button>
            <div className="bSideNote">
              {mergeableCount < 1
                ? "Drafted from coded excerpts — code a bit first."
                : shownDefCodes.length === 0
                ? "No codes in view to draft for. Widen the Show filter below."
                : !draftable ? "No code on the right has a coded excerpt to draft from yet."
                : `Drafts ${draftable < shownDefCodes.length
                  ? `the ${draftable} of ${shownDefCodes.length} codes on the right that ${draftable === 1 ? "has" : "have"} coded excerpts`
                  : `the ${draftable} code${draftable === 1 ? "" : "s"} on the right`} from how you used them. Each draft waits there for you to accept, edit or reject.`}
            </div>
            {draftCodes.length > 0 && (
              <div className="bSideNote">
                <b>{draftCodes.length}</b> draft{draftCodes.length === 1 ? "" : "s"} waiting
                {hiddenDrafts > 0 && <>, {hiddenDrafts} hidden by the filter{" "}
                  <button className="defClear" onClick={() => pickDefScope("all")}>Show all codes</button></>}
              </div>
            )}
            {liveCodes(codebook).length > 0 && (
              <>
                <div className="aByLabel" id="defScopeLabel">Show</div>
                <div className="segmented aSuggestBy defScope" role="group" aria-labelledby="defScopeLabel">
                  {DEF_SCOPES.map((s) => (
                    <button key={s.id} className={"seg" + (defScope === s.id ? " on" : "")}
                      aria-pressed={defScope === s.id} onClick={() => pickDefScope(s.id)}
                      title={s.id === "all" ? `All ${liveCodes(codebook).length} codes`
                        : s.id === "undefined" ? `${defGroups.undefined.length} codes with no definition yet`
                        : `${defGroups.defined.length} codes that have one`}>
                      {s.label}
                    </button>
                  ))}
                </div>
                {/* a group heading is dropped when the scope already excludes it */}
                {([["undefined", "No definition yet", defGroups.undefined],
                   ["defined", "Has a definition", defGroups.defined]] as const)
                  .filter(([key]) => defScope === "all" || defScope === key)
                  .map(([key, label, group]) => (
                    <div key={key}>
                      <button className="nGrp defGrp" aria-expanded={defOpen[key]}
                        onClick={() => setDefOpen((o) => ({ ...o, [key]: !o[key] }))}>
                        <Icon name={defOpen[key] ? "chevron-down" : "chevron-right"} size={13} />
                        <span className="defGrpName">{label}</span>
                        <span className="cnt">{group.length}</span>
                      </button>
                      {defOpen[key] && (group.length === 0
                        ? <div className="bSideNote defNone">none</div>
                        : group.map((c) => (
                          <div key={c} className={"nLens" + (liveSel.includes(c) ? " sel" : "")}
                            tabIndex={0} role="button" aria-pressed={liveSel.includes(c)}
                            aria-label={`${c}, ${stats[c]?.segs ?? 0} excerpts in ${stats[c]?.pids ?? 0} transcripts`}
                            onClick={(e) => pickDefCode(c, e)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pickDefCode(c, e); }
                            }}>
                            <span className="nDot" style={{ background: codebook[c].color }} />
                            <span className="nName">{c}</span>
                            {/* "3·2" is a glance-stat, not a name: spelled out for
                                the row's label and hidden from the reading order,
                                like every other code list in the app */}
                            <span className="cnt" aria-hidden="true">{stats[c]?.segs ?? 0}·{stats[c]?.pids ?? 0}</span>
                          </div>
                        )))}
                    </div>
                  ))}
                {/* clearing a selection lives in the list's own header, where
                    there is room for it — a full-width control in this narrow
                    scrolling column kept provoking a horizontal scrollbar */}
                <div className="bSideNote defHint">Click a code to focus it · <b>Ctrl</b> adds · <b>Shift</b> takes a range</div>
              </>
            )}
          </>
        ) : panel === "sections" ? (
          <SectionsSide onRun={setSectionsFor} />
        ) : panel === "contextualize" ? (
          <ContextSide onRun={setContextFor} />
        ) : panel === "summary" ? (
          <>
            {/* Same two ways in as the other panels: the button picks in the modal,
                a row's sparkle opens it already scoped to that transcript. */}
            <button className="btn groundBtn" onClick={() => setSumFor("")} disabled={allPids.length === 0}
              title={allPids.length
                ? "Pick a transcript and let the AI draft its session summary from the events and coded excerpts (sends them to OpenAI after your approval)"
                : "Import a transcript first"}>
              <Icon name="sparkle" size={15} /> Summarize session
            </button>
            {allPids.length === 0 ? (
              <div className="bSideNote">No transcripts yet. Import one to summarize its session.</div>
            ) : allPids.map((p) => {
              const ev = markers.filter((m) => m.pid === p).length;
              const seg = segments.filter((s) => s.pid === p && s.status === "accepted").length;
              return (
                <div key={p} className={"nLens" + (ev + seg === 0 ? " none" : "")}
                  tabIndex={0} role="button"
                  onClick={() => openSummary(p)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openSummary(p); }
                  }}>
                  <span className="nName">{p}</span>
                  <span className="cnt">{ev + seg || "—"}</span>
                  <button className="rowRun" aria-label={`Summarize session ${p}, with OpenAI`}
                    title={`Summarize session ${p}`}
                    onClick={(e) => { e.stopPropagation(); setSumFor(p); }}>
                    <Icon name="sparkle" size={14} />
                  </button>
                </div>
              );
            })}
          </>
        ) : (
          <>
            {/* Two ways in, one modal. The button is the one that works in every
                state (the per-row sparkles below only exist while grouping by
                transcript); a row's sparkle just opens the same dialog on that
                transcript, where the model, the payload and the price still are. */}
            <button className="btn groundBtn" onClick={() => setSuggestFor("")} disabled={!hasCodes}
              title={hasCodes
                ? "Pick a transcript and let the AI propose where your codes apply (sends it to OpenAI after your approval)"
                : "Add a code first — suggestions apply your existing codes"}>
              <Icon name="sparkle" size={15} /> Suggest codes
            </button>
            {/* The other axis. Suggest reads ONE transcript against the whole
                codebook; this reads chosen codes — or something not in the book
                at all — across as many transcripts as you pick. */}
            <button className="btn groundBtn" onClick={() => setFindOpen(true)}
              title="Search transcripts for a code, or for something you describe (asks before sending to OpenAI)">
              <Icon name="search" size={15} /> Find passages
            </button>
            <ClearSuggestions pid={suggestBy === "transcript" ? liveSuggestSel : null} />
            {/* two equal halves rather than the pill pair that sized to its own
                text and left a dead rail on the right; the label says GROUPING,
                which the bare pair read as filtering */}
            <div className="aByLabel" id="suggestByLabel">Group by</div>
            <div className="segmented aSuggestBy" role="group" aria-labelledby="suggestByLabel">
              <button className={"seg" + (suggestBy === "transcript" ? " on" : "")}
                aria-pressed={suggestBy === "transcript"}
                onClick={() => pickSuggestBy("transcript")}>Transcript</button>
              <button className={"seg" + (suggestBy === "code" ? " on" : "")}
                aria-pressed={suggestBy === "code"}
                onClick={() => pickSuggestBy("code")}>Code</button>
            </div>
            {suggestGroups.length === 0 ? (
              <div className="bSideNote">
                {suggestBy === "transcript"
                  ? "No transcripts yet. Import one to send it for suggestions."
                  : "No candidates yet. Run Suggest codes on a transcript; they land here and striped in the text."}
              </div>
            ) : (
              <>
                <div className={"nLens" + (liveSuggestSel === null ? " sel" : "")}
                  tabIndex={0} role="button" aria-pressed={liveSuggestSel === null}
                  onClick={() => setSuggestSel(null)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSuggestSel(null); } }}>
                  <span className="nName">All</span>
                  <span className="cnt">{candidates.length}</span>
                </div>
                {suggestGroups.map((g) => (
                  <div key={g.key} className={"nLens" + (liveSuggestSel === g.key ? " sel" : "") + (g.n === 0 ? " none" : "")}
                    tabIndex={0} role="button" aria-pressed={liveSuggestSel === g.key}
                    onClick={() => setSuggestSel(g.key)}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return; // the run button's keys are its own
                      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSuggestSel(g.key); }
                    }}>
                    {suggestBy === "code" && <span className="nDot" style={{ background: codebook[g.key]?.color ?? "#888" }} />}
                    <span className="nName">{g.key}</span>
                    {/* an em dash, not 0: the row is a launcher too, and "0 candidates"
                        reads as a result where "never run" is the actual state */}
                    <span className="cnt">{g.n || "—"}</span>
                    {suggestBy === "transcript" && (
                      <button className="rowRun" aria-label={`Suggest codes for ${g.key}, with OpenAI`}
                        title={hasCodes ? `Suggest codes for ${g.key}` : "Add a code first — suggestions apply your existing codes"}
                        disabled={!hasCodes}
                        onClick={(e) => { e.stopPropagation(); setSuggestFor(g.key); }}>
                        <Icon name="sparkle" size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </>
            )}
          </>
        )}
        </div>
      </div>

      <Resizer clamp={(w) => Math.max(sidebarFontSize * 14, Math.min(520, w))} onWidth={(w) => setUi({ browseLeftWidth: w })} />

      <div className="browse-right nicescroll" ref={(el) => { paneRef(el); rightRef.current = el; }}
        onScroll={(e) => { remembered.scroll[panel] = e.currentTarget.scrollTop; }}>
        {panel === "tail" ? (
          <TailQueue limit={tailLimit} />
        ) : panel === "decisions" ? (
          <DecisionsList />
        ) : panel === "observations" ? (
          hasNotices ? (
            <>
              {obsRev && (
                <div className="runFilter">
                  Showing the {shownNotices.length} mark{shownNotices.length === 1 ? "" : "s"} still here from the scan at{" "}
                  {new Date(obsRev.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.
                  {" "}<button className="nBtn" onClick={clearReviewRun}>Show all</button>
                </div>
              )}
              <NoticeList
                notices={shownNotices}
                groupBy={obsBy === "lens" ? "transcript" : "lens"}
                pidOrder={allPids}
                onlyUncoded={obsRev ? false : onlyUncoded}
                setOnlyUncoded={(v) => { clearReviewRun(); setOnlyUncoded(v); }}
              />
            </>
          ) : (
            <div className="empty">
              Nothing to review yet. Run <b>Scan for observations</b> on a transcript — the button
              on the left, or the sparkle on any transcript row — and its marks show up here.
              It points, you decide what becomes a code.
            </div>
          )
        ) : panel === "merge" ? (
          <MergeList proposals={liveProposals} codebook={codebook}
            onAccept={accept} onReject={reject} onFlip={toggleFlip} />
        ) : panel === "summary" ? (
          <SummaryList pids={allPids} summaries={summaries} onGenerate={setSumFor} />
        ) : panel === "ask" ? (
          <AskList answers={answers} question={askQ} setQuestion={setAskQ}
            onAsk={() => setAskOpen(true)} canAsk={!askWhy} why={askWhy} />
        ) : panel === "sections" ? (
          <SectionList onRun={setSectionsFor} />
        ) : panel === "contextualize" ? (
          <ContextList onRun={setContextFor} />
        ) : panel === "describe" ? (
          <DescribeList codebook={codebook} codes={shownDefCodes} stats={stats}
            sortBy={defSort} setSortBy={setDefSort} grouped={defScope === "all"}
            undefinedCodes={defGroups.undefined}
            onEditing={(c, on) => setEditingDef((prev) => (on ? c : prev === c ? null : prev))}
            picked={liveSel.length} total={defVisible.length}
            onClear={() => { setDefSel([]); setDefAnchor(null); }} />
        ) : (
          // resolved here, once, so the list below reads excerpts in the same
          // language the transcript and the codebook are showing
          <>
            {runRev && runCandidates && (
              <div className="runFilter">
                {runCandidates.length
                  ? <>Showing the {runCandidates.length} candidate coding{runCandidates.length === 1 ? "" : "s"} still
                    waiting from the run at {new Date(runRev.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.</>
                  : <>Every candidate coding from the run at{" "}
                    {new Date(runRev.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} is decided.</>}
                {" "}<button className="nBtn" onClick={clearReviewRun}>Show all</button>
              </div>
            )}
            {(!runCandidates || runCandidates.length > 0) && (
              <SuggestList candidates={runCandidates ?? shownCandidates} groupBy={suggestBy}
                transcripts={viewTranscripts(transcripts, lang)} codebook={codebook} pidOrder={allPids} />
            )}
          </>
        )}
      </div>
      {mergeOpen && <MergeModal onClose={() => setMergeOpen(false)} />}
      {describeOpen && <DescribeModal initial={shownDefCodes} onClose={() => setDescribeOpen(false)} />}
      {askOpen && <AskModal question={askQ.trim()} scope={askScope}
        onAsked={() => setAskQ("")} onClose={() => setAskOpen(false)} />}
      {findOpen && <FindModal onClose={() => setFindOpen(false)} />}
      {suggestFor !== null && <SuggestModal pid={suggestFor} choose
        onClose={() => setSuggestFor(null)} />}
      {sectionsFor !== null && <SectionsModal pid={sectionsFor} choose
        onClose={() => setSectionsFor(null)} />}
      {contextFor !== null && <ContextualizeModal pid={contextFor} choose
        onClose={() => setContextFor(null)} />}
      {scanFor !== null && <AiCheckModal pid={scanFor} choose
        onClose={() => setScanFor(null)} />}
      {sumFor !== null && <SummarizeModal pid={sumFor} choose
        onClose={() => setSumFor(null)} />}
    </div>
  );
}

// Where focus goes once a verdict took the row and its neighbours: the panel's
// first button that can TAKE focus (a disabled one refuses it silently — Find
// duplicates, once the last pair is merged), else the pane itself, the way
// BrowseView hands the caret to it.
function focusPanel() {
  const btn = [...document.querySelectorAll<HTMLButtonElement>(".mList button, .groundBtn")]
    .find((b) => !b.disabled);
  if (btn) { btn.focus(); return; }
  const pane = document.querySelector<HTMLElement>(".browse-right");
  if (!pane) return;
  pane.tabIndex = -1;
  pane.focus();
}

// The merge proposals, each a pair the AI thinks is one concept. Accept runs the
// undoable mergeCode; the swap flips which code survives before you commit.
export function MergeList({ proposals, codebook, onAccept, onReject, onFlip }: {
  proposals: State["mergeProposals"];
  codebook: State["codebook"];
  onAccept: (p: State["mergeProposals"][number]) => void;
  onReject: (p: MergeProposal) => void;
  onFlip: (p: MergeProposal) => void;
}) {
  if (!proposals.length) {
    return (
      <div className="empty">
        No merge proposals. Run <b>Find duplicates</b> on the left, and any near-duplicate
        code pairs will show up here for you to merge or reject.
      </div>
    );
  }
  const swatch = (code: string) => (
    <span className="mSw" style={{ background: codebook[code]?.color || "#999" }} />
  );
  const aside = (code: string) => codebook[code]?.parked && <span className="mTier">set aside</span>;
  return (
    <div className="mList">
      {proposals.map((p) => {
        const from = p.flipped ? p.into : p.from, into = p.flipped ? p.from : p.into;
        return (
          <div key={`${p.from}|${p.into}`} className="mProp">
            <div className="mPair">
              <span className="mCode mDrop">{swatch(from)}{from}</span>{aside(from)}
              <button className="mSwap" onClick={() => onFlip(p)} aria-label="Swap which code is kept"
                title="Swap which code is kept"><Icon name="arrows-exchange" size={16} /></button>
              <span className="mCode mKeep">{swatch(into)}{into}<span className="mKeepTag">kept</span></span>{aside(into)}
              {/* the confident tier is the unmarked default; only the softer one is labelled */}
              {p.tier === "overlap" && <span className="mTier">worth considering</span>}
            </div>
            <Provenance model={p.model} at={p.at} />
            {p.rationale && <div className="mWhy">{p.rationale}</div>}
            {/* said, not blocked: Swap keeps the other one */}
            {codebook[into]?.parked && !codebook[from]?.parked && (
              <div className="mWhy"><span className="defStale">“{into}” is set aside. Merging brings it back into the working codebook.</span></div>
            )}
            {/* refocus first: the verdict unmounts this card under the keyboard */}
            <div className="mActs">
              <button className="nBtn pri" aria-label={`Merge “${from}” into “${into}”`}
                onClick={(e) => { refocusNeighbour(e.currentTarget, ".mProp", ".mActs button"); onAccept(p); }}>Merge</button>
              <button className="nBtn" aria-label={`Reject: merge “${from}” into “${into}”`}
                onClick={(e) => { refocusNeighbour(e.currentTarget, ".mProp", ".mActs button"); onReject(p); }}>Reject</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// The codebook's definitions as they stand, and the review desk for Draft
// definitions: a run's drafts wait here under their codes until you accept,
// edit or reject each one (DraftProposal). Also where you see which codes still
// have no definition.
function DescribeList({ codebook, codes, stats, sortBy, setSortBy, grouped, undefinedCodes,
  onEditing, picked, total, onClear }: {
  codebook: State["codebook"];
  codes: string[];                       // already filtered by the sidebar and sorted
  stats: Record<string, CodeStat>;
  sortBy: SortBy;
  setSortBy: (s: SortBy) => void;
  grouped: boolean;                      // scope "all" hoists the undefined codes — say so
  undefinedCodes: string[];              // which side of the split each code falls on
  // (code, open). Only the row that CLAIMED the flag may clear it: every DefLine
  // reports false as it unmounts, and the rows being filtered away unmount in the
  // same commit as the one we are trying to keep.
  onEditing: (code: string, on: boolean) => void;
  picked: number;                        // codes picked in the sidebar, 0 = whole scope
  total: number;                         // codes the scope holds
  onClear: () => void;
}) {
  // D8: Accept all over the drafts shown, except one open in its editor (what
  // is typed there is the researcher's, and the bulk verdict would take the
  // stored draft over it and close the editor); flagged are those that
  // overwrite a definition you wrote, or one that changed since the draft was made
  const [inEdit, setInEdit] = useState<ReadonlySet<string>>(new Set());
  const editDraft = (c: string, on: boolean) => setInEdit((s) => {
    const n = new Set(s); if (on) n.add(c); else n.delete(c); return n;
  });
  const waiting = codes.filter((c) => draftWaiting(codebook[c]) && !inEdit.has(c));
  const defFlags = draftFlags(codebook, waiting);
  const [askAll, setAskAll] = useState<HTMLElement | null>(null);
  if (!Object.keys(codebook).length) {
    return (
      <div className="empty">
        No codes yet. Once you've coded, run <b>Draft definitions</b> on the left and the AI
        drafts a definition for each code from its excerpts. Each draft waits under its code
        for you to accept, edit or reject; your codebook changes only when you accept one.
      </div>
    );
  }
  const acceptAllDefs = (from: HTMLElement, except?: Set<string>) => {
    const n = useStore.getState().acceptDefDrafts(waiting.filter((c) => !except?.has(c)));
    const left = codes.filter((c) => draftWaiting(useStore.getState().codebook[c])).length;
    announce(`${n} definition${n === 1 ? "" : "s"} accepted` + (left ? `; ${left} left to review one by one` : ""));
    requestAnimationFrame(() => { if (!from.isConnected) document.querySelector<HTMLElement>(".descListBar button")?.focus(); });
  };
  return (
    <>
      <div className="bOptions nOpts descListBar">
        {/* descSortLabel, not aByLabel: that one carries margins for a STACKED
            label and sat off-centre from the pills beside it */}
        <span className="descSortLabel" id="defSortLabel">Sort</span>
        <div className="segmented sortseg" role="group" aria-labelledby="defSortLabel">
          {SORTS.map((s) => (
            <button key={s.id} className={"seg" + (sortBy === s.id ? " on" : "")}
              aria-pressed={sortBy === s.id} onClick={() => setSortBy(s.id)}>{s.label}</button>
          ))}
        </div>
        {picked > 0 ? (
          <span className="nCount">
            {picked} of {total} codes
            <button className="defClear" onClick={onClear}>Clear</button>
          </span>
        ) : (
          <span className="nCount">{codes.length} code{codes.length === 1 ? "" : "s"}</span>
        )}
        {waiting.length > 0 && (
          <button className="nBtn" style={{ marginLeft: "auto" }}
            title="Accept every draft shown here as written — one Ctrl+Z takes it back"
            onClick={(e) => {
              const btn = e.currentTarget;
              if (defFlags.length) setAskAll(btn); else acceptAllDefs(btn);
            }}>Accept all {waiting.length}</button>
        )}
      </div>
      {askAll && defFlags.length > 0 && <BulkConfirm verb="Accept" where="this list" total={waiting.length}
        flags={defFlags.map(({ c, why }) => ({ key: c, where: c, why,
          change: <>Replaces “{codebook[c].def}” with “{codebook[c].defDraft!.text}”</> }))}
        lede={<>{defFlags.length === 1 ? "One of these replaces" : `${defFlags.length} of these replace`} a
          definition you wrote, or one that changed since the draft was made.</>}
        onAll={() => { setAskAll(null); acceptAllDefs(askAll); }}
        onExcept={() => { setAskAll(null); acceptAllDefs(askAll, new Set(defFlags.map((f) => f.c))); }}
        onCancel={() => { setAskAll(null); announce("Nothing accepted"); requestAnimationFrame(() => askAll.focus()); }} />}
      {codes.length === 0 ? (
        <div className="empty">No codes here. Widen the <b>Show</b> filter on the left.</div>
      ) : (
        <div className="mList">
          {codes.map((c, i) => {
            // Under scope "all" the list is hoisted undefined-first, which read as
            // a broken A-Z sort with nothing to explain it. Print the same two
            // headings the sidebar uses, at the point the list crosses over.
            const undef = undefinedCodes.includes(c);
            const head = grouped && (i === 0 || undefinedCodes.includes(codes[i - 1]) !== undef)
              ? (undef ? "No definition yet" : "Has a definition") : null;
            return (
              <div key={c} className="descGroupItem">
                {head && <div className="nGrp descListGrp">{head}</div>}
                <div className="descRow">
                  <div className="descHead">
                    <span className="descName">
                      <span className="mSw" style={{ background: codebook[c].color }} />
                      <b>{c}</b>
                    </span>
                    {/* the same evidence counts the draft picker shows */}
                    <span className="cnt" title={`${stats[c]?.segs ?? 0} excerpt${stats[c]?.segs === 1 ? "" : "s"} in ${stats[c]?.pids ?? 0} transcript${stats[c]?.pids === 1 ? "" : "s"}`}>
                      {stats[c]?.segs ?? 0}·{stats[c]?.pids ?? 0}
                    </span>
                  </div>
                  {/* this panel has no excerpt list of its own, so the definition line
                      carries a disclosure for a few of the code's quotes */}
                  <DefLine code={c} excerpts
                    onEditing={(on) => onEditing(c, on)} />
                  {draftWaiting(codebook[c]) && (
                    <DraftProposal code={c} draft={codebook[c].defDraft!} current={codebook[c].def}
                      color={codebook[c].color} onEditing={(on) => { onEditing(c, on); editDraft(c, on); }} />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

/** The drafts Accept all must ask about: one that replaces a definition the
    researcher wrote, or one drafted against a definition that has changed
    since — cleared included, which the card itself already calls out of date. */
export function draftFlags(codebook: State["codebook"], waiting: string[]): { c: string; why: string }[] {
  return waiting.flatMap((c) => {
    const e = codebook[c], d = e.defDraft!;
    if (e.def !== d.prev) return [{ c, why: e.def.trim() ? "your definition changed since this was drafted."
      : "your definition was cleared since this was drafted." }];
    if (e.def.trim() && !e.defAi) return [{ c, why: "it replaces a definition you wrote." }];
    return [];
  });
}

// One AI-drafted definition waiting on its code (decision D1). The codebook,
// the map and every other surface keep showing the CURRENT definition; this card
// is the only place the draft appears, with what it would replace beside it, so
// the verdict is made with both in view. Each verdict is one undo step and one
// Decisions row (see acceptDefDraft / rejectDefDraft).
function DraftProposal({ code, draft, current, color, onEditing }: {
  code: string; draft: DefDraft; current: string; color: string;
  onEditing: (on: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  // a card that goes (filtered away, decided elsewhere) while its editor is
  // open is no longer being edited
  const onEditingNow = useRef(onEditing);
  useEffect(() => { onEditingNow.current = onEditing; });
  useEffect(() => { if (editing) return () => onEditingNow.current(false); }, [editing]);
  // drafted against a definition you have since changed: still acceptable,
  // but it answers an older question, and that has to be visible in words
  const stale = current !== draft.prev;
  // before the verdict, while this card is still in the document; from the button
  // pressed, so Reject moves on to the next Reject and never to an Accept
  const next = (from: HTMLElement | null) => from && refocusNeighbour(from, ".defDraft", ".nActs button", ".bSideHead");
  const quit = () => {
    setEditing(false); onEditing(false);
    requestAnimationFrame(() => editRef.current?.focus());
  };
  return (
    <div ref={cardRef} className="nInst defDraft" style={{ "--lens-c": color } as CSSProperties}
      role="group" aria-label={`Draft definition for “${code}”`}>
      <div className="nFoot defDraftHead">
        <Provenance model={draft.model || draft.modelName} at={draft.at} />
        {stale && <span className="defStale">Out of date: your definition changed after this was drafted</span>}
      </div>
      {editing ? (
        // the same editor the definition line uses; what you save is yours,
        // unless it is the draft word for word
        <DefEditor initial={draft.text} label={`Edit the draft for “${code}”, then accept it`}
          saveLabel="Accept" onCancel={quit}
          onSave={(t) => {
            if (!t) { announce("Write a definition, or Cancel to keep the draft waiting."); return; }
            next(cardRef.current);
            setEditing(false); onEditing(false);
            useStore.getState().acceptDefDraft(code, t);
          }} />
      ) : (
        <>
          <div className="nLine">{draft.text}</div>
          {/* the code's own line above already says "No definition yet" */}
          {current && <div className="nWhy">Replaces your definition: “{current}”</div>}
          <div className="nFoot">
            <span className="nActs">
              <button className="nBtn pri" aria-label={`Accept the draft for “${code}”`}
                onClick={(e) => { next(e.currentTarget); useStore.getState().acceptDefDraft(code); }}>Accept</button>
              <button className="nBtn" ref={editRef} aria-label={`Edit, then accept the draft for “${code}”`}
                onClick={() => { setEditing(true); onEditing(true); }}>Edit, then accept</button>
              <button className="nBtn" aria-label={`Reject the draft for “${code}”`}
                onClick={(e) => { next(e.currentTarget); useStore.getState().rejectDefDraft(code); }}>Reject</button>
            </span>
          </div>
        </>
      )}
    </div>
  );
}

// The way out of a run you didn't want. Rejecting candidates one at a time is
// the same work twice over, and a rejected pile is dead weight nobody revisits.
// Scoped to the transcript picked on the left when there is one, because "here"
// has to name something; otherwise the whole project.
function ClearSuggestions({ pid }: { pid: string | null }) {
  const segments = useStore((s) => s.segments);
  const fs = useStore((s) => s.ui.sidebarFontSize);
  const [open, setOpen] = useState(false);
  const [armed, setArmed] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  useDismiss(ref, () => { setOpen(false); setArmed(false); });
  useMenuToggleFocus(open, menuRef, btnRef);
  const arrows = useMenuArrows(menuRef);
  const n = (status: string, p: string | null) =>
    segments.filter((x) => x.status === status && (!p || x.pid === p)).length;
  const run = (status: Segment["status"], p: string | null) => {
    useStore.getState().deleteSegmentsBy({ pid: p ?? undefined, status });
    setOpen(false); setArmed(false);
  };
  const total = n("candidate", null) + n("rejected", null);
  if (!total && !n("accepted", null)) return null;
  const item = (label: string, count: number, onClick: () => void, danger = false) => (
    <button role="menuitem" className={danger ? "danger" : ""} disabled={!count} onClick={onClick}>
      <Icon name="trash" size={fs} /> {label}
      {<span className="ctxcount">{count}</span>}
    </button>
  );
  return (
    // full-width, or the groundBtn inside resolves its 100% against a shrink-wrapped anchor
    <div className="settings-wrap clearSugWrap" ref={ref}>
      <button className="btn groundBtn clearSug" aria-haspopup="menu" aria-expanded={open} ref={btnRef}
        onClick={() => { setOpen((v) => !v); setArmed(false); }}>
        <Icon name="trash" size={14} /> Clear codings
      </button>
      {open && (
        <div className="ctxmenu" role="menu" aria-label="Clear codings" ref={menuRef}
          onKeyDown={arrows} style={{ fontSize: fs }}>
          <div className="ctxhead">{pid ? `In ${pid}, or everywhere` : "Across every transcript"}</div>
          {pid && item(`Rejected in ${pid}`, n("rejected", pid), () => run("rejected", pid))}
          {item("All rejected codings", n("rejected", null), () => run("rejected", null))}
          {pid && item(`Candidates in ${pid}`, n("candidate", pid), () => run("candidate", pid))}
          {item("All candidate codings", n("candidate", null), () => run("candidate", null))}
          <div className="ctxdiv" />
          {/* accepted coding is the researcher's analysis, not the AI's leftovers:
              it sits behind a second click, under a rule the rest of the menu
              doesn't need */}
          {!armed ? (
            <button role="menuitem" className="danger" disabled={!n("accepted", pid)}
              onClick={() => setArmed(true)}>
              <Icon name="trash" size={fs} /> {pid ? `Accepted in ${pid}` : "All accepted codings"}
              <span className="ctxcount">{n("accepted", pid)}</span>
            </button>
          ) : (
            <div className="ctxform">
              <div className="ctxnote">
                Delete <b>{n("accepted", pid)}</b> accepted coding{n("accepted", pid) === 1 ? "" : "s"}
                {pid ? <> in <b>{pid}</b></> : " across every transcript"}? That is your analysis,
                not the AI's leftovers. <b>Ctrl+Z</b> puts it back.
              </div>
              <div className="ctxrow">
                <button className="btn danger" autoFocus onClick={() => run("accepted", pid)}>Delete</button>
                <button className="btn" onClick={() => setArmed(false)}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// The AI's candidate codings (status "candidate"), grouped by transcript OR by
// code (the sidebar picks which) — a worklist mirror of what's striped in the
// transcript. Accept/Reject use the same setStatus the segment popover does, so a
// verdict here or there is the same verdict. Candidates come pre-filtered.
function SuggestList({ candidates, groupBy, transcripts, codebook, pidOrder }: {
  candidates: Segment[];
  groupBy: "transcript" | "code";
  transcripts: Record<string, { lines: { id: number; speaker: string; text: string }[] }>;
  codebook: State["codebook"];
  pidOrder: string[];
}) {
  const setStatus = useStore((s) => s.setStatus);
  const jumpTo = useStore((s) => s.jumpTo);
  // Find's candidates wait in this same list; each says it came from Find
  const aiLog = useStore((st) => st.aiLog);
  const findRuns = useMemo(() => new Set(aiLog.flatMap((c) => (c.task === "find" && c.runId ? [c.runId] : []))), [aiLog]);
  const [askAll, setAskAll] = useState<{ pid: string; btn: HTMLElement } | null>(null);
  // The pane that scrolls is the view's, not this list's: the Virtualizer has to
  // listen to it, and it is only an ancestor, so it is found once mounted.
  const scrollRef = useRef<HTMLElement | null>(null);
  const boxRef = useCallback((el: HTMLDivElement | null) => {
    scrollRef.current = el?.closest<HTMLElement>(".browse-right") ?? null;
  }, []);
  // One flat list of group heads and cards, built in one pass. A whole study's
  // run is thousands of candidates, and every one used to be a mounted card
  // (6,000 cards and 18,000 buttons), rebuilt on every verdict; the
  // Virtualizer below mounts only the ones near the viewport.
  // Corpus order keeps candidates visible even when their transcript's tab is closed.
  const { rows, by } = useMemo(() => {
    const by = new Map<string, Segment[]>();
    for (const c of candidates) {
      const k = groupBy === "transcript" ? c.pid : c.code;
      const b = by.get(k); b ? b.push(c) : by.set(k, [c]);
    }
    const groups = groupBy === "transcript" ? pidOrder.filter((pid) => by.has(pid)) : [...by.keys()].sort();
    const rows = groups.flatMap((g, i) => [
      { kind: "head" as const, key: `h:${g}`, g, first: i === 0 },
      ...by.get(g)!.map((s) => ({ kind: "row" as const, key: `s:${s.sid}`, s })),
    ]);
    return { rows, by };
  }, [candidates, groupBy, pidOrder]);
  const inGroup = (g: string) => by.get(g) ?? [];

  // Back to the row it was parked on, once on mount; parked again on the way
  // out (the cleanup's last run has the list as it was left), not per scroll.
  const vref = useRef<VirtualizerHandle>(null);
  useLayoutEffect(() => { unpark(vref.current, rows, remembered.suggestAt); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- mount only
  const [born] = useState(projectGeneration);
  useLayoutEffect(() => parkOnLeave(vref.current, rows, (at) => { remembered.suggestAt = at; }, born), [rows, born]);

  // The row that holds focus (a card, or a group head's Accept all) stays
  // mounted when it scrolls out of view: the Virtualizer would otherwise
  // unmount it and take the caret to <body>.
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const keepMounted = useMemo(() => {
    const i = focusKey === null ? -1 : rows.findIndex((r) => r.key === focusKey);
    return i < 0 ? undefined : [i];
  }, [rows, focusKey]);
  const holdFocus = (key: string) => ({
    onFocus: () => setFocusKey(key),
    onBlur: (e: FocusEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget)) setFocusKey((k) => (k === key ? null : k));
    },
  });
  // A verdict hands focus on by identity in `rows`, not in the DOM: virtua's
  // buffer is pixels, so with tall excerpts the neighbour may not be mounted.
  // Making it the focus key mounts it in the very commit that drops the
  // judged card; the button whose text is `label` there, else its first.
  const handoff = useRef<{ key: string | null; label: string } | null>(null);
  const handTo = (key: string | null, label: string) => { handoff.current = { key, label }; setFocusKey(key); };
  // the same button on the next candidate, else the previous
  const verdict = (s: Segment, btn: HTMLElement, status: "accepted" | "rejected") => {
    const at = rows.findIndex((r) => r.key === `s:${s.sid}`);
    let next: string | null = null;
    for (let i = at + 1; i < rows.length && next === null; i++) if (rows[i].kind === "row") next = rows[i].key;
    for (let i = at - 1; i >= 0 && next === null; i--) if (rows[i].kind === "row") next = rows[i].key;
    handTo(next, btn.textContent ?? "");
    setStatus(s.sid, status);
  };
  useLayoutEffect(() => {
    const h = handoff.current;
    if (!h) return;
    handoff.current = null;
    if (document.activeElement !== document.body) return; // the user already moved on
    // still inside the review list when the neighbour can't be had, and never a
    // disabled button; focusPanel only once the list itself is gone
    const card = h.key === null ? null
      : scrollRef.current?.querySelector(`[data-key="${CSS.escape(h.key)}"]`);
    const btns = [...(card?.querySelectorAll<HTMLButtonElement>("button") ?? [])].filter((b) => !b.disabled);
    const target = btns.find((b) => b.textContent === h.label) ?? btns[0]
      ?? scrollRef.current?.querySelector<HTMLButtonElement>(".mList button:not(:disabled)");
    if (!target) { focusPanel(); return; }
    // virtua keeps a just-mounted row `visibility: hidden` until it is measured,
    // and a hidden button refuses focus: try again for a few frames
    let tries = 4;
    const give = () => {
      if (document.activeElement !== document.body) return; // taken meanwhile, or done
      target.focus();
      if (document.activeElement !== target && --tries > 0) requestAnimationFrame(give);
    };
    give();
  }, [rows]);

  if (!candidates.length) {
    return (
      <div className="empty">
        No candidate codings here. Run <b>Suggest codes</b> on a transcript — the button on the
        left, or the sparkle on any transcript row — and the AI's proposals (existing codes applied
        to line ranges) show up here to accept or reject.
      </div>
    );
  }
  // `transcripts` arrives already resolved to the reading language (see the
  // call site) — this component never learns a translation exists
  const excerptFor = (s: Segment) => {
    const t = transcripts[s.pid];
    return t ? segExcerpt(s, linesIn(t.lines, s.start, s.end)) : null;
  };
  const row = (s: Segment, key: string) => {
    const range = `${s.start}${s.end !== s.start ? `-${s.end}` : ""}`;
    const ex = excerptFor(s); // once per row: it slices the transcript's lines
    return (
      <div key={key} className="nInst" data-key={key} style={{ "--lens-c": codebook[s.code]?.color ?? "#888" } as CSSProperties}
        {...holdFocus(key)}>
        <div className="mPair" style={{ marginBottom: 4 }}>
          <span className="mCode"><span className="mSw" style={{ background: codebook[s.code]?.color || "#999" }} />{s.code}</span>
          {codebook[s.code]?.parked && <span className="mTier">set aside</span>}
          <span className="nRef">{s.runId && findRuns.has(s.runId) ? `Find · ${s.proposedBy}` : s.proposedBy}</span>
        </div>
        <div className="nLine">{ex?.excerpt || "(excerpt unavailable)"}</div>
        <div className="nFoot">
          {/* the speaker as a field, like the Codebook: without it a line the
              interviewer dominated read as the participant's words */}
          <span className="nRef"><span className="refspk">{ex?.speaker}</span>{s.pid}:{range}</span>
          <span className="nActs">
            <button className="nBtn pri" aria-label={`Accept: ${s.code} at ${s.pid}:${range}`}
              onClick={(e) => verdict(s, e.currentTarget, "accepted")}>Accept</button>
            <button className="nBtn" aria-label={`Reject: ${s.code} at ${s.pid}:${range}`}
              onClick={(e) => verdict(s, e.currentTarget, "rejected")}>Reject</button>
            <button className="nBtn" aria-label={`Open ${s.pid}:${range}`} onClick={() => jumpTo(s.pid, s.start)}>Open</button>
          </span>
        </div>
      </div>
    );
  };
  // D8: a candidate is flagged when its span takes in speech by a speaker who
  // reads as the interviewer (guessQuiet) — coding the question, not the answer
  const quietIn = (s: Segment) => {
    const lines = transcripts[s.pid]?.lines ?? [];
    const quiet = new Set(guessQuiet([...new Set(lines.map((l) => l.speaker.trim()))]));
    return lines.find((l) => l.id >= s.start && l.id <= s.end && quiet.has(l.speaker.trim()))?.speaker.trim();
  };
  const bulkFlags = askAll ? inGroup(askAll.pid).flatMap((s) => {
    const who = quietIn(s);
    return who ? [{ key: String(s.sid), where: `${s.pid}:${s.start}${s.end !== s.start ? `-${s.end}` : ""}`,
      change: (() => {
        const ex = excerptFor(s)?.excerpt ?? "";
        return ex ? <>Codes “{ex.length > 120 ? ex.slice(0, 120) + "…" : ex}” as <b>{s.code}</b></>
          : <>Codes these lines as <b>{s.code}</b></>;
      })(),
      why: `the span takes in ${who}'s speech.` }] : [];
  }) : [];
  const acceptAll = (pid: string, except?: Set<string>) => {
    // the first row left when this group stays (not its Accept all, where a
    // second Enter would be a second bulk verdict); else the next
    // transcript's Accept all, else the previous one's
    if (except) {
      const first = inGroup(pid).find((s) => except.has(String(s.sid)));
      handTo(first ? `s:${first.sid}` : null, "Accept");
    } else {
      const at = rows.findIndex((r) => r.key === `h:${pid}`);
      const heads = (from: number, step: number) => {
        for (let i = from; i >= 0 && i < rows.length; i += step) if (rows[i].kind === "head") return rows[i].key;
        return null;
      };
      handTo(heads(at + 1, 1) ?? heads(at - 1, -1), "");
    }
    const sids = inGroup(pid).filter((s) => !except?.has(String(s.sid))).map((s) => s.sid);
    const n = useStore.getState().acceptCandidates(sids);
    const left = useStore.getState().segments.filter((x) => x.pid === pid && x.status === "candidate").length;
    announce(`${n} accepted in ${pid}` + (left ? `; ${left} left to review one by one` : ""));
  };
  return (
    <div className="mList" ref={boxRef}>
      {askAll && bulkFlags.length > 0 && <BulkConfirm verb="Accept" where={askAll.pid}
        total={inGroup(askAll.pid).length} flags={bulkFlags}
        lede={<>{bulkFlags.length === 1 ? "One of these takes" : `${bulkFlags.length} of these take`} in
          speech by someone who reads as the interviewer. Check that the code belongs on it.</>}
        onAll={() => { setAskAll(null); acceptAll(askAll.pid); }}
        onExcept={() => { setAskAll(null); acceptAll(askAll.pid, new Set(bulkFlags.map((f) => f.key))); }}
        onCancel={() => { setAskAll(null); announce("Nothing accepted"); requestAnimationFrame(() => askAll.btn.focus()); }} />}
      <Virtualizer ref={vref} data={rows} scrollRef={scrollRef} keepMounted={keepMounted}>
        {(r) => r.kind === "head"
          ? (
            // flat, so the head carries the group's spacing itself (see .vHead)
            <div key={r.key} data-key={r.key} className={"nGrp vHead" + (r.first ? " first" : "")} {...holdFocus(r.key)}>
              {groupBy === "code" && <span className="mSw" style={{ background: codebook[r.g]?.color || "#999", marginRight: 6 }} />}
              {r.g}
              {/* D8: per named transcript only — "I read that one and it was
                  right" is a thing you can say about one session */}
              {groupBy === "transcript" && (
                <button className="nBtn" style={{ marginLeft: "auto" }}
                  title={`Accept every candidate coding in ${r.g} — one Ctrl+Z takes it back`}
                  onClick={(e) => {
                    const btn = e.currentTarget;
                    if (inGroup(r.g).some((s) => quietIn(s))) setAskAll({ pid: r.g, btn });
                    else acceptAll(r.g);
                  }}>
                  Accept all {inGroup(r.g).length}
                </button>
              )}
            </div>
          )
          : row(r.s, r.key)}
      </Virtualizer>
    </div>
  );
}

// What each session's summary says, at a glance — the full text lives (and is
// edited) in the Summary tab; "open" lands there on that transcript.
function SummaryList({ pids, summaries, onGenerate }: {
  pids: string[]; summaries: Record<string, string>; onGenerate: (pid: string) => void;
}) {
  if (!pids.length) {
    return <div className="empty">No transcripts loaded yet — import one and its session can be summarized here.</div>;
  }
  return (
    <div className="mList">
      {pids.map((p) => {
        const text = summaries[p]?.trim() ?? "";
        return (
          <div key={p} className="nInst sumSnip">
            <div className="nGrp">{p}</div>
            {text
              ? <div className="nLine sumSnipText">{text}</div>
              : <div className="nLine"><em>No summary yet — write one in the Summary tab, or draft it with AI.</em></div>}
            <div className="nFoot">
              <span className="nActs">
                {/* it spends an API call, so it carries the app's AI mark */}
                <button className="nBtn pri" onClick={() => onGenerate(p)}>
                  <Icon name="sparkle" size={12} />{text ? "Regenerate" : "Generate"}
                </button>
                <button className="nBtn" onClick={() => openSummary(p)}>Open</button>
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// the quoted span highlighted inside its full line, in the lens color
function lineWithQuote(text: string, quote: string, color: string): ReactNode {
  const at = text.indexOf(quote);
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <span className="nHl" style={{ "--lens-c": color } as CSSProperties}>{quote}</span>
      {text.slice(at + quote.length)}
    </>
  );
}

// The instances the sidebar's slice let through, grouped by the axis the sidebar
// ISN'T slicing by (pick a lens, read it across transcripts; pick a transcript,
// read it across lenses). The staging area for the move from observation to code:
// "code…" writes a segment for the instance's LINE (your unit of analysis),
// authored by you — the AI pointed, you named it. Coded instances stay visible with
// a badge (hiding them would misreport what the AI found); the Only-uncoded filter
// is what turns the list into a worklist.
function NoticeList({ notices, groupBy, pidOrder, onlyUncoded, setOnlyUncoded }: {
  notices: Notice[];
  groupBy: "transcript" | "lens";
  pidOrder: string[];
  onlyUncoded: boolean;
  setOnlyUncoded: (v: boolean) => void;
}) {
  const jumpTo = useStore((s) => s.jumpTo);
  const lang = useStore((s) => s.ui.lang);
  const [coding, setCoding] = useState<string | null>(null); // "pid:id:quote" of the open combobox
  // a transcription error is never "coded": it stays in the list until it is
  // fixed or dismissed, and is counted apart so the two numbers add up to the list
  const repair = (n: Notice) => n.lens === "transcription";
  const shown = onlyUncoded ? notices.filter((n) => !n.codedAs) : notices;
  const errors = notices.filter(repair).length;
  const uncoded = notices.filter((n) => !n.codedAs && !repair(n)).length;

  // the box unmounts under the caret: back to its own row, or on to the next
  // when the coding takes this one off the list
  const leaveBox = (rowGoes: boolean) => {
    const box = document.activeElement;
    if (box instanceof HTMLElement && box.closest(".nCode"))
      (rowGoes ? refocusNeighbour : focusGroupRow)(box, ".nInst", ".nActs button");
    setCoding(null);
  };
  const codeInstance = (n: Notice, code: string) => {
    const st = useStore.getState();
    leaveBox(onlyUncoded);
    st.pushUndo();
    st.addSegment(n.pid, n.id, n.id, code);
    announce(`Coded ${n.pid}:${n.id} as ${code}`);
  };

  // group headers: transcripts in tab order, lenses in the order the scan lists them
  const groups = (groupBy === "transcript"
    ? pidOrder
    : LENSES.map((l) => l.id)
  ).filter((k) => shown.some((n) => (groupBy === "transcript" ? n.pid : n.lens) === k));

  return (
    <>
      <div className="bOptions nOpts descListBar">
        <div className="segmented sortseg" role="group" aria-label="Which instances are shown">
          <button className={"seg" + (onlyUncoded ? " on" : "")} aria-pressed={onlyUncoded}
            onClick={() => setOnlyUncoded(true)}>Only uncoded</button>
          <button className={"seg" + (!onlyUncoded ? " on" : "")} aria-pressed={!onlyUncoded}
            onClick={() => setOnlyUncoded(false)}>All</button>
        </div>
        <span className="nCount">{notices.length} instance{notices.length === 1 ? "" : "s"} · {uncoded} uncoded
          {errors > 0 && ` · ${errors} transcription error${errors === 1 ? "" : "s"}`}</span>
      </div>
      {shown.length === 0 && (
        <div className="empty">
          {notices.length === 0
            ? "Nothing here yet — scan a transcript with the lens you're after ticked."
            : "No uncoded instances left here — you've been through everything the AI found."}
        </div>
      )}
      {groups.map((g) => (
        <div key={g} className="bGroup">
          <div className="nGrp">
            {groupBy === "lens" && <span className="nDot" style={{ background: lensOf(g)?.color ?? "#888", marginRight: 6 }} />}
            {groupBy === "lens" ? lensOf(g)?.label ?? g : g}
          </div>
          {shown.filter((n) => (groupBy === "transcript" ? n.pid : n.lens) === g).map((n) => {
            const key = `${n.pid}:${n.id}:${n.lens}:${n.quote}`;
            // colour comes from the instance's OWN lens: a group can hold several
            // (grouped by transcript) and one shared colour would misattribute them
            const c = lensOf(n.lens)?.color ?? "#888";
            return (
              <div key={key} className="nInst" style={{ "--lens-c": c } as CSSProperties}>
                <div className="nLine">{lineWithQuote(n.text, n.quote, c)}</div>
                <div className="nWhy">{n.reason}</div>
                {n.fix !== undefined && <div className="nWhy">“{n.quote}” → <b>{n.fix}</b></div>}
                <Provenance model={n.model} at={n.at} />
                {coding === key ? (
                  <div className="nCode">
                    <CodeCombobox autoFocus placeholder="Code this line…"
                      onPick={(c) => codeInstance(n, c)} onClose={() => leaveBox(false)} />
                  </div>
                ) : (
                  <div className="nFoot">
                    <span className="nRef">{n.pid}:{n.id} · {n.speaker}
                      {groupBy === "transcript" && ` · ${lensOf(n.lens)?.label ?? n.lens}`}</span>
                    {n.codedAs && <span className="nCoded">coded · {n.codedAs}</span>}
                    <span className="nActs">
                      {/* no sparkle: you pick the code, this spends nothing.
                          A misheard word is repaired, not coded. The names
                          carry the row: a list of identical "Dismiss" buttons
                          says nothing to someone moving by buttons alone. */}
                      {!n.codedAs && !repair(n) && <button className="nBtn pri"
                        aria-label={`Code: “${n.quote}” at ${n.pid}:${n.id}`}
                        onClick={() => setCoding(key)}>Code</button>}
                      {n.fix !== undefined && <button className="nBtn pri"
                        aria-label={`Apply fix: “${n.fix}” at ${n.pid}:${n.id}`}
                        onClick={(e) => {
                          refocusNeighbour(e.currentTarget, ".nInst", ".nActs button");
                          // the mark popover's own action, and its words
                          const done = useStore.getState().applyFix(n.pid, n.id, n.quote, n.fix!, lang);
                          announce(done ? `Fixed: “${n.quote}” is now “${n.fix}”`
                            : `Could not apply: “${n.quote}” is no longer in this line`);
                        }}>Apply fix</button>}
                      <button className="nBtn" aria-label={`Reject: “${n.quote}” at ${n.pid}:${n.id}`}
                        title={repair(n) ? "Not an error: it won't come back on a re-scan, and Ctrl+Z takes it back"
                          : "Reject this observation: it won't come back on a re-scan, and Ctrl+Z takes it back"}
                        onClick={(e) => {
                          // the row unmounts under the keyboard, and the store
                          // says nothing: move on, and say what happened
                          refocusNeighbour(e.currentTarget, ".nInst", ".nActs button");
                          useStore.getState().rejectMark(n.pid, n.id, n.lens, n.quote);
                          announce(`${repair(n) ? "Transcription error" : "Observation"} at ${n.pid}:${n.id} rejected`);
                        }}>Reject</button>
                      <button className="nBtn" aria-label={`Open ${n.pid}:${n.id}`}
                        onClick={() => jumpTo(n.pid, n.id)}>Open</button>
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

// ── Sections (F7) ──────────────────────────────────────────────────────────
// The corpus-wide half of section review. The per-line verdict lives in the
// transcript, where the lines around a boundary are visible and a verdict can
// actually be judged; this is where you see how much is waiting, run the next
// transcript, and — once you trust a run — take the whole thing in one gesture.

/** the left rail: launch, and one row per transcript with what it is carrying */
function SectionsSide({ onRun }: { onRun: (pid: string) => void }) {
  const stretches = useStore((s) => s.stretches);
  const transcripts = useStore((s) => s.transcripts);
  const tabs = useStore((s) => s.tabs);
  const pids = [...tabs, ...Object.keys(transcripts).filter((p) => !tabs.includes(p))]
    .filter((p) => transcripts[p]);
  const n = (pid: string, status?: string) =>
    stretches.filter((x) => x.pid === pid && (status ? x.status === status : isEvidence(x))).length;
  return (
    <>
      {/* Two ways in, one modal — the same shape Suggest uses: the button works
          in every state, a row's sparkle just opens it on that transcript. */}
      <button className="btn groundBtn" onClick={() => onRun("")}
        title="Pick a transcript and let the AI propose its sections (sends it to OpenAI after your approval)">
        <Icon name="sparkle" size={15} /> Find sections
      </button>
      <ClearSections />
      {pids.length === 0 ? (
        <div className="bSideNote">No transcripts yet. Import one and its sections can be proposed.</div>
      ) : pids.map((p) => (
        // "still": these rows are readouts with a launcher, not filters like
        // their Suggest siblings — the class's pointer cursor and hover wash
        // would promise a click that does nothing
        <div key={p} className="nLens still">
          <span className="nName">{p}</span>
          {/* an em dash, not 0: the row is a launcher too, and "0 waiting" reads
              as a result where "never run" is the actual state */}
          <span className="cnt">{n(p, "candidate") || "—"}</span>
          <button className="rowRun" aria-label={`Find sections in ${p}, with OpenAI`}
            title={`Find sections in ${p}${n(p) ? ` · ${n(p)} section${n(p) === 1 ? "" : "s"} already marked` : ""}`}
            onClick={() => onRun(p)}>
            <Icon name="sparkle" size={14} />
          </button>
        </div>
      ))}
    </>
  );
}

/** Discard in bulk — the way out of a run nobody wanted. Deliberately NOT
    "reject in bulk": rejecting is a verdict the next run consults, and a verdict
    on thirty boundaries nobody read is not a verdict. Discarding forgets, which
    is the honest thing to do with proposals you never judged. */
function ClearSections() {
  const stretches = useStore((s) => s.stretches);
  const fs = useStore((s) => s.ui.sidebarFontSize);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  useDismiss(ref, () => setOpen(false));
  useMenuToggleFocus(open, menuRef, btnRef);
  const arrows = useMenuArrows(menuRef);
  const n = (status: "candidate" | "rejected") => stretches.filter((x) => x.status === status).length;
  if (!n("candidate") && !n("rejected")) return null;
  const run = (status: "candidate" | "rejected") => {
    useStore.getState().deleteStretchesBy({ status });
    setOpen(false);
  };
  return (
    <div className="settings-wrap clearSugWrap" ref={ref}>
      <button className="btn groundBtn clearSug" aria-haspopup="menu" aria-expanded={open} ref={btnRef}
        onClick={() => setOpen((v) => !v)}>
        <Icon name="trash" size={14} /> Clear sections
      </button>
      {open && (
        <div className="ctxmenu" role="menu" aria-label="Clear sections" ref={menuRef}
          onKeyDown={arrows} style={{ fontSize: fs }}>
          <div className="ctxhead">Across every transcript</div>
          <button role="menuitem" disabled={!n("candidate")} onClick={() => run("candidate")}>
            <Icon name="trash" size={fs} /> Proposed, unreviewed
            <span className="ctxcount">{n("candidate")}</span>
          </button>
          {/* forgetting a rejection invites the same boundary back on the next
              run — worth saying, since that memory is the whole reason a
              rejected section is kept at all */}
          <button role="menuitem" disabled={!n("rejected")} onClick={() => run("rejected")}
            title="These are remembered so a re-run does not propose them again. Clearing forgets that.">
            <Icon name="trash" size={fs} /> Rejected, and their memory
            <span className="ctxcount">{n("rejected")}</span>
          </button>
        </div>
      )}
    </div>
  );
}

/** the worklist: every candidate section, grouped by transcript */
function SectionList({ onRun }: { onRun: (pid: string) => void }) {
  const stretches = useStore((s) => s.stretches);
  const tabs = useStore((s) => s.tabs);
  const stColors = useStore((s) => s.ui.stretchColors);
  const dark = useStore((s) => s.ui.dark);
  const jumpTo = useStore((s) => s.jumpTo);
  // the STORE index is what setStretchStatus takes, so it is carried along
  const cands = stretches.map((st, i) => ({ st, i })).filter(({ st }) => st.status === "candidate");
  if (!cands.length) {
    return (
      <div className="empty">
        No sections waiting. Run <b>Find sections</b> on a transcript — the button on the left,
        or the sparkle on any transcript row — and its proposals show up here, and striped in the
        transcript, to accept or reject. It may only use labels you declared yourself.
      </div>
    );
  }
  const groups = [...tabs, ...new Set(cands.map((c) => c.st.pid))]
    .filter((p, k, a) => a.indexOf(p) === k && cands.some((c) => c.st.pid === p));
  // a verdict unmounts the row under the keyboard: see refocusNeighbour
  const refocus = (from: HTMLElement) => refocusNeighbour(from, ".nInst", ".nActs button");
  return (
    <div className="mList">
      {groups.map((pid) => (
        <div key={pid} className="bGroup">
          <div className="nGrp">
            {pid}
            {/* Accept ALL of one transcript's proposals, one undo entry. Offered
                per transcript rather than corpus-wide: a run is per transcript,
                and "I read that one and it was right" is a thing a researcher
                can truthfully say about one session, not about six. */}
            <button className="nBtn" style={{ marginLeft: "auto" }}
              title={`Accept every proposed section in ${pid} — one Ctrl+Z takes it back`}
              onClick={(e) => { refocusNeighbour(e.currentTarget, ".bGroup", ".nGrp button"); useStore.getState().acceptSections(pid); }}>
              Accept all {cands.filter((c) => c.st.pid === pid).length}
            </button>
          </div>
          {/* keyed by WHAT the row is, not where it sits in the store: another
              surface deleting a stretch (undo, the transcript's card, Clear)
              shifts every later index, and index keys would quietly hand this
              row's DOM — and the keyboard focus on it — to a different section.
              NUL-joined like pairKey, because a label may contain spaces */}
          {cands.filter((c) => c.st.pid === pid).map(({ st, i }) => (
            <div key={`${st.dim}\u0000${st.value}\u0000${st.start}\u0000${st.end}`} className="nInst"
              style={{ "--lens-c": stretchColorOf(st.value, stColors, dark) } as CSSProperties}>
              <div className="mPair" style={{ marginBottom: 4 }}>
                <span className="mCode">
                  <span className="mSw" style={{ background: stretchColorOf(st.value, stColors, dark) }} />
                  {st.dim}: {st.value}
                </span>
                <span className="nRef">{st.proposedBy}</span>
              </div>
              <div className="nLine">{st.why || "(no reason given)"}</div>
              <div className="nFoot">
                <span className="nRef">{st.pid}:{st.start}–{st.end}</span>
                <span className="nActs">
                  <button className="nBtn pri" aria-label={`Accept: ${st.dim}: ${st.value} at ${st.pid}:${st.start}–${st.end}`}
                    onClick={(e) => { refocus(e.currentTarget); useStore.getState().setStretchStatus(i, "accepted"); }}>Accept</button>
                  <button className="nBtn" title="Not this — and do not propose it again"
                    aria-label={`Reject: ${st.dim}: ${st.value} at ${st.pid}:${st.start}–${st.end}`}
                    onClick={(e) => { refocus(e.currentTarget); useStore.getState().setStretchStatus(i, "rejected"); }}>Reject</button>
                  <button className="nBtn" aria-label={`Open ${st.pid}:${st.start}`} onClick={() => jumpTo(st.pid, st.start)}>Open</button>
                </span>
              </div>
            </div>
          ))}
        </div>
      ))}
      <div className="bSideNote" style={{ margin: "10px 2px" }}>
        A boundary is easiest to judge with the lines around it in view — <b>Open</b> puts you
        there. Rejecting is remembered, so the next run will not propose the same span again.
        <button className="nBtn" style={{ marginLeft: 8 }} onClick={() => onRun("")}>Run another</button>
      </div>
    </div>
  );
}

/** Every pending substitution across the loaded transcripts, in the reading
    language — a mark is hashed against the text it was made on, like every
    other mark, so an edited line's proposals drop out on their own. */
function pendingSubs(
  transcripts: Record<string, { lines: Line[] }>, aiFlags: Record<string, LineFlags>,
  lang: Lang, pids: string[],
) {
  const out: { pid: string; id: number; speaker: string; text: string; span: Flag }[] = [];
  for (const pid of pids) {
    if (!transcripts[pid]) continue;
    for (const l of linesOf(transcripts, lang, pid)) {
      const f = facing(aiFlags[`${pid}:${l.id}`], l.text);
      if (!f || !f.spans.length || f.hash !== hashLine(l.text)) continue;
      for (const span of f.spans)
        if (spanLens(span) === SUBST_LENS && span.fix) out.push({ pid, id: l.id, speaker: l.speaker, text: l.text, span });
    }
  }
  return out;
}

function ContextSide({ onRun }: { onRun: (pid: string) => void }) {
  const transcripts = useStore((s) => s.transcripts);
  const aiFlags = useStore((s) => s.aiFlags);
  const aiLog = useStore((s) => s.aiLog);
  const lang = useStore((s) => s.ui.lang);
  const tabs = useStore((s) => s.tabs);
  const pids = useMemo(() => [...tabs, ...Object.keys(transcripts).filter((p) => !tabs.includes(p))]
    .filter((p) => transcripts[p]), [tabs, transcripts]);
  const pending = useMemo(() => pendingSubs(transcripts, aiFlags, lang, pids), [transcripts, aiFlags, lang, pids]);
  const n = (pid: string) => pending.filter((x) => x.pid === pid).length;
  // when this transcript was last read — the row has to say so, or the only
  // way to learn whether a file has been processed is to open the gate on it
  const last = (pid: string) => {
    const at = aiLog.filter((c) => c.task === "contextualize" && c.pid === pid && !c.outcome).at(-1)?.at;
    return at ? localDay(at) : undefined;
  };
  return (
    <>
      <button className="btn groundBtn" onClick={() => onRun("")}
        title="Pick a transcript and let the AI propose which condition each “it” and “the first one” means (sends it to OpenAI after your approval)">
        <Icon name="sparkle" size={15} /> Contextualize
      </button>
      {pids.length === 0 ? (
        <div className="bSideNote">No transcripts yet. Import one and its references can be resolved.</div>
      ) : pids.map((p) => (
        // one line, like Sections: when it was last read is in the row's title,
        // the button's name, and the gate's picker, not a second line here
        <div key={p} className={"nLens still" + (last(p) ? "" : " none")}
          title={`${p} · ${last(p) ? `last read ${last(p)}` : "not read yet"}`}>
          <span className="nName">{p}</span>
          <span className="cnt" title={n(p) ? `${n(p)} awaiting review` : "nothing awaiting review"}>{n(p) || "—"}</span>
          <button className="rowRun" aria-label={`Contextualize ${p}, with OpenAI · ${last(p) ? `last read ${last(p)}` : "not read yet"}`}
            title={`Contextualize ${p}${last(p) ? ` · last read ${last(p)}` : " · not read yet"}`} onClick={() => onRun(p)}>
            <Icon name="sparkle" size={14} />
          </button>
        </div>
      ))}
    </>
  );
}

/** the worklist: every pending substitution, grouped by transcript. Write in
    one at a time, or a transcript at once (one undo entry); dismiss what is
    wrong. Reviewing here is reading the line without the ones around it, so
    Open puts you in the transcript where the mark's popover offers the same. */
function ContextList({ onRun }: { onRun: (pid: string) => void }) {
  const transcripts = useStore((s) => s.transcripts);
  const aiFlags = useStore((s) => s.aiFlags);
  const lang = useStore((s) => s.ui.lang);
  const tabs = useStore((s) => s.tabs);
  const jumpTo = useStore((s) => s.jumpTo);
  const pids = useMemo(() => [...tabs, ...Object.keys(transcripts).filter((p) => !tabs.includes(p))], [tabs, transcripts]);
  const pending = useMemo(() => pendingSubs(transcripts, aiFlags, lang, pids), [transcripts, aiFlags, lang, pids]);
  // "Write in all" asks first when a term would replace more than a short
  // reference (see SHORT_REFERENCE_WORDS / SHORT_REFERENCE_CHARS): those rows, struck through, and a choice
  const [ask, setAsk] = useState<{ pid: string; btn: HTMLElement } | null>(null);
  // the rows are read live, never kept from the click: what the dialog lists is
  // what its buttons write, and a batch that no longer holds a flagged row has
  // nothing left to ask about (nor may it come back when proposals return)
  const askRows = ask ? pending.filter((x) => x.pid === ask.pid && suspicious(x.span)) : [];
  const askStale = !!ask && !askRows.length;
  useEffect(() => {
    if (!askStale || !ask) return;
    setAsk(null);
    // closing itself, the dialog hands focus back like every other close:
    // to its button, or — when that went with the rows — the panel's next one
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      if (ask.btn.isConnected) ask.btn.focus(); else focusPanel();
    });
  }, [askStale, ask]);
  if (!pending.length) {
    return (
      <div className="empty">
        No substitutions waiting. Run <b>Contextualize</b> on a transcript — the button on
        the left, or the sparkle on any transcript row — and its proposals show up here, and
        marked in the transcript, to write in or reject. It may only write terms you named
        yourself, in [brackets].
      </div>
    );
  }
  const groups = pids.filter((p) => pending.some((x) => x.pid === p));
  const refocus = (from: HTMLElement) => refocusNeighbour(from, ".nInst", ".nActs button");
  const c = lensOf(SUBST_LENS)?.color;
  const writeAll = (pid: string, from: HTMLElement, skip?: typeof suspicious) => {
    if (skip) focusGroupRow(from); else refocusNeighbour(from, ".bGroup", ".nGrp button");
    const n = useStore.getState().applyFixes(pid, SUBST_LENS, lang, skip);
    // counted AFTER the write, from what is actually pending: a line whose write
    // would have dropped a skipped mark is left whole (see applyFixes), so its
    // other proposals are still in the list too
    const st = useStore.getState();
    const left = skip ? pendingSubs(st.transcripts, st.aiFlags, lang, [pid]).length : 0;
    announce(`${n} line${n === 1 ? "" : "s"} of ${pid} rewritten`
      + (left ? `; ${left} left to review one by one` : ""));
  };
  return (
    <div className="mList">
      {ask && askRows.length > 0 && <BulkConfirm verb="Write in" where={ask.pid}
        lede={<>{askRows.length === 1 ? "One of these takes" : `${askRows.length} of these take`} out more than
          a short reference. Check that what goes is only the reference, not what was said about it.</>}
        flags={askRows.map(({ id, text, span }) => ({
          key: `${id}\u0000${span.quote}`, where: `${ask.pid}:${id}`, why: "replaces more than a short reference.",
          change: <>Removes the words “{span.quote}”. Writes “{span.fix}”. The line would read:
            “{text.replace(span.quote, () => span.fix!)}”</>,
        }))}
        total={pending.filter((x) => x.pid === ask.pid).length}
        onAll={() => { setAsk(null); writeAll(ask.pid, ask.btn); }}
        onExcept={() => { setAsk(null); writeAll(ask.pid, ask.btn, suspicious); }}
        onCancel={() => { setAsk(null); announce("Nothing written"); }} />}
      {groups.map((pid) => (
        <div key={pid} className="bGroup">
          <div className="nGrp">
            {pid}
            <button className="nBtn" style={{ marginLeft: "auto" }}
              title={`Write in every proposed substitution in ${pid} — one Ctrl+Z takes it back`}
              onClick={(e) => {
                if (pending.some((x) => x.pid === pid && suspicious(x.span))) setAsk({ pid, btn: e.currentTarget });
                else writeAll(pid, e.currentTarget);
              }}>
              Write in all {pending.filter((x) => x.pid === pid).length}
            </button>
          </div>
          {pending.filter((x) => x.pid === pid).map(({ id, speaker, text, span }) => (
            <div key={`${id}\u0000${span.quote}`} className="nInst" style={{ "--lens-c": c } as CSSProperties}>
              <div className="mPair" style={{ marginBottom: 4 }}>
                <span className="mCode">
                  <span className="mSw" style={{ background: c }} />
                  “{span.quote}” → <b>{span.fix}</b>
                </span>
                <span className="nRef">{span.reason}</span>
              </div>
              <div className="nLine"><b>{speaker}</b> {text}</div>
              <Provenance model={span.model} at={span.at} />
              <div className="nFoot">
                <span className="nRef">{pid}:{id}</span>
                <span className="nActs">
                  <button className="nBtn pri" aria-label={`Write in: “${span.fix}” at ${pid}:${id}`}
                    onClick={(e) => {
                      refocus(e.currentTarget);
                      const ok = useStore.getState().applyFix(pid, id, span.quote, span.fix!, lang);
                      announce(ok ? `Written in: “${span.fix}”` : `Could not apply: “${span.quote}” is no longer in this line`);
                    }}>Write in</button>
                  <button className="nBtn" aria-label={`Reject: “${span.quote}” → “${span.fix}” at ${pid}:${id}`}
                    title="Reject: a re-read won't propose it again, and Ctrl+Z takes it back"
                    onClick={(e) => {
                      refocus(e.currentTarget);
                      useStore.getState().rejectMark(pid, id, SUBST_LENS, span.quote);
                      announce(`Substitution at ${pid}:${id} rejected`);
                    }}>Reject</button>
                  <button className="nBtn" aria-label={`Open ${pid}:${id}`} onClick={() => jumpTo(pid, id)}>Open</button>
                </span>
              </div>
            </div>
          ))}
        </div>
      ))}
      <div className="bSideNote" style={{ margin: "10px 2px" }}>
        A reference is easiest to judge with the lines around it in view — <b>Open</b> puts you
        there, and the mark's popover offers the same choice.
        <button className="nBtn" style={{ marginLeft: 8 }} onClick={() => onRun("")}>Run another</button>
      </div>
    </div>
  );
}
