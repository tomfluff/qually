// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { create } from "zustand";
import { persist, type PersistStorage } from "zustand/middleware";
import { FIRST_KEY, activeKey, markHydrated, markLoaded, projectStorage, setOnOvertaken, setOnSaveResult, setWorkOf, stopSaving } from "./persistence";
import { parseCSV, toCSV } from "../contract/csv";
import { collapseRuns, formatSegRef, norm, type CodedLine } from "../contract/segments";
import { excerptOf, RESEARCHER } from "../contract/excerpt";
import { bundledName } from "../zip";
import { mergeGroups, type Group } from "../merge";
import { replaceAllIn, scopeFilter, type LineScope } from "../search";
import { DIFFERENT, alignLines, previewImport, remapSegment, type ImportPreview } from "../align";
import { AiError, DEFAULT_MODEL, MODELS } from "../ai/openai";
import { facing, hashLine, spanLens, isRepair, applySpanFixes, SUBST_LENS, type Flag } from "../ai/flag";
import type { GroundRec } from "../ai/ground";
import type { MergeProposal } from "../ai/dedupe";
import { actionKey, pairKey, refusedPairs } from "../sweep";
import { clearInflight, takeInflight } from "../ai/inflight";
import { FORMAT, VERSION, SPAN_SLACK, STATUSES, cleanAiFlags, cleanAiLog, cleanHotbar, onePerPair, parseProject, type Project } from "../project";
import type { Stretch, StretchStatus } from "../stretches";
import type { SectionProposal } from "../sections";
import { isMarkerRows, markerIdent, markerKey, markerRows, parseMarkers, type Marker } from "../markers";
import { DEFAULT_ACCENT } from "../palettes";
import { hasTranslation, lineText, viewLines, type Lang } from "../lineText";
import { forgetScroll, renameScroll, scrollFor } from "../scrollMemory";
import { projectGeneration, projectSwapped } from "../sessionReset";
import { PALETTE, pickNewColor, recolorPlan, conflictGraph } from "../codeColors";
import { announce } from "../announce";
import { readText } from "../download";
// earcons imports this store back, but only reads it inside call bodies — the
// cycle never resolves at module-eval time. Sounding undo HERE covers the
// keyboard and the toolbar buttons at once, instead of at every caller.
import { earcon } from "../earcons";
import { SORTS, type SortBy } from "../codeStats";

// The code palette (codeColors.ts owns it, and the assignment logic with it).
// The colour picker offers exactly what auto-assignment can hand out, so a
// hand-picked colour and a generated one come from one vocabulary.
export const COLORS = PALETTE;

/** the working codebook: everything you have NOT set aside (see `parked`) */
export const liveCodes = (cb: State["codebook"]): string[] =>
  Object.keys(cb).filter((c) => !cb[c].parked);
export const parkedCodes = (cb: State["codebook"]): string[] =>
  Object.keys(cb).filter((c) => cb[c].parked);

// `active` is a transcript pid or one of these reserved view keys (Codebook / Assist).
// Both are non-transcript surfaces, so transcript-only chrome and selection bookkeeping
// gate on isTranscriptView.
const RESERVED_VIEWS = ["browse", "assist", "summary", "notes", "map"] as const;
export const isTranscriptView = (active: string) => !RESERVED_VIEWS.includes(active as typeof RESERVED_VIEWS[number]);
// The pid a file name or segment_ref imports as. "notes.csv" named a transcript
// after the Notes tab, and `active` cannot tell the two apart: the tab showed
// the Notes page and the transcript could never be opened. A fixed suffix, not
// uniquePid's counter, so re-importing the same file finds the same transcript
// and a segments file that says "notes:3" still lands on it.
export const transcriptPid = (name: string) => isTranscriptView(name) ? name : `${name} (transcript)`;

// orig = the imported text, present only while an in-app correction differs from it
// end (optional end_timestamp column) is when the line stops being spoken —
// the pause-merge rule prefers it over estimating from the text's length
interface AnswerPoint { text: string; refs: string[] }
export interface Answer {
  aid: number;
  at: string;               // ISO, and the sort key
  question: string;
  points: AnswerPoint[];
  unsupported: string[];    // what the material could not carry
  scope: { pids: string[]; codes: string[]; events: boolean; excerpts: boolean };
  nEvents?: number;         // events sent (absent on answers saved before it was kept)
  model: string;
  costUsd: number;
}

// en (optional text_en column) is a translation of `text`. Which of the two a
// surface uses is decided in ONE place — see lineText.ts — never re-derived.
// `src` is never stored or exported — viewLines adds it to a RESOLVED line to
// carry what was spoken alongside the words being shown (see lineText.ts).
// `orig`/`enOrig` are the pre-correction texts, one per field: correcting a
// translation earns the same trail as correcting a transcription, because in a
// study read in English the translation IS what the excerpts quote.
export interface Line { id: number; ts: string; speaker: string; text: string; end?: string;
  orig?: string; en?: string; enOrig?: string; src?: string;
  /** never stored: set on a COPY by Find's coded-excerpts scope, read by the AI
      renderers (see ai/pack.ts codedField) */
  coded?: string[]; }

/** A transcript's lines in the language the study is being read in.
    Every surface that turns lines into evidence — an excerpt, an export, an AI
    payload — comes through here rather than reaching for `.lines` directly, so
    what a code quotes and what you are reading can never disagree. Hands back
    the stored array untouched when reading the source, which is every project
    that carries no translation. */
export const linesOf = (
  transcripts: Record<string, { lines: Line[] }>, lang: Lang, pid: string,
): Line[] => viewLines(transcripts[pid]?.lines ?? [], lang) as Line[];
// The selection ring's weight is the researcher's call: what reads as clear
// at one pair of eyes and one screen reads as either invisible or shouting at
// another, and this map is navigated by selection.
type MapRingSize = "xs" | "sm" | "md" | "lg" | "xl";
export const MAP_RING_PX: Record<MapRingSize, number> = { xs: 1, sm: 2, md: 4, lg: 6, xl: 8 };

export interface Segment {
  sid: number; pid: string; start: number; end: number; code: string;
  notes: string; proposedBy: string; status: string;
  /** The AI run that proposed it (AiCall.runId): what "Review" and "Undo this
      run" on a receipt select by. Session-and-autosave only — the project
      file's segment contract does not carry it. */
  runId?: string;
}
// One spelling at every write and read edge: provenance detection must not drift
// from the label the proposal modals persist into project files.
export const AI_PROPOSED_BY_PREFIX = "AI · ";
const isAiProposed = (proposedBy?: string): proposedBy is string =>
  proposedBy?.startsWith(AI_PROPOSED_BY_PREFIX) ?? false;
export interface CodeGroup { runId?: string; name: string; codes: string[]; rationale?: string }
// Follow a proposal through immutable copies and Ctrl+Z, without serializing
// an undo history into the project or autosave.
const displaced = Symbol("displaced proposals");
type PendingPair = MergeProposal & { flipped?: boolean; at?: string; runId?: string; [displaced]?: PendingPair };
interface PriorPlan {
  actions: CodePlanAction[];
  clusters: CodeCluster[];
  proposed: Set<string>;
  layout?: { positions: StageLayout["reconcile"]; islands: StageLayout["reconcile"] };
}

// a pending reconciliation proposal (Code map): reviewed one verdict at a time
interface CodePlanAction {
  [displaced]?: PriorPlan;
  code: string; action: "rename" | "merge" | "remove";
  newName?: string; into?: string; rationale: string;
  // where the proposal came from, so the ledger row it eventually writes can
  // say so. Absent on proposals made before this existed, and on hand-made
  // ones, which are the researcher's by definition.
  source?: DecisionSource; model?: string; at?: string; runId?: string;
}
// a pending merge-CLUSTER: 2+ member codes proposed as ONE concept. survivor is
// one of the members; newName optionally renames the merged concept. Persisted
// as a sibling of codePlan so older app versions simply ignore it.
// Every view that owns hand-placed positions gets its own slot. The AI areas
// view earns one because filing a code there used to write into whichever
// stage was behind it — silently deleting a position the researcher had placed
// in Reconcile or Themes, and burning an undo entry to do it. The bucket views
// deliberately have NO slot: their piles are derived from counts and drift as
// you code, so a remembered spot inside "2-5 excerpts" is garbage the moment a
// code becomes a 6-excerpt code. Those keep a session-only overlay instead.
export type MapStage = "reconcile" | "themes" | "areas";
type StageLayout = Record<MapStage, Record<string, { x: number; y: number }>>;
const emptyLayout = (): StageLayout => ({ reconcile: {}, themes: {}, areas: {} });

export const ownsGroups = (groups: CodeGroup[], runId: string) =>
  groups.length > 0 && groups.every((g) => g.runId === runId);

// Landing clears the stage. Positions added since then take precedence.
function restoreLayout(s: State, stage: MapStage, positions: StageLayout[MapStage], islands: StageLayout[MapStage]) {
  return {
    mapPositions: { ...s.mapPositions, [stage]: { ...positions, ...s.mapPositions[stage] } },
    mapIslandPos: { ...s.mapIslandPos, [stage]: { ...islands, ...s.mapIslandPos[stage] } },
  };
}
export interface GroupRun {
  runId: string; row: number;
  before: { codeAreas: CodeGroup[]; codeAreasFp: string; islands: StageLayout["areas"] }
    | { codeGroups: CodeGroup[]; positions: StageLayout["themes"]; islands: StageLayout["themes"] };
}

interface CodeCluster {
  [displaced]?: PriorPlan;
  // A capsule's IDENTITY, and the only stable thing about it. The map keys a
  // hand-placed capsule's position by this, because the list index is not
  // identity: accept or dismiss one proposal and every later capsule would
  // inherit its neighbour's remembered spot. Optional so a project written
  // before it existed still loads — stampCids fills those in on the way in.
  cid?: number;
  survivor: string; codes: string[]; newName?: string; rationale: string;
  // same as CodePlanAction: whose idea this merge was (see Decision)
  source?: DecisionSource; model?: string; at?: string; runId?: string;
  // an AI-generated glimpse of what this group means (halo menu), persisted,
  // with the membership it described — a drifted membership marks it stale
  desc?: string;
  descCodes?: string[];
  // the case AGAINST this merge, when the researcher asked for one. Kept with
  // the membership it argued about, for the same reason, and with whether the
  // model found no real case — an objection and a shrug must not read alike.
  against?: string;
  againstWeak?: boolean;
  againstCodes?: string[];
  // which model wrote each note, and when (the card's provenance line)
  descModel?: string; descAt?: string;
  againstModel?: string; againstAt?: string;
}
// The card's paid notes. They sit outside undo, like a typed note: Ctrl+Z on
// some other change must not erase an answer that was paid for.
type ClusterNote = Pick<CodeCluster, "desc" | "descCodes" | "descModel" | "descAt"
  | "against" | "againstWeak" | "againstCodes" | "againstModel" | "againstAt">;
const NOTE_GROUPS = [["desc", "descCodes", "descModel", "descAt"],
  ["against", "againstWeak", "againstCodes", "againstModel", "againstAt"]] as const;
/** A restored cluster list with each cluster's notes as they are now, where
    that cluster still stands. */
export function keepNotes(restored: CodeCluster[], live: CodeCluster[]): CodeCluster[] {
  const byCid = new Map(live.flatMap((c) => (c.cid === undefined ? [] : [[c.cid, c] as const])));
  return restored.map((c) => {
    const now = c.cid === undefined ? undefined : byCid.get(c.cid);
    if (!now) return c;
    const next: CodeCluster = { ...c };
    // a note group moves only when its answer differs (a newer one landed):
    // the same answer keeps the snapshot's member list, which a rename undone
    // here has just put back
    for (const keys of NOTE_GROUPS) {
      const [text, , , at] = [keys[0], keys[1], keys[keys.length - 2], keys[keys.length - 1]];
      if (now[text] === c[text] && now[at] === c[at]) continue;
      for (const k of keys) {
        if (now[k] === undefined) delete next[k];
        else (next as unknown as Record<string, unknown>)[k] = now[k];
      }
    }
    return next;
  });
}
export interface Selection { pid: string | null; anchor: number | null; head: number | null; lines: Set<number>; }
export interface Ui {
  fontSize: number; sidebarFontSize: number; dark: boolean; zen: boolean;
  sidebarWidth: number; browseLeftWidth: number;
  // the Code map's camera: survives tab switches AND reloads
  mapViewport: { x: number; y: number; zoom: number } | null;
  // earcons on the Code map (multimodal confirmation for low-vision use)
  mapSounds: boolean;
  soundVolume: number; // multiplier on the earcon gains: 1 = designed level, 0..2
  /** stretch gutter: band thickness and the room reserved for labels */
  stretchBand: "xs" | "sm" | "md" | "lg";
  stretchLabel: "sm" | "md" | "lg";
  /** how heavy the Code map's selection ring paints, in SCREEN px at any zoom */
  mapRing: MapRingSize;
  mapMinimap: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  // where popup cards open — the code palette (0) AND the add-event card:
  // "auto" anchors to the lines/dock they are about, "centered" always centers.
  // (Key name predates the event card; kept so persisted states stay valid.)
  palettePos: "auto" | "centered";
  helpSeen: boolean;
  mergeLines: boolean; // merge partial (non-terminated) same-speaker lines into one unit
  mergeGapOn: boolean; // also merge same-speaker lines that start close together
  mergeGap: number;    // "close" = next line starts within this many seconds
  showLineNumbers: boolean;
  accent: string; // primary-color palette id (see palettes.ts)
  speakerNames: "full" | "short"; // transcript speaker column: full label or first 3 chars
  fontFamily: "system" | "serif" | "atkinson"; // reading font for transcript + excerpts
  warnCorner: "left" | "right"; // close-call badge corner
  warnSize: "xs" | "sm" | "md" | "lg"; // close-call badge size
  laneWidth: "xs" | "sm" | "md" | "lg"; // width of the code lane bars
  minimapWidth: number; // transcript minimap width (px)
  minimapDetail: "detailed" | "simplified"; // minimap abstraction level
  showNotices: boolean; // AI noticing highlights visible (hide to read/code blind)
  hiddenLenses: string[]; // noticing lenses filtered out while showNotices is on
  lanePattern: boolean; // give each code a pattern as well as a colour (see patternOf)
  scrollSpeed: number; // wheel distance multiplier for the transcript (1 = device default)
  /** Which text of a line this study is working in. NOT display-only: the
      excerpt a code carries, what an export writes and what a model is shown
      all follow it, so the evidence and what you are reading can never
      disagree. Inert for a transcript with no text_en, where both resolve to
      the same words. */
  lang: Lang;
  loopEdit: boolean; // loop the utterance's audio while its line is being edited
  loopSpeed: number; // playback rate while looping (independent of the dock's rate)
  // isolate one speaker's dialogue, PER TRANSCRIPT (focus is a lens on a study
  // file, not a global): pid -> speaker name; absent = everyone
  speakerFocus: Record<string, string>;
  /** How loudly the section gutter reads: as marked, quieted, or away
      altogether. A display setting sitting beside the focus lenses because it
      answers the same question they do — what am I reading right now — and
      independent of them: quieting the sections has nothing to do with which
      speaker you are following. */
  stretchView: "show" | "dim" | "collapse";
  // which Assist-tab panel is showing — chosen from the tab's own menu
  assistPanel: "observations" | "merge" | "suggest" | "sections" | "contextualize" | "summary" | "describe" | "ask" | "decisions" | "tail";
  // what the thin-tail queue counts as thin (1, 2 or 3 excerpts) — the
  // researcher's call, and the map's launcher can set it on the way in
  tailLimit: number;
  /** the thin tail's scope: everything thin, or only the codes you set aside */
  tailScope: "all" | "parked";
  /** the Codebook's set-aside shelf: its height when open (see eventListHeight) */
  parkListHeight: number;
  // the Summary tab's split between the detailed timeline and the summary text:
  // side by side, stacked, or one pane at a time. The split position is a fraction
  // of the container (not px) so it survives both orientations and window resizes.
  summaryLayout: "side" | "stack" | "one";
  summarySplit: number;
  // the sidebar's session-events list: how tall (px, dragged) and how ordered.
  // "type" groups by event/code (what kinds of things happened); "time" is one flat
  // run down the session (what happened next) — the two ways anyone reads a log.
  eventListHeight: number;
  // the docked video's picture height (px, dragged on the divider above it);
  // 0 = its natural height, as wide as the sidebar allows
  videoDockHeight: number;
  eventSort: "type" | "time";
  // the transcript sidebar's code list order — the same three orders the Assist
  // definitions panel offers, so a list of codes reads the same in both places
  codeSort: SortBy;
  // chosen colours per event type (right-click the type). Unset = the stable hash
  // colour from markers.ts, so this stays empty until someone actually picks one.
  markerColors: Record<string, string>;
  // hand-picked stretch value colours, keyed by lowercased/trimmed value —
  // overriding the hash-derived default (see stretchColorOf)
  stretchColors: Record<string, string>;
  // grounding emphasis in Browse excerpts — independent, combinable (D6)
  groundBold: boolean; groundWash: boolean; groundUnderline: boolean;
  // how the OTHER speakers' rows step back — independent, combinable effects
  focusDim: boolean;      // whole row drops via opacity
  focusCollapse: boolean; // row folds to one ellipsised line
  speakerColors: Record<string, string>; // per-speaker overrides; unset = speakerColor()
  // How loudly each speaker's words are set. "quiet" is usually the interviewer, so the
  // participants carry the page; "bold" is the one you're following. Unset = normal.
  speakerWeight: Record<string, SpeakerWeight>;
  coderName: string; // written as proposed_by on segments created in this browser
}
export type SpeakerWeight = "quiet" | "normal" | "bold";
const DEFAULT_UI: Ui = {
  fontSize: 16, sidebarFontSize: 13, dark: false, zen: false, lang: "source",
  sidebarWidth: 250, browseLeftWidth: 264, mapMinimap: "bottom-right",
  mapViewport: null, mapSounds: true, soundVolume: 1, mapRing: "md",
  palettePos: "auto", helpSeen: false, mergeLines: false, mergeGapOn: false,
  mergeGap: 3, showLineNumbers: false, accent: DEFAULT_ACCENT,
  speakerNames: "full", fontFamily: "system", warnCorner: "right",
  warnSize: "sm", laneWidth: "md", minimapWidth: 66,
  minimapDetail: "detailed", showNotices: true, hiddenLenses: [],
  lanePattern: false, scrollSpeed: 1, loopEdit: true, loopSpeed: 0.75,
  speakerFocus: {}, stretchView: "show", focusDim: true,
  focusCollapse: false, assistPanel: "observations", tailLimit: 1, tailScope: "all", parkListHeight: 160,
  stretchBand: "sm", stretchLabel: "md", eventListHeight: 200, videoDockHeight: 0,
  eventSort: "type", codeSort: "name", markerColors: {}, stretchColors: {},
  summaryLayout: "side", summarySplit: 0.5, groundBold: true,
  groundWash: true, groundUnderline: false, speakerColors: {},
  speakerWeight: {}, coderName: "",
};

// Persist only keys in today's schema. Deriving the allowlist from the defaults
// means deleting the next Ui field also deletes its stale persisted value.
// A hand-edited or older persisted ui can carry anything here. Anything that is
// not "en" reads as the source everywhere else; clamping it means the export
// cannot grow an excerpt_source column that merely duplicates excerpt.
export const asLang = (v: unknown): Lang => (v === "en" ? "en" : "source");

const currentUi = (ui: Ui): Ui => Object.fromEntries(
  (Object.keys(DEFAULT_UI) as (keyof Ui)[]).map((key) => [key, ui[key] ?? DEFAULT_UI[key]]),
) as unknown as Ui;
// the loop-speed stops (Settings seg + the edit bar's cycler) — one list, two UIs
export const LOOP_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5];
const UNDO_CAP = 80; // one cap for BOTH push sites (pushUndo and editLine)
// minimap width bounds — used by the Resizer clamp AND the rehydrate migration
export const clampMinimapWidth = (w: number) =>
  Number.isFinite(w) ? Math.max(64, Math.min(256, w)) : 66; // NaN slips through ?? — catch it here
// events list height bounds — the drag handle and the rehydrate default share them
// the dragged heights' bounds: the clamps below, and the dividers' aria range
export const EVENT_H = { min: 72, max: 720 };
export const VIDEO_H = { min: 48, max: 900 }; // a dragged picture keeps a sliver
export const clampEventHeight = (h: number) =>
  Number.isFinite(h) ? Math.max(EVENT_H.min, Math.min(EVENT_H.max, h)) : 200;
// for a SAVED height: 0 (natural, the default) and garbage stay natural. A
// drag never makes 0 — its grip clamps to VIDEO_H itself.
export const clampVideoHeight = (h: number) =>
  Number.isFinite(h) && h > 0 ? Math.max(VIDEO_H.min, Math.min(VIDEO_H.max, h)) : 0;
// summary split bounds — neither pane may vanish under the drag
export const clampSummarySplit = (f: number) =>
  Number.isFinite(f) ? Math.max(0.05, Math.min(0.95, f)) : 0.5;
export interface Search extends LineScope {
  open: boolean; query: string; scope: "tab" | "all";
  current: { line: number; occ: number } | null; // the emphasized occurrence
  // speaker/range (from LineScope) narrow WHICH LINES the query is allowed to
  // find — and, when Replace All runs, which lines it is allowed to rewrite.
}
// A closed bar, with nothing left over from the last search — the filter
// included: a speaker or a range still set the next time the bar opens would
// quietly hide hits the researcher never asked to hide.
export const NO_SEARCH: Search = { open: false, query: "", scope: "tab", current: null, speaker: "", range: "" };
// A re-import of an already-coded transcript, held until the user picks what to do.
interface PendingImport {
  pid: string;
  lines: Line[];
  rows: Record<string, string>[]; // kept for the inline `codes` column
  preview: ImportPreview;
}
type ImportChoice = "update" | "replace" | "new" | "cancel";

// A re-imported segment row that would OVERWRITE an existing segment's status or
// notes — held for consent (the transcript re-import modal is the same idea).
export interface SegUpdate {
  sid: number; ref: string; code: string;
  from: { status: string; notes: string };
  to: { status: string; notes: string };
}

// AI settings. The API key is NOT here — the project state is autosaved and exported,
// so the key lives in ai/key.ts (session-only by default). See docs in that file.
export interface Ai {
  model: string;
  redactTerms: string[]; // participant names / orgs / places, pseudonymized before sending
  lenses: string[];      // which scans are ticked in the consent modal (remembered)
}
// Spans are stored against the hash of the line text they were made on, so editing a
// line silently invalidates them — the AI can never point at text that's gone.
// `lenses` records which scans this line has been checked under at that hash: a line
// already scanned under every requested lens isn't re-sent (or re-billed).
export interface LineFlags { hash: string; lenses?: string[]; spans: Flag[];
  /** Last run to read each lens, even when it found no marks. */
  lensRun?: Record<string, string>;
  /** The prior read of each lens replaced by its current owner, including clean reads. */
  displaced?: Record<string, { runId?: string; spans: Flag[] }>;
  /** marks the researcher rejected on this text (D2): a re-scan or a re-read
      does not bring them back. Keyed to `hash` like the spans, so an edited
      line forgets them and may be proposed again. */
  rejected?: { lens: string; quote: string; fix?: string }[];
  /** the other reading's record (source or translation), kept when this one
      replaced it: one record per line holds one reading, and scanning the
      translation must not throw away the source's marks and rejections.
      Read and written through facing() (ai/flag.ts), which turns it round. */
  prevReading?: LineFlags }
const withoutPrev = ({ prevReading: _drop, ...rec }: LineFlags): LineFlags => rec;
const rejectedMark = (rejected: LineFlags["rejected"], sp: Flag) =>
  rejected?.some((r) => r.lens === spanLens(sp) && r.quote === sp.quote && (r.fix === undefined || r.fix === sp.fix));

// Every call, appended. Exportable as the appendix that lets a reviewer audit what
// the model was actually used for.
export interface AiCall {
  at: string; model: string; task: string; pid: string;
  lines: number; redactions: number; inTok: number; outTok: number; costUsd: number;
  /** Of `inTok`, how many the API served from its prompt cache (a subset, never
      an addition). Absent on every row written before this was recorded, which
      reads as "not known" rather than as zero cached — same discipline as
      `outcome` below. */
  cachedTok?: number;
  /** Of `inTok`, how many were WRITTEN to the cache on this request — billed at
      1.25x. Also a subset, also absent on older rows. */
  writeTok?: number;
  /** How the run ENDED. Absent means it completed — which is what every entry
      written before this field existed was. A request that was dispatched and
      then aborted, or that failed after dispatch, still sent the transcript: the
      disclosure happened, and a provenance log that omits it is claiming to be
      complete while being wrong in the one direction that matters. Token counts
      and cost are what the API reported, so they are 0 when it reported nothing;
      the money may still have been spent. */
  outcome?: "aborted" | "failed" | "interrupted";
  /** The run this request belonged to — one id per approval, shared by its
      requests and by every proposal they landed, so "this run" can be reviewed
      and undone as one. Absent on rows written before runs had ids. */
  runId?: string;
}

// The DECISION ledger, the other half of the provenance story. aiLog records
// what was ASKED of the model; this records what the researcher DID — changes
// to the codebook and verdicts on proposed codings and sections, with the reason
// and where the idea came from. Undo cannot unwrite history, so an undone
// decision is FLAGGED
// rather than dropped (see snapshot/restore): "I merged these and then thought
// better of it" is itself part of the record, and silently deleting the row
// would make the ledger a story about a researcher who never changed their mind.
type DecisionKind =
  | "merge" | "rename" | "remove" | "delete"   // wired today
  | "keep" | "park" | "unpark" | "dismiss" // the tail queue's outcomes
  | "define" // tell-apart's "that is the difference" — it WRITES definitions
  | "accept-coding" | "reject-coding" | "discard-coding"
  | "accept-section" | "reject-section" | "discard-section"
  // a verdict on an AI-drafted definition (see DefDraft): accepting one WRITES
  // the definition, rejecting one is remembered on the code
  | "accept-definition" | "reject-definition"
  // a run whose answer is applied as a whole, with no verdict per item: the
  // row is the only record that the model's output is now in the project
  // (see logRunDecision)
  | RunDecisionKind
  // a mark (observation, transcription error, substitution) rejected (D2)
  | "reject-mark";
/** Runs applied straight away: grounding highlights, theme groups, map areas,
    and a drafted session summary the researcher chose to use. */
export type RunDecisionKind = "ground" | "group" | "areas" | "summary";
const RUN_DECISION_KINDS = new Set<string>(["ground", "group", "areas", "summary"] satisfies RunDecisionKind[]);
/** where the idea came from — NOT who performed it. Every decision is the researcher's. */
export type DecisionSource = "you" | "wording" | "ai";
/** decisions that record a judgement without changing anything (see restore) */
const INERT_DECISIONS = new Set<DecisionKind>(["keep"]);
// A summary is not in the undo snapshot (a paid artifact an unrelated Ctrl+Z
// must not erase), so undo cannot have reversed it either: restore leaves the
// row alone rather than flag a summary that is still in place as reversed.
// Its own way back (the receipt's Restore) marks the row with markDecisionUndone.
// Grounding IS in the snapshot (it rides with its segments), so a Ground run
// is one undo step of its own and its row follows the state like any other.
const OUTSIDE_UNDO = new Set<DecisionKind>(["summary"]);
export interface Decision {
  at: string;              // ISO
  kind: DecisionKind;
  codes: string[];         // what it touched; for a merge, survivor first
  why: string;             // the rationale, in whoever's words proposed it
  source: DecisionSource;
  model?: string;          // set when source is "ai"
  undone?: boolean;        // reversed by undo, kept for the record
  /** the transcript a run row is about, when its codes cannot say (a summary
      touches no code) */
  pid?: string;
  /** an accept-definition whose text the researcher changed first. Absent on
      rows written before it existed; their `why` still says so in words. */
  edited?: boolean;
  /** a dismissed rename or rejection of one code: which, and the name offered,
      so a rerun does not propose the same again (refusedPairs) */
  action?: "rename" | "remove";
  newName?: string;
  // the SIZE of what happened, counted when it happened. A merge of two
  // one-excerpt codes and a merge that folds 30 excerpts into a code are the
  // same row without these, and they are not the same decision — this is also
  // the only place the number survives, since the codes it counted are gone.
  moved?: number;          // codings/sections settled, or excerpts changed/rejected/deleted
  now?: number;            // excerpts the surviving code carries afterwards
  // Set when the researcher recorded a verdict BEFORE seeing the model's (the
  // Consolidate view's blind order). It is the number a methods section can
  // actually use: "the researcher and the model agreed on 34 of 41 proposals".
  blind?: "agreed" | "differed";
}

const decisionSourceOf = (proposedBy?: string): Pick<Decision, "source" | "model"> =>
  isAiProposed(proposedBy)
    ? { source: "ai", model: proposedBy.slice(AI_PROPOSED_BY_PREFIX.length) }
    : { source: "you" };

// A batch names a model only when that attribution is true of the whole gesture.
// Different models still mean the ideas came from AI; erasing that source would
// turn a provenance field into a record of who clicked the button instead.
const batchDecisionSource = (items: { proposedBy?: string }[]): Pick<Decision, "source" | "model"> => {
  const sources = items.map((x) => decisionSourceOf(x.proposedBy));
  if (!sources.length || sources.some((p) => p.source !== "ai")) return { source: "you" };
  const model = sources[0].model;
  return model && sources.every((p) => p.model === model)
    ? { source: "ai", model }
    : { source: "ai" };
};

const distinct = (values: string[]) => [...new Set(values)];

const sectionDecisionLabels = (items: Pick<Stretch, "dim" | "value">[]) =>
  // Decision.codes is also the panel/export's stable list of things touched.
  // Sections have no code identity, so their dimension:value label occupies that
  // field; consumers use the row kind to keep it out of code links and history.
  distinct(items.map((x) => `${x.dim}: ${x.value}`));

/** An AI-drafted definition waiting on its code for the researcher's verdict.
    It lives ON the codebook entry rather than in a side table, so every path that
    already carries a code's data carries it too: a rename moves it, a merge or a
    delete drops it with the entry, undo snapshots it, and the project file and
    the saved workspace hold it with the codebook. A draft never touches `def`:
    only an accept writes (see acceptDefDraft). */
export interface DefDraft {
  [displaced]?: DefDraft;
  runId?: string;
  text: string;        // what the model drafted, placeholders restored
  // the definition it was drafted against, maybe "". When the code's definition
  // no longer equals this, the draft answers a question nobody is asking any
  // more and the panel says it is out of date.
  prev: string;
  model: string;       // the model id, for the ledger
  modelName: string;   // the name the panel shows, as it was when drafted
  at: string;          // ISO, when the run landed
  // "rejected" is kept so a re-run proposing the SAME text against the SAME
  // definition does not bring it back. Rejected drafts are never listed.
  status: "waiting" | "rejected";
  // The drafts rejected BEFORE this one against the same `prev`, newest last.
  // One slot remembered only the last rejection, so turning down a second
  // wording let the first come back. Optional: absent in files written before
  // 2026-12-25, and a build that does not know it remembers the last one only.
  refused?: string[];
}
/** how many earlier rejected wordings a draft carries: far more than a run of
    re-drafts produces, and a bound on what a code adds to the project file */
const REFUSED_MAX = 20;
/** A draft that still asks for a verdict. One that has come to equal the
    definition since it landed (typed in, imported, merged over) proposes
    nothing, as an echo at landing proposes nothing (landDefDrafts). */
export const draftWaiting = (e: { def?: string; defDraft?: DefDraft } | undefined): boolean =>
  e?.defDraft?.status === "waiting" && e.defDraft.text !== (e.def ?? "").trim();

export interface State {
  transcripts: Record<string, { lines: Line[] }>;
  segments: Segment[];
  // colorLock marks a colour the researcher chose by hand (the picker), so a
  // recolour pass can be told to keep it and work around it
  // defAi: the definition text is untouched AI output. Any manual input — hand-
  // written, or an AI draft edited before/after apply — clears it, so the UI can
  // mark AI-only definitions apart from ones a person has shaped.
  // parked: set aside from the WORKING codebook without touching a single
  // excerpt. Not a rejection (that says the codings were wrong) and not a
  // deletion (that loses them): it is "not part of my analysis right now", the
  // outcome a thin code needs when neither keeping nor destroying it is honest.
  // Its segments stay exactly as they are; only the lists you code from stop
  // offering it. See parkedOut()/liveCodes() below.
  // defDraft: an AI-drafted definition waiting for a verdict (see DefDraft).
  codebook: Record<string, { color: string; def: string; status: string; colorLock?: boolean; defAi?: boolean; parked?: boolean; defDraft?: DefDraft }>;
  extSegRows: Record<string, string>[];
  tabs: string[];
  pinnedTabs: string[]; // pids pinned to the FRONT of the tab list, in pin order
  active: string;
  hotbar: { mode: "auto" | "pinned"; pinned: string[] };
  hotbarCache: string[];
  video: Record<string, { name?: string; offset: number }>;
  ui: Ui;
  ai: Ai;
  aiFlags: Record<string, LineFlags>; // "pid:lineId" -> flags, valid while the hash matches
  aiGrounds: Record<number, GroundRec>; // sid -> grounding quotes, valid while the hash matches
  aiLog: AiCall[];
  // every decision the researcher made about the codebook (see Decision)
  ledger: Decision[];
  // session event log (see markers.ts): imported per transcript from the tab menu.
  // Positions are derived from the time, never stored — so they follow the video offset.
  markers: Marker[];
  // per-transcript session summary (the Summary tab's text pane): written by the
  // researcher, or AI-drafted and then owned by the researcher. Project data.
  summaries: Record<string, string>;
  // the project memo document (Notes tab): one free-form text, analytic memos +
  // stamped breadcrumbs. Study data — travels with the project file.
  projectNotes: string;
  // the study's name: leads every exported filename. Study data, travels with the file.
  projectName: string;
  // similarity groupings on the Code map (AI-proposed, then user-edited).
  // Analysis metadata, travels with the project file.
  codeGroups: CodeGroup[];
  // The Code map's AI "areas" view: a coarse shelf per code, worked out by one
  // AI pass. It costs a request, so it lives in the project rather than the
  // session — and carries the codebook signature it was computed from, so the
  // map can say when it has drifted.
  codeAreas: CodeGroup[];
  codeAreasFp: string;
  /** labelled spans of transcript — "these lines are the baseline condition";
      dimension:value pairs, overlapping freely (see stretches.ts) */
  stretches: Stretch[];
  /** The study brief, per F7: prose about how the session ran plus the bulleted
      axes a section may be labelled with (see sections.ts). `""` holds the
      project default; a pid key overrides it for that transcript alone. Study
      data — it describes the study, so it travels with the project file.
      An override is REMOVED by deleting its key: storing "" would read as a
      deliberate empty override and suppress the default. */
  studyBrief: Record<string, string>;
  /** F9: what to call each condition, and how to tell which is being talked
      about — same shape as studyBrief: "" is the default, [pid] an override. */
  substBrief: Record<string, string>;
  // the pending revision plan from the last reconcile run — study data too:
  // the review can continue in a later session
  codePlan: CodePlanAction[];
  codeClusters: CodeCluster[];
  // Find duplicates' proposals still waiting — study data like codeClusters (D3):
  // the review can continue after a reload. `flipped` is the researcher's
  // choice of which code survives. A rejected pair is not kept here: its
  // "dismiss" row in Decisions is the memory both finders read (refusedPairs).
  mergeProposals: PendingPair[];
  // Code map layout positions (session-only: ride the undo history, never the
  // project file). Keys: chip name or island/orbit node id.
  // Reconcile and Themes are different stages showing different structures
  // (merge capsules vs theme islands), so they keep SEPARATE layouts: laying
  // one out, tidying it, or resetting it must never disturb the other.
  mapPositions: StageLayout;
  mapIslandPos: StageLayout;
  // the transcript you were last ON (session-only): the Notes stamp and other
  // "what was I just doing" readers need it after you switch to a reserved view
  lastPid: string;

  // Answers to questions asked of the coded material (Assist -> Ask). Study
  // artifacts, not chat: each carries the scope and model it came from, because
  // an answer whose corpus can't be reconstructed is evidence of nothing.
  answers: Answer[];
  nextAid: number;
  // transient (not persisted)
  selection: Selection;
  savedSelections: Record<string, Selection>; // each tab's parked selection, restored on return
  undoStack: UndoEntry[];
  redoStack: UndoEntry[];
  selRun: boolean; // top undo entry already captures the state before this run of selection-only changes
  nextSid: number;
  nextMid: number;
  jump: { pid: string; line: number } | null;
  paletteOpen: boolean;
  // an add-event card asked for from OUTSIDE the transcript rows — the video dock's
  // mark button, or E with nothing selected. Transcript-clock seconds, so it goes
  // into the card the same way a right-clicked line's time does. Session-only.
  eventAt: number | null;
  formatOpen: boolean;
  search: Search;
  pendingImports: PendingImport[]; // re-imports awaiting a user decision
  pendingProject: Project | null;  // a loaded project awaiting the replace confirmation
  pendingSegUpdates: SegUpdate[];  // status/notes overwrites awaiting consent
  pendingImportSign: { sids: number[] } | null; // just-imported (default) rows: "whose are these?"
  pendingCoderAsk: boolean; // a transcript is loaded but the coder is still (default): "who's coding?"
  overtaken: boolean; // another tab saved this project since: this one no longer saves (persistence.ts)
  saveFailed: boolean; // browser persistence write failed — autosave is NOT happening

  importFiles: (files: FileList | File[]) => Promise<void>;
  /** wipe to a blank project (keeping the person's settings), named `name` */
  newProject: (name?: string) => void;
  /** another saved project's persisted state replaces this one (projects.ts) */
  loadProjectState: (saved: unknown) => void;
  resolveImport: (choice: ImportChoice) => void;
  resolveSegUpdates: (apply: boolean) => void;
  resolveImportSign: (name: string | null) => void;
  resolveCoderAsk: (name: string | null) => void;
  ensureCode: (code: string) => string;
  /** Create a code AND its definition as one step, pushing nothing. For a
      caller that has already snapshotted (F8 runs the whole search as one undo
      entry): ensureCode + setDef is two undo entries, and the state between them
      is a code with no definition, so one Ctrl+Z left the code behind def-less. */
  createDefined: (code: string, def: string) => string;
  /** returns false when the span was already coded that way (a dedup) */
  addSegment: (pid: string, start: number, end: number, code: string,
    proposedBy?: string, status?: string, notes?: string, runId?: string) => boolean;
  applyCode: (code: string) => void;
  selectLine: (id: number, opts?: { extend?: boolean; toggle?: boolean }) => void;
  moveSelection: (dir: -1 | 1, extend: boolean) => void;
  startSelection: (id: number) => void;
  clearSelection: () => void;
  setActive: (pid: string) => void;
  closeTab: (pid: string) => void;
  // Forget a transcript entirely: its lines, coding, events, summary and marks.
  // Not undoable (snapshots don't carry transcripts), so the caller confirms.
  deleteTranscript: (pid: string) => void;
  // reopen a loaded transcript whose tab was closed (the data never left)
  openTab: (pid: string) => void;
  togglePinTab: (pid: string) => void;
  // drag-reorder a tab to index `to`, clamped inside its own group (pinned tabs
  // keep the front; the boundary is crossed by pinning, not dragging)
  moveTab: (pid: string, to: number) => void;
  // rename a transcript file (remaps every pid-keyed slice); returns an error
  // message for the rename form, or null on success
  renameTranscript: (from: string, to: string) => string | null;
  // rename a speaker everywhere (every loaded transcript + the speaker map);
  // returns an error message for the form, or null on success
  renameSpeaker: (from: string, to: string) => string | null;
  jumpTo: (pid: string, line: number) => void;
  clearJump: () => void;
  scrollToLine: (line: number) => void;
  setPalette: (v: boolean) => void;
  setEventAt: (t: number | null) => void;
  setFormatOpen: (v: boolean) => void;
  openSearch: () => void;
  closeSearch: () => void;
  setSearch: (patch: Partial<Search>) => void;
  /** Correct one line. `field` says WHICH text: what was spoken, or its
      translation — under an English reading the editor edits the translation,
      because that is the text on screen and the one the excerpts quote. */
  editLine: (pid: string, id: number, text: string, field?: "text" | "en") => void;
  /** Find-and-replace across ONE transcript: every occurrence in every line,
      as one undoable gesture. Returns how many occurrences went. */
  /** `lang` is the READING, not a field: the sweep rewrites whatever each line
      is showing — its translation where it has one, its spoken text where it
      does not, exactly as lineText resolves it. It follows the reading for the
      same reason editLine does: replacing a name for anonymisation while
      reading English used to rewrite the SOURCE invisibly and leave the name
      standing in the translation that the excerpts, the exports and the AI
      payloads all carry. */
  replaceInTranscript: (pid: string, find: string, repl: string, only?: LineScope,
    lang?: Lang) => number;
  exportEdits: () => string;
  setAi: (patch: Partial<Ai>) => void;
  addFlags: (pid: string, flags: Record<number, Flag[]>, lines: Line[], scanned: string[], opts?: {
    /** a deliberate re-read: the run's lenses replace what the line already held under them */
    rescan?: boolean;
    /** the model that proposed these, for the "AI · model · date" each mark shows */
    model?: string;
    runId?: string;
  }) => Flag[];
  undoFlagRun: (runId: string) => void;
  addGrounds: (recs: Record<number, GroundRec>) => void;
  /** put grounding records back as they were before a run: null = none */
  restoreGrounds: (before: Record<number, GroundRec | null>, runId?: string) => void;
  /** a run's own way back (Ground's or a summary's) took effect: its row stays, marked */
  markDecisionUndone: (at: number) => void;
  /** D2 Reject on a mark: it goes, is remembered on its line so no re-scan or
      re-read brings it back, is one undo step, and writes a Decisions row */
  rejectMark: (pid: string, id: number, lens: string, quote: string) => void;
  /** Repairs the line that was READ: the scan quotes the text on screen, so a
      repair goes back to that same field — the translation under an English
      reading, the spoken line otherwise, exactly as editLine resolves it.
      Returns false when the quote is not in that text (an edit has since moved
      it), so the caller can say what happened instead of guessing. */
  applyFix: (pid: string, id: number, quote: string, fix: string, lang?: Lang) => boolean;
  logAiCall: (call: AiCall) => void;
  /** A run that reached OpenAI and did not come back — aborted, or failed after
      dispatch. The transcript went either way, so the log records it. */
  logAiIncomplete: (e: unknown, c: Pick<AiCall, "model" | "task" | "pid" | "lines" | "redactions" | "runId">) => void;
  exportAiLog: () => string;
  logDecision: (d: Omit<Decision, "at" | "undone"> & { at?: string }) => void;
  exportLedger: () => string;
  exportSections: () => string;
  exportCodebook: () => string;
  /** `named`: with a transcript_name column, for a file that can't be called by its name */
  exportTranscript: (pid: string, named?: boolean) => string;
  // events: imported against ONE transcript (the tab you right-clicked), never guessed
  importMarkers: (pid: string, rows: Record<string, string>[]) => { added: number; skipped: number; foreign: number };
  editMarker: (mid: number, label: string) => void;
  // hand-added event (the add-event modal); t is on the VIDEO clock, like imports
  addMarker: (pid: string, m: { t: number; code: string; label: string }) => void;
  // full edit through the same modal (time/type/text); t on the VIDEO clock
  updateMarker: (mid: number, m: { t: number; code: string; label: string }) => void;
  // rename a whole type: every event whose key is `from` gets code `to`
  renameMarkerType: (from: string, to: string) => void;
  setMarkerColor: (key: string, color: string) => void;
  deleteMarker: (mid: number) => void;
  // drop every event of one transcript; returns how many went (undoable)
  clearMarkers: (pid: string) => number;
  exportMarkers: () => string;
  // the Summary tab's text pane (per keystroke — no undo entry, like setNotes)
  setSummary: (pid: string, text: string) => void;
  setProjectNotes: (text: string) => void; // per keystroke — no undo entry, like setSummary
  setProjectName: (name: string) => void;
  setCodeGroups: (groups: CodeGroup[]) => void;
  setCodeAreas: (areas: CodeGroup[], fp: string) => void;
  markStretch: (st: Stretch) => void;
  unmarkStretch: (i: number) => void;
  /** false when nothing changed: that label is already on those lines */
  editStretch: (i: number, dim: string, value: string) => boolean;
  setStudyBrief: (pid: string, text: string) => void;
  clearStudyBrief: (pid: string) => void;
  setSubstBrief: (pid: string, text: string) => void;
  clearSubstBrief: (pid: string) => void;
  /** Write in every pending fix of one lens on one transcript — the
      contextualize run's "apply all" — as ONE undo entry. Returns how many
      lines changed. `skip` leaves the marks it picks pending, for review one
      by one ("all except these"). */
  applyFixes: (pid: string, lens: string, lang?: Lang, skip?: (f: Flag) => boolean) => number;
  /** a whole run's proposals, as ONE undoable gesture. Returns how many landed. */
  landSections: (pid: string, proposals: SectionProposal[], proposedBy: string, runId?: string) => number;
  setStretchStatus: (i: number, status: StretchStatus) => void;
  /** every candidate on this transcript accepted at once — one gesture */
  acceptSections: (pid: string) => number;
  /** the way out of a run nobody wanted (cf. deleteSegmentsBy). Deleting a
      REJECTED stretch also forgets it, so a re-run may propose it again. */
  deleteStretchesBy: (opts: { pid?: string; status: StretchStatus; runId?: string }) => number;
  setStretchColor: (value: string, color: string) => void;
  setCodePlan: (plan: CodePlanAction[]) => void;
  setCodeClusters: (clusters: CodeCluster[]) => void;
  /** Write a map shortcut's note on a card, outside undo (see keepNotes). */
  setClusterNote: (cid: number, note: ClusterNote) => void;
  /** turn a merge proposal down — the record wants the noes as much as the yeses */
  dismissCluster: (ci: number) => void;
  undoProposalRun: (runId: string) => void;
  /** a Find duplicates run lands: its proposals join the waiting ones (a pair
      already waiting is replaced by the fresh answer), one undo step */
  setMergeProposals: (ps: MergeProposal[], runId?: string) => void;
  /** Merge: the proposal's pair merges (survivor per `flipped`), one undo step with it */
  acceptMergeProposal: (key: string) => void;
  /** Reject: undoable, recorded, and the pair is not proposed again by either finder */
  rejectMergeProposal: (key: string) => void;
  flipMergeProposal: (key: string) => void;
  // a whole-map nudge (Adjust to zoom): every moved thing, ONE entry
  applyMapLayout: (chips: Record<string, { x: number; y: number }>,
    islands: Record<string, { x: number; y: number }>, moved: number, stage: MapStage) => void;
  // a drop that moved SEVERAL things at once (a multi-selection drag): every
  // position and every membership change, ONE undoable entry
  applyMapDrop: (d: {
    stage: MapStage;
    /**
     * Codes whose hand position is FORGOTTEN, so the packer places them: a
     * code that joined a container (it is appended after the members) or one
     * dropped on the catch-all pile. Everything else keeps the spot it was
     * dropped at — position and membership never both carry meaning.
     */
    tidy?: string[];
    chips?: Record<string, { x: number; y: number }>;
    islands?: Record<string, { x: number; y: number }>;
    reconcile?: { code: string; ci: number | null }[];
    themes?: { code: string; gi: number }[];
    // the AI areas view: ai = index into codeAreas, -1 = unassigned
    areas?: { code: string; ai: number }[];
  }) => void;
  reconcileDrop: (code: string, pos: { x: number; y: number }, targetCi: number | null,
    /** false when a caller batches several drops under its own ONE pushUndo */
    undoable?: boolean) => void;
  // Themes-stage drop: position + island membership, ONE entry. gi -1 = no island.
  // a reconcile run landing: clusters + actions + fresh layout, ONE entry
  // returns how many of the given clusters/actions it had to drop (see the
  // landing rule inside), so a receipt can count what actually landed
  applyReconcilePlan: (clusters: CodeCluster[], actions: CodePlanAction[], resetLayout: boolean,
    source?: DecisionSource, model?: string, runId?: string) => { clusters: number; actions: number; stale?: number; staleClusters?: number };
  // a Themes grouping run landing: islands + fresh layout, ONE entry
  applyThemeGroups: (groups: CodeGroup[]) => void;
  undoGroupRun: (run: GroupRun) => void;
  // wipe every hand-placed position: the packer lays the stage out fresh (one entry)
  resetMapLayout: (stage: MapStage) => boolean;
  // the whole cluster is applied as ONE undoable step
  applyCluster: (ci: number) => void;
  setLastPid: (pid: string) => void;
  addAnswer: (a: Omit<Answer, "aid" | "at">) => void;
  deleteAnswer: (aid: number) => void;
  exportAnswers: () => string;
  exportNotices: () => string;
  exportProject: () => string;
  openProject: (p: Project) => void;
  setPendingProject: (p: Project | null) => void;
  setSegmentRange: (sid: number, start: number, end: number) => void;
  /** the drag is over: a coding left exactly on its twin folds into it */
  endSegmentResize: () => void;
  /** per drag-move like setSegmentRange: the caller owns the one pushUndo */
  setStretchRange: (i: number, start: number, end: number) => void;
  /** as endSegmentResize, for sections */
  endStretchResize: () => void;
  deleteSegment: (sid: number) => void;
  // Bulk cleanup of a status across one transcript or all of them. Returns how
  // many went, so the caller can say it out loud.
  /** `runId`: only what that AI run landed — the receipt's "Undo this run" */
  deleteSegmentsBy: (opts: { pid?: string; status: Segment["status"]; runId?: string }) => number;
  setStatus: (sid: number, status: string) => void;
  /** D8: a transcript's candidate codings accepted at once — one undo step, one Decisions row */
  acceptCandidates: (sids: number[]) => number;
  // reconciliation's "remove": every accepted segment of the code is rejected in
  // one undoable step — the data stays in the file, the code goes quiet
  rejectCode: (code: string, why?: string, source?: DecisionSource, model?: string,
    /** false when the caller batches this under its own pushUndo (the revision plan's Accept all) */
    undoable?: boolean) => void;
  setNotes: (sid: number, notes: string) => void;
  setColor: (code: string, color: string) => void;
  // recolour every code so co-occurring codes differ; keepManual pins the
  // colours picked by hand. Returns how many colours changed.
  recolorCodes: (keepManual: boolean) => number;
  togglePin: (code: string) => void;
  refreshHotbar: () => void;
  pushUndo: (sectionRun?: string) => void;
  pushSelUndo: () => void;
  endSelGesture: () => void;
  undo: () => void;
  redo: () => void;
  renameCode: (code: string, newName: string, why?: string, source?: DecisionSource, model?: string,
    /** false when the caller batches this under its own pushUndo (tell-apart's merge-then-rename) */
    undoable?: boolean) => void;
  normalizeCodeCase: (style: "lower" | "capital") => string;
  deleteCode: (code: string, why?: string) => void;
  mergeCode: (from: string, into: string, why?: string, source?: DecisionSource, model?: string,
    /** false when the caller batches this under its own pushUndo (renameCode's collision path) */
    undoable?: boolean) => void;
  /** set a code aside (or bring it back) without touching its excerpts */
  setParked: (code: string, parked: boolean, why?: string) => void;
  /** the tail queue's verdict that changes nothing: I read this code and it stands */
  noteVerdict: (code: string, why?: string) => void;
  /** take one of those back — they changed nothing, so the history stack has nothing to give */
  retractVerdict: (at: number) => void;
  /** the distinguishing sentence: it defines BOTH codes, in one step */
  defineBoth: (a: string, b: string, def: string, source?: DecisionSource, model?: string) => void;
  setDef: (code: string, def: string, ai?: boolean) => void;
  /** a Draft definitions run landing: each draft waits on its code. Returns
      what the receipt has to say: the codes now waiting, the drafts not kept
      because they matched the definition already there, and the drafts not
      brought back because you had rejected that very text before. */
  landDefDrafts: (drafts: { code: string; def: string }[], model: { id: string; name: string }, runId?: string) =>
    { waiting: string[]; same: number; rejected: number };
  /** write a waiting draft as the definition; `edited` is the text after
      "Edit, then accept" (yours, unless it is the draft word for word) */
  acceptDefDraft: (code: string, edited?: string) => boolean;
  /** D8: the listed drafts accepted as written — one undo step, a row each */
  acceptDefDrafts: (codes: string[]) => number;
  rejectDefDraft: (code: string) => boolean;
  setFontSize: (n: number) => void;
  setSidebarFontSize: (n: number) => void;
  setUi: (patch: Partial<Ui>) => void;
  claimUnattributed: () => void;
  toggleTheme: () => void;
  setHotbarMode: (mode: "auto" | "pinned") => void;
  setZen: (v: boolean) => void;
  exportCSV: () => string;
}

const emptySel = (): Selection => ({ pid: null, anchor: null, head: null, lines: new Set() });

// Display units for the active transcript. When mergeLines is off these are
// one-line singletons, so the group-aware selection below reduces to per-line.
// anchor/head are the startId of the anchor/head group.
// One-entry cache: selectLine calls this per mousemove during a drag-select,
// and re-merging a 1000-line transcript per pixel was real time. The inputs
// are all replaced copy-on-write, so identity comparison is exact.
let groupsCache: { lines: Line[]; merge: boolean; gap: number | null; groups: Group[] } | null = null;
function groupsOf(s: State): Group[] {
  const t = s.transcripts[s.active];
  if (!t) return [];
  const gap = s.ui.mergeGapOn ? s.ui.mergeGap : null;
  if (groupsCache && groupsCache.lines === t.lines && groupsCache.merge === s.ui.mergeLines && groupsCache.gap === gap)
    return groupsCache.groups;
  const groups = mergeGroups(t.lines, s.ui.mergeLines, gap);
  groupsCache = { lines: t.lines, merge: s.ui.mergeLines, gap, groups };
  return groups;
}
const groupIdxOf = (gs: Group[], lineId: number) => gs.findIndex((g) => lineId >= g.startId && lineId <= g.endId);
function idsBetween(gs: Group[], i: number, j: number): number[] {
  const [lo, hi] = i < j ? [i, j] : [j, i];
  const out: number[] = [];
  for (let k = lo; k <= hi; k++) out.push(...gs[k].ids);
  return out;
}

// The selection rides in the snapshot too: undoing a code also puts back the lines it was
// applied to, and a selection change is itself undoable. `active` rides along as well --
// WITHOUT it, tab identity had to be inferred from selection.pid, which is null for an
// EMPTY selection. Undo could then follow a selection INTO a tab but never restore "no
// selection" BACK to one: the entry was consumed, nothing changed on screen, and
// savedSelections still held the selection it was supposed to remove -- which then
// resurrected itself the next time you opened that tab, with no undo left to kill it.
// The selection's Set is copied to an array (it's the one thing callers mutate a
// copy of); everything else is held BY REFERENCE — every store action already
// replaces these slices copy-on-write, so a snapshot is structural sharing, not a
// serialization. (The stacks used to hold JSON strings: at a few thousand
// segments that was ~half a megabyte of stringify per click, times a cap of 80.)
interface Snap {
  sectionRun?: string;
  kind?: undefined;
  segments: Segment[]; codebook: State["codebook"]; hotbar: State["hotbar"]; hotbarCache?: string[];
  active: string; markers: Marker[]; aiGrounds: Record<number, GroundRec>;
  markerColors: Record<string, string>;
  codeGroups: CodeGroup[]; codeAreas: CodeGroup[]; codeAreasFp: string;
  codePlan: CodePlanAction[]; codeClusters: CodeCluster[];
  mergeProposals?: State["mergeProposals"];
  mapPositions: StageLayout; mapIslandPos: StageLayout; stretches: Stretch[];
  ledgerLen: number; ledgerUndone?: boolean[];
  sel: { pid: string | null; anchor: number | null; head: number | null; lines: number[] };
  /** creation order; absent on entries made before notes were tracked */
  seq?: number;
}
interface LineSnap { kind: "line"; pid: string; id: number; line: Line; flags: LineFlags | null;
  /** only on a verdict's entry (rejectMark), whose Decisions row Ctrl+Z must mark */
  ledgerLen?: number; ledgerUndone?: boolean[];
  /** a Reject's entry: restoring it puts this one mark back (`back`) or
      rejects it again (the redo), leaving the rest of the record as it is now */
  // `text`: the reading the verdict was given on
  mark?: { span: Flag; rec: { lens: string; quote: string; fix?: string }; back: boolean; text: string } }
// A gesture that rewrote SEVERAL lines at once (find-and-replace across a
// transcript) is ONE thing the researcher did, so it is one thing to undo.
// Same payload as a line entry, a list of them — the full snapshot cannot
// serve here, because it deliberately does not carry transcripts.
interface LinesSnap { kind: "lines"; pid: string; entries: LineSnap[] }
interface FlagsSnap { kind: "flags"; runId?: string; records: Record<string, LineFlags | null> }
type UndoEntry = Snap | LineSnap | LinesSnap | FlagsSnap;

// Consecutive requests share the state before the FIRST read of each line.
// The receipt's undo has no runId here: it is a separate gesture.
function flagHistory(s: State, keys: string[], runId?: string) {
  const stack = [...s.undoStack];
  const top = stack.at(-1);
  const records: FlagsSnap["records"] = {};
  for (const key of keys) records[key] = s.aiFlags[key] ?? null;
  if (runId && top?.kind === "flags" && top.runId === runId) {
    stack.pop();
    Object.assign(records, top.records);
  }
  stack.push({ kind: "flags", runId, records });
  return { undoStack: stack.slice(-UNDO_CAP), selRun: false };
}
// Every snapshot gets the next number; setNotes records, per sid, the number of
// the newest snapshot at the time of typing (see restore). Session-only, like
// the history itself.
let snapSeq = 0;
const typedAt = new Map<number, number>();
function snapshot(s: State): Snap {
  return {
    seq: ++snapSeq,
    segments: s.segments, codebook: s.codebook, hotbar: s.hotbar, hotbarCache: s.hotbarCache, active: s.active,
    markers: s.markers,
    // grounding rides with the segments it belongs to: deleting a segment drops
    // its grounding, and an undo that brought the segment back without it made
    // the researcher pay for the same AI call twice
    aiGrounds: s.aiGrounds, markerColors: s.ui.markerColors,
    // the Code map's state rides too: undoing a verdict must put the proposal
    // back on the canvas, and a layout move is as undoable as anything else
    // (positions are session-only data, but they share this one history)
    codeGroups: s.codeGroups, codeAreas: s.codeAreas, codeAreasFp: s.codeAreasFp,
    codePlan: s.codePlan, codeClusters: s.codeClusters, mergeProposals: s.mergeProposals,
    mapPositions: s.mapPositions, mapIslandPos: s.mapIslandPos,
    stretches: s.stretches,
    // not the ledger rows themselves — their length and reversal flags. Length
    // tells restore which later rows did not exist yet; the flags are necessary
    // because a redo snapshot can contain a reversed row between live ones.
    ledgerLen: s.ledger.length,
    ledgerUndone: s.ledger.map((d) => !!d.undone),
    sel: { pid: s.selection.pid, anchor: s.selection.anchor, head: s.selection.head, lines: [...s.selection.lines] },
  };
}
// Text edits get a TARGETED undo entry (kind:"line") instead of a full snapshot:
// the snapshot above deliberately omits transcripts/aiFlags, and 80 copies of a
// whole transcript would not be a stack, it would be a memory leak. The entry
// holds the one line (with its orig) and the line's AI-flag record, so undoing
// an applyFix brings back both the wording and the mark it consumed.
function lineEntry(s: State, pid: string, id: number): LineSnap | null {
  const line = s.transcripts[pid]?.lines.find((l) => l.id === id);
  if (!line) return null;
  return { kind: "line", pid, id, line, flags: s.aiFlags[`${pid}:${id}`] ?? null };
}
function restoreLine(get: () => State, set: (p: Partial<State>) => void,
  o: { pid: string; id: number; line: Line; flags: LineFlags | null }) {
  const t = get().transcripts[o.pid];
  // the whole restore is gated on the line still existing — a half-restore that
  // skipped the text but wrote the flags would persist an orphan aiFlags record
  // keyed to a transcript that's gone
  if (!t || !t.lines.some((l) => l.id === o.id)) return;
  const lo = o as Partial<LineSnap>;
  if (lo.mark) { restoreMark(get, set, o.pid, o.id, lo.mark, lo); return; }
  set({ transcripts: { ...get().transcripts, [o.pid]: { lines: t.lines.map((l) => l.id === o.id ? o.line : l) } } });
  const flags = { ...get().aiFlags };
  const key = `${o.pid}:${o.id}`;
  if (o.flags) flags[key] = o.flags; else delete flags[key];
  set({ aiFlags: flags });
  if (lo.ledgerLen !== undefined) set({ ledger: ledgerAt(get().ledger, lo.ledgerLen, lo.ledgerUndone) });
  // a line entry doesn't snapshot `active` the way full snapshots do — navigate
  // to the edited transcript so the undo is never a silent off-screen change.
  // A CLOSED tab is the sharper case: the transcript is still loaded (closeTab
  // keeps the data), so the text does change — off-screen, with nothing but
  // "Undone" said about it. Put its tab back and go there; the whole promise of
  // this line is that you SEE what the undo did.
  if (get().active === o.pid) return;
  if (get().tabs.includes(o.pid)) set({ active: o.pid });
  else get().openTab(o.pid);
}
// A Reject undone or redone. Only the one mark moves, against the record as it
// is now; the text never changed, so there is nowhere to navigate to (the
// verdict may have been given in Assist, which must stay on screen).
function restoreMark(get: () => State, set: (p: Partial<State>) => void, pid: string, id: number,
  m: NonNullable<LineSnap["mark"]>, lo: Partial<LineSnap>) {
  const key = `${pid}:${id}`;
  const cur = facing(get().aiFlags[key], m.text);
  if (cur) {
    // a substitution's record carries its replacement: two rejected
    // replacements of one quote are two records, and only this one moves
    const same = (r: { lens: string; quote: string; fix?: string }) =>
      r.lens === m.rec.lens && r.quote === m.rec.quote && r.fix === m.rec.fix;
    // a span, though, is one per quote and lens: undoing a reject puts its mark
    // back in place of a later replacement, which has not been rejected and
    // which the next scan can bring back
    const isSpan = (x: Flag) => (x.lens ?? "transcription") === m.rec.lens && x.quote === m.rec.quote;
    const rejected = m.back ? (cur.rejected ?? []).filter((r) => !same(r)) : [...(cur.rejected ?? []).filter((r) => !same(r)), m.rec];
    const spans = m.back ? [...cur.spans.filter((x) => !isSpan(x)), m.span] : cur.spans.filter((x) => !isSpan(x));
    const { rejected: _drop, ...rest } = cur;
    void _drop;
    set({ aiFlags: { ...get().aiFlags, [key]: { ...rest, spans, ...(rejected.length ? { rejected } : {}) } } });
  }
  if (lo.ledgerLen !== undefined) set({ ledger: ledgerAt(get().ledger, lo.ledgerLen, lo.ledgerUndone) });
}
// The two halves of a history step, for every entry kind: what the CURRENT
// state would have to be restored to (the entry that goes on the other stack),
// and putting an entry's state back.
function inverse(s: State, o: UndoEntry): UndoEntry {
  if (o.kind === "flags") return { ...o, records: Object.fromEntries(
    Object.keys(o.records).map((key) => [key, s.aiFlags[key] ?? null])) };
  if (o.kind === "line") {
    const back = lineEntry(s, o.pid, o.id) ?? o;
    return o.ledgerLen === undefined ? back
      : { ...back, ledgerLen: s.ledger.length, ledgerUndone: s.ledger.map((d) => !!d.undone),
        ...(o.mark ? { mark: { ...o.mark, back: !o.mark.back } } : {}) };
  }
  if (o.kind === "lines") {
    return { kind: "lines", pid: o.pid, entries: o.entries.map((e) => lineEntry(s, e.pid, e.id) ?? e) };
  }
  return { ...snapshot(s), sectionRun: o.sectionRun };
}
// The ledger as a history entry left it: rows logged after it are marked
// undone, not deleted; earlier rows get the exact flags it recorded.
function ledgerAt(ledger: Decision[], len: number, undoneFlags?: boolean[]): Decision[] {
  return ledger.map((d, i) => {
    // "kept" and "to code more" changed no state — they are a record of
    // having LOOKED, and no undo of some other action reverses that
    if (INERT_DECISIONS.has(d.kind) || OUTSIDE_UNDO.has(d.kind)) return d;
    const undone = i >= len ? true : undoneFlags?.[i] ?? false;
    return !!d.undone === undone ? d : { ...d, undone };
  });
}
function applyEntry(get: () => State, set: (p: Partial<State>) => void, o: UndoEntry) {
  if (o.kind === "line") restoreLine(get, set, o);
  else if (o.kind === "lines") for (const e of o.entries) restoreLine(get, set, e);
  else if (o.kind === "flags") {
    const aiFlags = { ...get().aiFlags };
    for (const [key, rec] of Object.entries(o.records)) {
      if (rec) aiFlags[key] = rec; else delete aiFlags[key];
    }
    set({ aiFlags });
  } else restore(get, set, o);
}

// The survivor auto-picks itself: the member with the most accepted excerpts
// (the name still comes from the halo title / newName; this only chooses the
// merge target and the fallback display name). A `preferred` survivor wins
// when it is a member — the AI's focus answer and a persisted plan both carry
// a deliberate choice of merge DIRECTION that evidence-count must not invert.
export function bestSurvivor(s: State, codes: string[], preferred?: string): string {
  if (preferred && codes.includes(preferred)) return preferred;
  let best = codes[0], bestN = -1;
  for (const c of codes) {
    const n = s.segments.filter((x) => norm(x.code) === norm(c) && x.status === "accepted").length;
    if (n > bestN) { best = c; bestN = n; }
  }
  return best;
}

// Every cluster that enters the store from OUTSIDE a live gesture (project
// open, persisted-session rehydration, migration) passes through here: dead
// members drop, thin clusters drop, and the survivor policy applies with the
// persisted choice preserved when still valid. A code you set aside is off the
// map, so it leaves its capsule too: drawn nowhere, it was merged away all the
// same when you accepted the codes you could see.
// Session-scoped and monotonic: ids only have to be unique among the clusters
// alive at one time, and they are never exported as a promise to anything else.
// Seeded past whatever a loaded project already carries.
let nextCid = 1;
export function stampCids(clusters: CodeCluster[], opts: { fromFile?: boolean } = {}): CodeCluster[] {
  for (const c of clusters) if (c.cid !== undefined && c.cid >= nextCid) nextCid = c.cid + 1;
  // A whole set arriving FROM A FILE with no ids at all is a pre-cid layout,
  // and its hand-placed capsule positions are keyed by INDEX ("halo:0"…).
  // Those clusters take their index as their id, so every capsule keeps the
  // spot it was given — fresh monotonic ids here would shear the arrangement
  // one last time on the way in, which is the very bug ids exist to end.
  // Only for file loads: a mid-session set with no ids is new proposals, and
  // those must never take an index that a stale stored position still names.
  if (opts.fromFile && clusters.length && clusters.every((c) => c.cid === undefined)) {
    if (clusters.length > nextCid) nextCid = clusters.length;
    return clusters.map((c, i) => ({ ...c, cid: i }));
  }
  return clusters.map((c) => (c.cid === undefined ? { ...c, cid: nextCid++ } : c));
}

export function normalizeClusters(s: State, clusters: CodeCluster[]): CodeCluster[] {
  return clusters
    .map((c) => ({ ...c, codes: c.codes.filter((k) => Object.hasOwn(s.codebook, k) && !s.codebook[k].parked) }))
    .filter((c) => c.codes.length >= 2)
    .map((c) => ({ ...c, survivor: bestSurvivor(s, c.codes, c.survivor) }));
}

// Code-keyed side tables (map placements) follow their code through a rename:
// the map's hand-placed spots are the researcher's own work, and a rename that
// orphans them throws that work away silently.
// apply a transform to EVERY view's layout, so adding a view cannot silently
// drop its positions from a rename or a casing sweep
const mapLayouts = (l: StageLayout, f: (rec: Record<string, { x: number; y: number }>) => Record<string, { x: number; y: number }>): StageLayout =>
  Object.fromEntries(Object.entries(l).map(([k, rec]) => [k, f(rec)])) as StageLayout;

const renameKey = <T,>(rec: Record<string, T>, from: string, to: string): Record<string, T> =>
  from in rec ? Object.fromEntries(Object.entries(rec).map(([k, v]) => [k === from ? to : k, v])) : rec;

const dropKey = <T,>(rec: Record<string, T>, k: string): Record<string, T> =>
  k in rec ? Object.fromEntries(Object.entries(rec).filter(([x]) => x !== k)) : rec;

// Every write to the theme groups or the areas goes through here. An island you
// moved is remembered under its group's key, `island:<row>` or `area:<name>`,
// and both change under it: dissolving a group moves the later rows up, and a
// rename changes the name. Each island keeps the spot you gave IT; a group left
// empty goes, and its spot with it.
function regroup(s: State, next: { codeGroups?: CodeGroup[]; codeAreas?: CodeGroup[] }) {
  const follow = (pos: StageLayout[MapStage], key: (g: CodeGroup, i: number) => string,
    before: CodeGroup[], after: CodeGroup[]) => {
    const out = { ...pos };
    const left = before.map((g, i) => ({ g, at: pos[key(g, i)] }));
    before.forEach((g, i) => { delete out[key(g, i)]; });
    after.forEach((g, j) => {
      // the same members under a new name, else the same name with new members
      const same = left.findIndex((b) => b.g.codes === g.codes);
      const i = same >= 0 ? same : left.findIndex((b) => b.g.name === g.name);
      if (i < 0) return;
      const [{ at }] = left.splice(i, 1);
      if (at) out[key(g, j)] = at;
    });
    return out;
  };
  const codeGroups = (next.codeGroups ?? s.codeGroups).filter((g) => g.codes.length > 0);
  const codeAreas = (next.codeAreas ?? s.codeAreas).filter((g) => g.codes.length > 0);
  return { codeGroups, codeAreas, mapIslandPos: { ...s.mapIslandPos,
    themes: follow(s.mapIslandPos.themes, (_, i) => `island:${i}`, s.codeGroups, codeGroups),
    areas: follow(s.mapIslandPos.areas, (g) => `area:${g.name}`, s.codeAreas, codeAreas) } };
}

// A grounding was judged against the code's definition as well as its excerpt
// (renderGroundChunk sends both), so a new definition leaves it stale. Marked
// the way a recode marks it, by a hash that no longer matches (hashLine never
// returns ""): the quotes stay in the file, and Ground codes counts the record
// as one to redo. Spread into the same set() that writes `next`.
function staleGrounds(s: State, next: State["codebook"]): Partial<State> {
  const changed = new Set(Object.keys(next).filter((c) =>
    Object.hasOwn(s.codebook, c) && s.codebook[c].def !== next[c].def));
  if (!changed.size) return {};
  let grounds: State["aiGrounds"] | null = null;
  for (const x of s.segments) {
    const g = s.aiGrounds[x.sid];
    if (!g || !g.hash || !changed.has(x.code)) continue;
    (grounds ??= { ...s.aiGrounds })[x.sid] = { ...g, hash: "" };
  }
  return grounds ? { aiGrounds: grounds } : {};
}

// The merge itself, silent: no pushUndo, no announce — mergeCode wraps it for
// the single-pair path, applyCluster composes several under ONE history entry.
// Two codings collapsing into one row: the coding is the same, but both notes
// still belong to the excerpt. A previous collapse may already have carried
// this whole note across.
const withNote = (kept: Segment, gone: Segment): Segment =>
  gone.notes?.trim() && !`\n${kept.notes ?? ""}\n`.includes(`\n${gone.notes}\n`)
    ? { ...kept, notes: kept.notes ? kept.notes + "\n" + gone.notes : gone.notes } : kept;

// Rows an edit has made identical become one, the first, with every note.
// status IS part of the identity: a span may carry the same code from the same
// coder both accepted and rejected, and folding those would silently delete a
// "no" that was recorded. NUL-joined, like segKey and for the same reason: a
// code or coder name CONTAINING "|" must not collide two distinct rows.
function foldTwins(segments: Segment[]): Segment[] {
  const out = new Map<string, Segment>();
  for (const x of segments) {
    const key = [x.pid, x.start, x.end, norm(x.code), x.proposedBy, x.status].join("\u0000");
    const kept = out.get(key);
    out.set(key, kept ? withNote(kept, x) : x);
  }
  return [...out.values()];
}

// And for events, by the rule that refuses adding one twice; one a recorder
// wrote more beside is not the same event.
function foldMarkers(list: Marker[]): Marker[] {
  const seen = new Set<string>();
  return list.filter((m) => {
    const k = JSON.stringify([markerIdent(m), m.detail]);
    return !seen.has(k) && !!seen.add(k);
  });
}

// The same for sections: an edit that leaves one on the lines and label of
// another keeps one of them, and a settled one answers a proposal still waiting.
// A rejection is memory, drawn nowhere, and never a duplicate.
function foldSections(list: State["stretches"]): State["stretches"] {
  const settled = (x: State["stretches"][number]) => x.status !== "candidate";
  return list.filter((x, i) => x.status === "rejected" || !list.some((y, j) => j !== i && y.status !== "rejected"
    && y.pid === x.pid && y.start === x.start && y.end === x.end && y.dim === x.dim && y.value === x.value
    && (settled(y) === settled(x) ? j < i : settled(y))));
}

function mergeInto(get: () => State, set: (p: Partial<State>) => void, from: string, into: string) {
  if (norm(from) === norm(into)) return;
  const s = get();
  if (!Object.hasOwn(s.codebook, from) || !Object.hasOwn(s.codebook, into)) return;
  const cb = { ...s.codebook }; delete cb[from];
  if (!cb[into].def && s.codebook[from].def)
    cb[into] = { ...cb[into], def: s.codebook[from].def, defAi: s.codebook[from].defAi };
  // live work folded into a code set aside (renaming onto its name does this)
  // would leave every list you code from without a word: the code comes back
  if (cb[into].parked && !s.codebook[from].parked) cb[into] = { ...cb[into], parked: undefined };
  set({
    // the survivor may have just inherited a definition
    ...staleGrounds(s, cb),
    codebook: cb,
    segments: foldTwins(s.segments.map((x) => norm(x.code) === norm(from) ? { ...x, code: into } : x)),
    hotbar: { ...s.hotbar, pinned: s.hotbar.pinned.filter((c) => c !== from) },
    ...regroup(s, {
      codeAreas: s.codeAreas.map((g) => ({ ...g, codes: g.codes.filter((c) => c !== from) })),
      codeGroups: s.codeGroups.map((g) => ({ ...g, codes: g.codes.filter((c) => c !== from) })) }),
    codePlan: s.codePlan.filter((a) => a.code !== from && a.into !== from),
    codeClusters: s.codeClusters
      .map((c) => ({ ...c, codes: c.codes.filter((x) => x !== from) }))
      .filter((c) => c.survivor !== from && c.codes.length >= 2),
    mergeProposals: s.mergeProposals.filter((p) => p.from !== from && p.into !== from),
    // the dead name's hand-placed spot goes too, or a future code that happens
    // to reuse the name inherits a position nobody gave it
    mapPositions: mapLayouts(s.mapPositions, (rec) => dropKey(rec, from)),
  });
}

// The rename itself, silent: no pushUndo, no ledger row — renameCode wraps it,
// applyCluster composes it under the capsule's ONE history entry. EVERY slice
// that speaks code names moves together; a partial copy of this list is how a
// renamed survivor fell off its area shelf and lost its hand position.
function renameInto(get: () => State, set: (p: Partial<State>) => void, code: string, name: string) {
  const s = get();
  const cb: State["codebook"] = Object.create(null);
  for (const k of Object.keys(s.codebook)) cb[k === code ? name : k] = s.codebook[k];
  set({
    codebook: cb,
    segments: s.segments.map((x) => norm(x.code) === norm(code) ? { ...x, code: name } : x),
    hotbar: { ...s.hotbar, pinned: s.hotbar.pinned.map((c) => c === code ? name : c) },
    codeGroups: s.codeGroups.map((g) => ({ ...g, codes: g.codes.map((c) => c === code ? name : c) })),
    codeAreas: s.codeAreas.map((g) => ({ ...g, codes: g.codes.map((c) => c === code ? name : c) })),
    codePlan: s.codePlan.map((a) => ({ ...a,
      code: a.code === code ? name : a.code,
      ...(a.into === code ? { into: name } : {}) })),
    mergeProposals: s.mergeProposals.map((p) => ({ ...p,
      from: p.from === code ? name : p.from, into: p.into === code ? name : p.into }))
      .filter((p) => p.from !== p.into),
    codeClusters: s.codeClusters.map((c) => ({ ...c,
      survivor: c.survivor === code ? name : c.survivor,
      codes: c.codes.map((x) => x === code ? name : x),
      // the glimpse still describes the same members under a new name
      ...(c.descCodes ? { descCodes: c.descCodes.map((x) => x === code ? name : x) } : {}),
      ...(c.againstCodes ? { againstCodes: c.againstCodes.map((x) => x === code ? name : x) } : {}) })),
    // the map's hand-placed spots are keyed by code name: miss this and
    // a rename silently throws the researcher's layout away
    // map over the slots, never list them: a new view's layout would
    // otherwise be thrown away on the next rename, exactly as this
    // comment's older twin warned
    mapPositions: mapLayouts(s.mapPositions, (rec) => renameKey(rec, code, name)),
  });
}

function restore(get: () => State, set: (p: Partial<State>) => void, o: Snap) {
  const cur = get();
  // Typing a note pushes no undo entry, so a note typed AFTER this snapshot was
  // taken is outside the history and must survive the undo. A note written BY
  // an undoable action (a merge joining two notes, an accepted import update)
  // is inside it: the snapshot's note wins there. typedAt says which.
  const notes = new Map(cur.segments.map((x) => [x.sid, x.notes]));
  const segments = o.segments.map((x) => {
    const live = notes.get(x.sid);
    const typedAfter = o.seq !== undefined && (typedAt.get(x.sid) ?? -1) >= o.seq;
    return live === undefined || live === x.notes || !typedAfter ? x : { ...x, notes: live };
  });
  // the pins are history; auto or pinned is a setting nothing undoable changes
  const hotbar = { ...o.hotbar, mode: cur.hotbar.mode };
  const next = { ...cur, segments, codebook: o.codebook, hotbar };
  let sel: Selection = o.sel
    ? { pid: o.sel.pid, anchor: o.sel.anchor, head: o.sel.head, lines: new Set<number>(o.sel.lines) }
    : cur.selection; // a snapshot from before selections were tracked

  // The tab may have been CLOSED since the snapshot. Drop a selection that points into it:
  // applyCode trusts selection.pid and the digit hotkeys only check lines.size, so a live
  // selection on a closed tab writes segments onto a transcript that isn't on screen.
  if (sel.pid && !cur.tabs.includes(sel.pid)) sel = emptySel();
  const active = o.active && (!isTranscriptView(o.active) || cur.tabs.includes(o.active))
    ? o.active : cur.active;

  // Crossing tabs here bypasses setActive(), which is what stashes the outgoing tab's
  // selection and parks the incoming one. Do its bookkeeping by hand, or the parked copy
  // goes stale and reappears next time you visit that tab.
  const saved = { ...cur.savedSelections };
  if (active !== cur.active) saved[cur.active] = cur.selection; // park what we leave
  if (isTranscriptView(active)) saved[active] = sel;            // and what we restore, EMPTY OR NOT

  set({
    segments, codebook: o.codebook, hotbar,
    // a snapshot from before events existed carries none — keep what's on screen
    // rather than wiping the transcript's markers on an old undo entry
    markers: o.markers ?? cur.markers,
    // both added after snapshots existed — an older entry carries neither, and
    // wiping live data on an old undo entry is worse than not restoring it
    aiGrounds: o.aiGrounds ?? cur.aiGrounds,
    // map data joined the snapshot later still — same old-entry guard
    codeGroups: o.codeGroups ?? cur.codeGroups,
    codeAreas: o.codeAreas ?? cur.codeAreas,
    codeAreasFp: o.codeAreasFp ?? cur.codeAreasFp,
    stretches: o.stretches ?? cur.stretches,
    codePlan: o.codePlan ?? cur.codePlan,
    codeClusters: o.codeClusters ? keepNotes(o.codeClusters, cur.codeClusters) : cur.codeClusters,
    mergeProposals: o.mergeProposals ?? cur.mergeProposals,
    mapPositions: o.mapPositions ?? cur.mapPositions,
    mapIslandPos: o.mapIslandPos ?? cur.mapIslandPos,
    // Decisions logged after this snapshot are marked undone, not deleted. For
    // rows that already existed, the exact flags matter: a redo can restore a
    // live row followed by a reversed one. The length-only branch keeps an old
    // in-memory snapshot usable; one from before the ledger leaves it alone.
    ledger: typeof o.ledgerLen === "number" ? ledgerAt(cur.ledger, o.ledgerLen, o.ledgerUndone) : cur.ledger,
    ui: o.markerColors ? { ...cur.ui, markerColors: o.markerColors } : cur.ui,
    // a step that changed the codes puts the tiles back too; any other leaves them be
    hotbarCache: steadyHotbar(next, o.codebook === cur.codebook ? cur.hotbarCache : o.hotbarCache ?? cur.hotbarCache),
    selection: sel, active, savedSelections: saved,
    // One cache must own the scroll after a tab change, or the tab's remembered anchor
    // (restored in a rAF) races the selection-follow (synchronous) and wins -- landing you
    // nowhere near what you just undid. `jump` is that ownership token; the positioning
    // effect defers to it.
    jump: active !== cur.active && sel.pid && sel.head !== null
      ? { pid: sel.pid, line: sel.head } : cur.jump,
  });
}

// Grounding is keyed by sid, and three paths (delete a code, merge codes, claim
// unattributed work) drop segments wholesale. Left alone those records sit in
// localStorage forever, keyed to segments nobody can reach — and the store
// already has a quota-failure banner. Call after any bulk segment removal.
function pruneGrounds(s: State): Partial<State> {
  const live = new Set(s.segments.map((x) => String(x.sid)));
  const kept = Object.entries(s.aiGrounds).filter(([sid]) => live.has(sid));
  return kept.length === Object.keys(s.aiGrounds).length ? {} : { aiGrounds: Object.fromEntries(kept) };
}

// Where a tab GOES when it (re)appears. Appending was wrong for a pinned
// transcript: closing one keeps the pin, so reopening it showed a pin icon on a
// tab sitting after every unpinned tab. The pinned group owns the front, in pin
// order — the same invariant togglePinTab and moveTab maintain.
function placeTab(s: State, pid: string): string[] {
  if (s.tabs.includes(pid)) return s.tabs;
  if (!s.pinnedTabs.includes(pid)) return [...s.tabs, pid];
  const front = s.pinnedTabs.filter((p) => p === pid || s.tabs.includes(p));
  return [...front, ...s.tabs.filter((t) => !front.includes(t))];
}

/** Where Escape and N go from Notes: the transcript you were last on while its
    tab is still open — leaving Notes must not reopen one you closed. */
export const backFromNotes = (s: Pick<State, "tabs" | "lastPid">) =>
  s.tabs.includes(s.lastPid) ? s.lastPid : s.tabs[0] || "browse";

// a citation ref is "<pid>:2-3" or "<pid>@0:12:30" — rewrite only the pid part,
// and only on an exact match, so a transcript whose name is a prefix of another's
// is left alone
const renameRef = (ref: string, from: string, to: string) =>
  ref.startsWith(`${from}:`) || ref.startsWith(`${from}@`) ? to + ref.slice(from.length) : ref;

/** how many codings a code carries right now, any status — the size of a decision */
const countCode = (s: State, code: string) =>
  s.segments.filter((x) => norm(x.code) === norm(code)).length;

function hotbarCodes(s: State): string[] {
  // a pinned parked code stays pinned (unparking must not cost you the pin) but
  // never reaches the hotbar, or a digit key would apply a code you set aside
  if (s.hotbar.mode === "pinned") return s.hotbar.pinned.filter((c) => !s.codebook[c]?.parked).slice(0, 9);
  const count: Record<string, number> = Object.create(null);
  s.segments.filter((x) => x.status === "accepted").forEach((x) => { count[x.code] = (count[x.code] || 0) + 1; });
  return liveCodes(s.codebook).sort((a, b) => (count[b] || 0) - (count[a] || 0)).slice(0, 9);
}

// The digit keys must not move under a coder's hand: re-sorting by usage is the
// refresh tile's job. Codes already on the hotbar keep their places, and usage
// only decides who takes a free one.
function steadyHotbar(s: State, was: string[]): string[] {
  if (s.hotbar.mode === "pinned") return hotbarCodes(s);
  const live = new Set(liveCodes(s.codebook));
  const kept = [...new Set(was)].filter((c) => live.has(c));
  return [...kept, ...hotbarCodes(s).filter((c) => !kept.includes(c))].slice(0, 9);
}

// The study's half of `ui`, kept per project: the speaker map and colour
// choices (they travel with a project file, see exportProject), which text the
// study is read in (it decides what excerpts and exports say), and where its
// map's camera was left. Every other ui field is the person's.
const PROJECT_UI = ["speakerColors", "speakerWeight", "speakerFocus", "markerColors", "stretchColors",
  "lang", "mapViewport"] as const;

// What a project is called until someone names it: the first is plain, later
// ones are numbered (projects.ts picks the number). A name of this shape still
// reads as "not named yet" — the export asks for a real one, and a project
// holding nothing else is still blank.
export const UNTITLED = "Untitled project";
// only the names this scheme makes (2, 3, … — no 0, 1 or leading zeros): a
// project someone renamed "Untitled project 0" was named by them
export const UNTITLED_RE = /^Untitled project(?: ([2-9]|[1-9]\d+))?$/i; // group 1: its number
export const isUntitled = (name: string) => !name.trim() || UNTITLED_RE.test(name.trim());

// wipe the workspace, keep the person: ui prefs (coder name, theme, fonts),
// the AI model and lenses, and the hotbar's mode survive; everything
// project-shaped resets — including the speaker map, which belongs to the
// study (see exportProject): a lingering "P is quiet" from study A would
// silently apply to study B's "P" — and the redaction terms: they are study
// A's participants' names, and must not sit in study B's settings or travel
// out in its project file
function blankProject(s: State) {
  return {
    transcripts: {}, segments: [], codebook: {}, extSegRows: [], tabs: [], pinnedTabs: [],
    active: "browse", hotbar: { mode: s.hotbar.mode, pinned: [] }, hotbarCache: [],
    ai: { ...s.ai, redactTerms: [] },
    video: {}, aiFlags: {}, aiGrounds: {}, aiLog: [], ledger: [], markers: [], summaries: {}, projectNotes: "", projectName: "", codeGroups: [], codeAreas: [], codeAreasFp: "", stretches: [], studyBrief: {}, substBrief: {}, codePlan: [], codeClusters: [], mergeProposals: [], mapPositions: emptyLayout(), mapIslandPos: emptyLayout(), lastPid: "",
    answers: [], nextAid: 1,
    // speakerFocus cleared with them: a stale focus name matching a speaker in
    // the NEXT study would silently dim everyone else there
    ui: { ...s.ui, speakerColors: {}, speakerWeight: {}, speakerFocus: {}, markerColors: {}, stretchColors: {},
      lang: "source", mapViewport: null },
    selection: emptySel(), savedSelections: {}, undoStack: [], redoStack: [], selRun: false,
    jump: null, search: NO_SEARCH, paletteOpen: false, eventAt: null,
    pendingImports: [], pendingProject: null, pendingSegUpdates: [], pendingImportSign: null, pendingCoderAsk: false,
    nextSid: 1, nextMid: 1,
  } satisfies Partial<State>;
}

/** why the saved project could not be opened at boot, if it could not */
export let bootError: unknown = null;

export const useStore = create<State>()(
  persist(
    (set, get) => ({
      transcripts: {}, segments: [], codebook: {}, extSegRows: [],
      tabs: [], pinnedTabs: [], active: "browse",
      hotbar: { mode: "auto", pinned: [] }, hotbarCache: [],
      video: {}, ui: { ...DEFAULT_UI },
      ai: { model: DEFAULT_MODEL, redactTerms: [], lenses: ["transcription"] }, aiFlags: {}, aiGrounds: {}, aiLog: [], ledger: [], markers: [], summaries: {}, projectNotes: "", projectName: "", codeGroups: [], codeAreas: [], codeAreasFp: "", stretches: [], studyBrief: {}, substBrief: {}, codePlan: [], codeClusters: [], mergeProposals: [], mapPositions: emptyLayout(), mapIslandPos: emptyLayout(), lastPid: "",
      selection: emptySel(), savedSelections: {}, undoStack: [], redoStack: [], selRun: false, nextSid: 1, nextMid: 1, jump: null, paletteOpen: false, eventAt: null, formatOpen: false,
      answers: [], nextAid: 1,
      search: NO_SEARCH,
      pendingImports: [], pendingProject: null, pendingSegUpdates: [], pendingImportSign: null, pendingCoderAsk: false, saveFailed: false, overtaken: false,

      newProject: (name = "") => {
        // a project cleared in place (no saving, so no other key) takes its
        // interrupted-request marks with it, or the next boot logs them into
        // this; only those this tab may claim, not another tab's live request
        for (const x of takeInflight(activeKey())) clearInflight(x.id);
        set({ ...blankProject(get()), projectName: name });
        forgetScroll();
        projectSwapped();
      },

      // Another project from this browser, as its envelope stored it. The
      // person's settings — the personal half of ui — stay as they are now
      // (every envelope carries a copy, and the newest is the one in use); AI
      // settings and the hotbar mode are the project's, as in a project file,
      // and come back with it (see DEV.md); everything project-shaped comes from
      // the envelope, or resets where the envelope has none — so nothing of the
      // project being left can survive into this one. Its scroll positions are
      // swapped by the caller (projects.ts), not forgotten.
      loadProjectState: (saved) => {
        const s = get();
        const p = (saved ?? {}) as Partial<State>;
        const blank = blankProject(s);
        const own = Object.fromEntries(PROJECT_UI
          .filter((k) => p.ui?.[k] !== undefined).map((k) => [k, p.ui![k]]));
        const next = { ...s, ...blank, ...p, ui: { ...blank.ui, ...own } } as State;
        migrateState(next);
        set(next);
        markLoaded(next);
        projectSwapped();
        logInterrupted();
      },

      importFiles: async (files) => {
        const skipped: string[] = [];
        // sids present before this batch, so we can tell rows that just arrived from the
        // user's own — the only way to attribute imported (default) rows without a flag
        const before = new Set(get().segments.map((s) => s.sid));
        const tBefore = Object.keys(get().transcripts).length;
        // Imports mutate snapshotted state (segments/codebook), so they must go on the
        // undo stack like any other edit: one entry for the whole batch, pushed before
        // the first mutation. pushUndo also clears redoStack — a stale redo snapshot
        // would otherwise overwrite the import and silently delete the imported data.
        let marked = false, staged = false; // staged: this batch already offers a project file
        let was: Pick<State, "segments" | "codebook" | "undoStack" | "redoStack" | "selRun"> | null = null;
        let step: UndoEntry | undefined;
        const mark = () => {
          if (marked) return;
          marked = true;
          was = get();
          get().pushUndo();
          step = get().undoStack.at(-1);
        };
        // Reading a file is async, and the Projects menu stays reachable meanwhile.
        // If another project was opened while one was read, stop: nothing below —
        // not even the batch's wrap-up, which signs and un-undoes by "what's new
        // since we started" — may touch a project this batch wasn't meant for.
        const home = projectGeneration();
        const coded: [string, Set<string>][] = []; // each segments file, and the transcripts it codes
        const moved = (name: string) => new Error([...skipped,
          `${name} and any after it weren't imported: the project changed while they were being read`].join("; "));
        for (const f of Array.from(files)) {
          let text: string;
          try { text = await readText(f); }
          catch (err) { skipped.push(`${f.name}: ${err instanceof Error ? err.message : String(err)}`); continue; }
          if (projectGeneration() !== home) throw moved(f.name);
          try {
            // a project file goes through the same one entry point; the modal confirms
            // before it replaces the workspace
            // (by what is in it too: one renamed .csv was read as a broken transcript)
            if (/\.json$/i.test(f.name) || /^\s*\{/.test(text)) {
              const p = parseProject(text);
              // one dialog, one file: a second one took the first's place unseen
              if (staged) skipped.push(`${f.name} wasn't opened: project files open one at a time`);
              else { staged = true; set({ pendingProject: p }); }
              continue;
            }
            const rows = parseCSV(text);
            const cols = rows.length ? Object.keys(rows[0]) : [];
            if (cols.includes("segment_ref")) {
              mark();
              const refused = importSegments(get, set, rows).length;
              coded.push([f.name, new Set(rows.map(parkedPid))]);
              if (refused) skipped.push(`${f.name}: ${refused === 1 ? "1 row" : `${refused} rows`} not imported. ${refused === 1 ? "It names" : "They name"} no code, or ${refused === 1 ? "its" : "their"} segment_ref isn't valid`);
            }
            // isMarkerRows FIRST: an events CSV is schema-loose and keeps every
            // column its recorder wrote, so one carrying `code` and `status`
            // satisfied the codebook signature below and was silently imported
            // as a codebook — inventing codes out of event labels. The events
            // test is a positive identification; the codebook one is a guess
            // from two common column names.
            else if (isMarkerRows(rows)) {
              // Events belong to ONE transcript and this entry point can't know which:
              // send the user to the door that does, rather than calling their file
              // unrecognized when we recognized it perfectly well.
              skipped.push(`${f.name} has events. To import it, right-click its transcript's tab and choose Import events…`);
            }
            // ...and a file of lines is a transcript, whatever else it carries.
            else if (!(cols.includes("line_id") && cols.includes("text"))
              && (cols.includes("short_def") || (cols.includes("code") && cols.includes("status")))) {
              mark(); importCodebook(get, set, rows);
            } else if (cols.includes("line_id") && cols.includes("text")) {
              // Blank line_id coerces to 0 and non-numeric ones vanish row-by-row —
              // a hand-edited CSV must be rejected loudly, not imported corrupted.
              const bad = badLineIds(rows);
              if (bad) { skipped.push(`${f.name}: ${bad}`); continue; }
              const stem = f.name.replace(/\.csv$/i, "");
              const named = bundledName(stem, rows) ?? stem;
              const pid = transcriptPid(named);
              // not a failure, but the researcher looks for the name they gave it
              if (pid !== named) skipped.push(`${f.name} was imported as “${pid}”. “${named}” is reserved`);
              const s = get();
              const old = s.transcripts[pid];
              const segs = s.segments.filter((x) => x.pid === pid);
              // Re-importing over existing work would silently move every segment onto
              // whatever line now holds that number — and wipe in-app transcription
              // corrections (`orig`), which undo cannot bring back: ask first.
              // Stretches are line-id work too: without this, a re-import over a
              // stretch-only transcript would leave the labels on the old ids.
              const lines = rowsToLines(rows);
              // Translation work counts as work. A corrected translation says so
              // in `enOrig`; a translation WRITTEN where the file had none says
              // nothing on the line, so it is found by asking the incoming file
              // — a line whose English changes or disappears is about to
              // lose it, and undo does not cover transcripts.
              const incomingEn = new Map(lines.map((l) => [l.id, l.en?.trim() ?? ""]));
              const losesTranslation = old?.lines.some((l) =>
                l.enOrig !== undefined || (l.en?.trim() && incomingEn.get(l.id) !== l.en.trim())) ?? false;
              // "notes.csv" and "notes (transcript).csv" both land here, and
              // which file the loaded one came from is not kept: either one
              // landing on the other asks, so Import as new can keep both
              const twoFiles = RESERVED_VIEWS.some((v) => pid === transcriptPid(v));
              // another interview under the same name (the converter prompt calls
              // every file transcript.csv) must not take the loaded one's place
              // unasked, coded or not
              const otherText = !!old?.lines.length && alignLines(old.lines, lines).overlap < DIFFERENT;
              if (old && (twoFiles || otherText || segs.length || s.stretches.some((x) => x.pid === pid)
                || s.answers.some((a) => a.points.some((pt) => pt.refs.some((r) => r.startsWith(`${pid}:`))))
                || old.lines.some((l) => l.orig !== undefined) || losesTranslation)) {
                const { map: _m, ...preview } = previewImport(segs, old.lines, lines,
                  s.stretches.filter((x) => x.pid === pid));
                set({ pendingImports: [...get().pendingImports, { pid, lines, rows, preview }] });
              } else {
                mark();
                const left = importTranscript(get, set, pid, rows);
                if (left) skipped.push(left === 1
                  ? `${f.name}: 1 coded segment points past the last line. It is kept and exported, but not shown`
                  : `${f.name}: ${left} coded segments point past the last line. They are kept and exported, but not shown`);
              }
            } else {
              // an unrecognized file must say so, not vanish without a trace
              skipped.push(rows.length
                ? `${f.name} can't be imported. A transcript needs line_id and text columns. See File format`
                : `${f.name} ${text.trim() ? "has no rows" : "is empty"}`);
            }
          } catch (err) {
            // one malformed file must not abort the rest of the batch
            skipped.push(`${f.name}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        // a last read that FAILED skipped the check above, and the swap may have
        // happened during it
        if (projectGeneration() !== home) throw moved("the rest");
        // Now that every file is in: rows of a transcript that isn't here are kept
        // and exported again, but show nowhere, so an import that parks them says so
        for (const [file, pids] of coded) {
          const rows = get().extSegRows.filter((r) => pids.has(parkedPid(r)) && !Object.hasOwn(get().transcripts, parkedPid(r)));
          const names = [...new Set(rows.map(parkedPid))].map((n) => `“${n}”`);
          if (rows.length) skipped.push(`${file}: ${rows.length === 1 ? "1 coded segment is" : `${rows.length} coded segments are`} kept (and exported again) but not shown, because ${
            names.length === 1 ? `no transcript called ${names[0]} is loaded`
              : `these transcripts aren't loaded: ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`}`);
        }
        set({ hotbarCache: hotbarCodes(get()) });
        // A batch that CREATED a transcript can't be undone honestly: snapshot()
        // covers segments/codebook but not transcripts, tabs or the guessed
        // speaker weights, so Ctrl+Z deleted the coding that came in with the
        // file and left the transcript standing — data loss wearing the costume
        // of a revert. The replace path already clears both stacks for the same
        // reason; say "not undoable" rather than half-undo it.
        if (Object.keys(get().transcripts).length > tBefore) set({ undoStack: [], redoStack: [] });
        // Nothing in the files was new (an export brought back unchanged): the step
        // taken for them would be a Ctrl+Z that does nothing, bought with the redo
        const held = (x: Pick<State, "segments" | "codebook">) =>
          JSON.stringify([x.segments, x.codebook], (_, v: unknown) => v || undefined); // an absent flag is a false one
        if (was && get().undoStack.at(-1) === step && held(was) === held(get())) {
          const { undoStack, redoStack, selRun } = was;
          set({ undoStack, redoStack, selRun });
        }
        // someone else's codes arrived unsigned? offer to attribute just those rows
        const fresh = get().segments.filter((s) => !before.has(s.sid) && s.proposedBy === "(default)").map((s) => s.sid);
        if (fresh.length) set({ pendingImportSign: { sids: fresh } });
        // your FIRST transcript just loaded into an empty workspace and you haven't said
        // who you are? ask. Only the empty->first moment — later transcripts don't re-ask.
        const nm = get().ui.coderName.trim();
        if (tBefore === 0 && Object.keys(get().transcripts).length > 0 && (!nm || nm === "(default)")) {
          set({ pendingCoderAsk: true });
        }
        if (skipped.length) throw new Error(skipped.join("; "));
      },

      resolveSegUpdates: (apply) => {
        const updates = get().pendingSegUpdates;
        set({ pendingSegUpdates: [] });
        if (!apply || !updates.length) return;
        const by = new Map(updates.map((u) => [u.sid, u.to]));
        get().pushUndo();
        set({ segments: get().segments.map((x) => by.has(x.sid) ? { ...x, ...by.get(x.sid)! } : x) });
      },

      // The "who's coding?" ask, raised when a transcript loads with no coder set. name
      // set => become that coder (and claimUnattributed signs the work done so far);
      // null/blank => dismiss and keep coding as (default) until the next transcript loads.
      resolveCoderAsk: (name) => {
        set({ pendingCoderAsk: false });
        const by = (name || "").trim();
        if (!by || by === "(default)") return;
        get().setUi({ coderName: by });
        get().claimUnattributed();
      },

      // Attribute the (default) rows a colleague's file just brought in — but ONLY those
      // sids, never the user's own (default) work. name null / blank / "(default)" = keep
      // them as (default). Dedup: the new name can collide a row onto an existing one.
      resolveImportSign: (name) => {
        const p = get().pendingImportSign;
        set({ pendingImportSign: null });
        const by = (name || "").trim();
        if (!p || !by || by === "(default)") return;
        const target = new Set(p.sids);
        get().pushUndo();
        const segments = foldTwins(get().segments
          .map((s) => (target.has(s.sid) ? { ...s, proposedBy: by } : s)));
        set({ segments });
        set(pruneGrounds(get())); // the dedup above deletes rows
      },

      resolveImport: (choice) => {
        const [p, ...rest] = get().pendingImports;
        if (!p) return;
        set({ pendingImports: rest });
        if (choice === "cancel") return;
        let left: number;

        if (choice === "new") {
          // A new transcript can't be undone honestly (snapshot() covers segments
          // but not transcripts or tabs), so clear the stacks rather than leave an
          // entry that deletes the imported coding and leaves the transcript --
          // the same rule importFiles applies to a first import.
          set({ undoStack: [], redoStack: [] });
          left = importTranscript(get, set, uniquePid(get(), p.pid), p.rows);
        } else {
          const s = get();
          const segs = s.segments.filter((x) => x.pid === p.pid);
          let kept: Segment[] = []; // "replace": the transcript's coding goes with it
          // stretches point at the same line ids the segments do, so they ride
          // the same remap: "update" carries the survivors, "replace" drops them
          let keptStretches: typeof s.stretches = [];
          let lineMap: Map<number, number> | null = null;
          if (choice === "update") {
            const { map } = previewImport(segs, s.transcripts[p.pid].lines, p.lines);
            // a line the new file dropped can leave two spans the same
            kept = foldTwins(segs.flatMap((seg) => {
              const r = remapSegment(seg, map);
              return r ? [{ ...seg, start: r.start, end: r.end }] : [];
            }));
            keptStretches = foldSections(s.stretches
              .filter((x) => x.pid === p.pid)
              .flatMap((st) => {
                const r = remapSegment(st, map);
                return r ? [{ ...st, start: r.start, end: r.end }] : [];
              }));
            lineMap = map;
          }
          const saved = { ...s.savedSelections };
          delete saved[p.pid]; // a stashed selection points at the old line ids
          // saved answers cite "<pid>:a-b" line refs; those follow the same
          // remap ("update") or go ("replace") — a citation button must never
          // open unrelated text that merely reuses the line number. "@time"
          // refs point at the video clock and survive either way.
          const remapRef = (r: string): string[] => {
            if (!r.startsWith(`${p.pid}:`)) return [r];
            const m = /^(\d+)(?:-(\d+))?$/.exec(r.slice(p.pid.length + 1));
            if (!m || !lineMap) return [];
            const to = remapSegment({ start: +m[1], end: +(m[2] ?? m[1]) }, lineMap);
            return to ? [`${p.pid}:${to.start === to.end ? to.start : `${to.start}-${to.end}`}`] : [];
          };
          set({
            segments: [...s.segments.filter((x) => x.pid !== p.pid), ...kept],
            stretches: [...s.stretches.filter((x) => x.pid !== p.pid), ...keptStretches],
            answers: s.answers.map((a) => ({
              ...a,
              points: a.points.map((pt) => ({ ...pt, refs: pt.refs.flatMap(remapRef) })),
            })),
            // The undo stack snapshots segments but not transcripts, so replaying it
            // after a re-import would restore segments pointing at the old line ids.
            // The modal's preview is the safety net instead.
            undoStack: [], redoStack: [],
            selection: s.selection.pid === p.pid ? emptySel() : s.selection,
            savedSelections: saved,
          });
          left = importTranscript(get, set, p.pid, p.rows);
        }
        // the direct import path lists this among its warnings; here the
        // consent modal has already closed, so it is said instead
        if (left) announce(`${left} coded segment${left === 1 ? " points" : "s point"} past the last line of “${p.pid}”. ${left === 1 ? "It is" : "They are"} kept and exported, but not shown`);
        // "replace" drops every segment on the transcript and "update" drops the
        // ones that no longer map: their grounding goes with them
        set({ ...pruneGrounds(get()), hotbarCache: hotbarCodes(get()) });
      },

      // a new code is its own undo step: snapshots carry the codebook, so without
      // one the next Ctrl+Z would take the code along with an older change
      ensureCode: (code) => {
        if (!Object.keys(get().codebook).some((c) => norm(c) === norm(code))) get().pushUndo();
        return ensureCode(get, set, code);
      },
      createDefined: (code, def) => {
        const name = ensureCode(get, set, code);
        const cur = get().codebook[name];
        // defAi false: these words are the researcher's own, typed before any
        // request was made — that is the whole basis of F8's claim that the code
        // is theirs and not the model's
        if (cur && def && cur.def !== def) {
          const codebook = { ...get().codebook, [name]: { ...cur, def, defAi: false } };
          set({ ...staleGrounds(get(), codebook), codebook });
        }
        return name;
      },

      addSegment: (pid, start, end, code, proposedBy, status = "accepted", notes = "", runId) => {
        const s = get();
        // Unset name => "(default)", the visible marker for "coded, nobody signed".
        // Never empty: proposed_by is the column that tells two coders apart, and an
        // empty field reads as a bug. claimUnattributed sweeps these into a real name
        // once you commit one; export nudges you before it ships.
        const by = proposedBy ?? (s.ui.coderName.trim() || "(default)");
        // dedup is per coder: two coders holding the same span+code is agreement data, not a dupe.
        // Status is part of it too, for the same reason it is in mergeInto's key: a
        // span you REJECTED and then decided to code is not a duplicate of the
        // rejection, it is a verdict you changed your mind about, and both belong
        // on the record. Without it, re-coding a rejected span was refused with
        // "Already coded as X" while the lane bar showed it struck through — a
        // false message with no way past it.
        if (s.segments.some((x) => x.pid === pid && x.start === start && x.end === end
          && norm(x.code) === norm(code) && x.proposedBy === by && x.status === status)) return false;
        set({ segments: [...s.segments, { sid: s.nextSid, pid, start, end, code, notes, proposedBy: by, status, ...(runId ? { runId } : {}) }], nextSid: s.nextSid + 1 });
        return true;
      },

      applyCode: (code) => {
        const s = get();
        if (!s.selection.pid || !s.selection.lines.size) return;
        // the WHOLE history, not just the segments: pushUndo also clears the
        // redo stack and, at the cap, shifts the oldest entry off — so undoing
        // it by popping one entry would quietly eat both
        const before = { segments: s.segments, undoStack: s.undoStack, redoStack: s.redoStack, selRun: s.selRun };
        s.pushUndo();
        const ids = [...s.selection.lines].sort((a, b) => a - b);
        // neighbours in the TRANSCRIPT, not in number: line ids may have gaps
        // (DATA-FORMAT.md), and `prev + 1` cut one coding into one per line
        const at = new Map(s.transcripts[s.selection.pid]?.lines.map((l, i) => [l.id, i]));
        let start = ids[0], prev = ids[0], wrote = 0;
        for (let i = 1; i <= ids.length; i++) {
          if (i === ids.length || at.get(ids[i]) !== at.get(prev)! + 1) {
            if (get().addSegment(s.selection.pid, start, prev, code)) wrote++;
            start = ids[i];
          }
          prev = ids[i];
        }
        // Pressing the same hotkey twice on the same selection dedups to
        // nothing. Confirming it anyway — in sound AND in words — says a write
        // happened that did not, and the undo entry we pushed would then eat a
        // real edit instead. Take both back.
        if (!wrote) {
          set(before);
          announce(`Already coded as ${code}`);
          return;
        }
        // the visual confirmation is a lane bar appearing; these are its
        // audible twins — the most frequent act in the app, so the mark is one
        // short note rather than an interval
        earcon.code();
        announce(ids.length === 1 ? `Coded line ${ids[0]} as ${code}` : `Coded lines ${ids[0]} to ${ids[ids.length - 1]} as ${code}`);
      },

      // clicking a line selects its whole merged unit (a singleton when merge is off)
      selectLine: (id, opts = {}) => {
        const s = get();
        const gs = groupsOf(s);
        const gi = groupIdxOf(gs, id);
        if (gi < 0) return;
        const g = gs[gi];
        const cur = s.selection.pid === s.active ? s.selection : emptySel();
        if (opts.extend && cur.anchor !== null) {
          const base = Math.max(0, groupIdxOf(gs, cur.anchor));
          set({ selection: { pid: s.active, anchor: gs[base].startId, head: g.startId, lines: new Set(idsBetween(gs, base, gi)) } });
        } else if (opts.toggle) {
          const lines = new Set(cur.lines);
          const allIn = g.ids.every((x) => lines.has(x));
          for (const x of g.ids) allIn ? lines.delete(x) : lines.add(x);
          set({ selection: { pid: s.active, anchor: g.startId, head: g.startId, lines } });
        } else if (g.ids.every((x) => cur.lines.has(x)) && cur.lines.size === g.ids.length) {
          set({ selection: emptySel() }); // re-click the sole unit clears
        } else {
          set({ selection: { pid: s.active, anchor: g.startId, head: g.startId, lines: new Set(g.ids) } });
        }
      },
      // shift+arrow moves the head unit; plain arrow jumps to the adjacent unit
      moveSelection: (dir, extend) => {
        const s = get();
        const gs = groupsOf(s);
        if (!gs.length || s.selection.pid !== s.active || !s.selection.lines.size) return;
        // the undo entry goes in only once the move is known to happen: an arrow press
        // against the transcript's edge must not eat the redo stack for a no-op
        if (extend) {
          const anchorGi = s.selection.anchor !== null ? groupIdxOf(gs, s.selection.anchor) : -1;
          const headGi = s.selection.head !== null ? groupIdxOf(gs, s.selection.head) : anchorGi;
          const ni = Math.max(0, Math.min(gs.length - 1, (headGi < 0 ? anchorGi : headGi) + dir));
          if (ni === headGi) return;
          s.pushSelUndo(); // a run of arrow presses collapses into one entry
          const base = anchorGi < 0 ? ni : anchorGi;
          set({ selection: { pid: s.active, anchor: gs[base].startId, head: gs[ni].startId, lines: new Set(idsBetween(gs, base, ni)) } });
        } else {
          const ids = [...s.selection.lines];
          const edgeGi = groupIdxOf(gs, dir > 0 ? Math.max(...ids) : Math.min(...ids));
          const ni = edgeGi + dir;
          if (ni < 0 || ni >= gs.length) return;
          s.pushSelUndo();
          const g = gs[ni];
          set({ selection: { pid: s.active, anchor: g.startId, head: g.startId, lines: new Set(g.ids) } });
        }
      },

      startSelection: (id) => {
        const s = get();
        const gs = groupsOf(s);
        const gi = groupIdxOf(gs, id);
        if (gi < 0) return;
        const g = gs[gi];
        set({ selection: { pid: s.active, anchor: g.startId, head: g.startId, lines: new Set(g.ids) } });
      },
      clearSelection: () => {
        const s = get();
        if (!s.selection.lines.size) return; // nothing to clear, nothing to undo
        s.pushSelUndo();
        set({ selection: emptySel() });
      },
      // Tab switches stash the outgoing tab's selection and restore the incoming
      // tab's, so returning to a tab finds the lines still selected. Every consumer
      // already guards on selection.pid === active, so a restored selection only
      // acts on its own tab.
      setActive: (pid) => {
        const s = get();
        if (pid === s.active) return; // same-tab: stashing live over saved would wipe a cleared selection
        const saved = { ...s.savedSelections, [s.active]: s.selection };
        // a closed transcript gets its tab back, for the reason jumpTo gives below
        const tabs = isTranscriptView(pid) && s.transcripts[pid] ? placeTab(s, pid) : s.tabs;
        set({ active: pid, tabs, selection: saved[pid] ?? emptySel(), savedSelections: saved });
      },
      jumpTo: (pid, line) => {
        const s = get();
        if (pid === s.active) { set({ jump: { pid, line } }); return; } // same-tab jump: don't touch selection
        const saved = { ...s.savedSelections, [s.active]: s.selection };
        // Browse and all-transcripts search offer every LOADED transcript, tab or no
        // tab. Landing on a closed one must reopen its tab: active∉tabs is otherwise a
        // ghost state — no tab highlighted, no ×, and undo refuses to restore it.
        const tabs = isTranscriptView(pid) && s.transcripts[pid] ? placeTab(s, pid) : s.tabs;
        set({ active: pid, tabs, selection: saved[pid] ?? emptySel(), savedSelections: saved, jump: { pid, line } });
        // Opening from another view must leave keyboard coding on the destination,
        // whose display groups are only available after switching active.
        // Only a line that EXISTS: startSelection finds a group by numeric range,
        // so a stale target (a Notes stamp after a re-import dropped its line)
        // inside a merged group's span would select lines nobody asked for.
        // (isTranscriptView too: an import can name a transcript "notes", and that
        // view renders the Notes page, not those lines.)
        if (!isTranscriptView(s.active) && isTranscriptView(pid)
          && s.transcripts[pid]?.lines.some((l) => l.id === line)) get().startSelection(line);
      },
      clearJump: () => set({ jump: null }),
      scrollToLine: (line) => set({ jump: { pid: get().active, line } }), // same-tab scroll, no selection change
      setPalette: (v) => {
        if (v && !get().paletteOpen) earcon.open(); // the window itself is an event
        set({ paletteOpen: v });
      },
      setEventAt: (t) => set({ eventAt: t }),
      setFormatOpen: (v) => set({ formatOpen: v }),
      openSearch: () => set({ search: { ...get().search, open: true } }),
      closeSearch: () => set({ search: NO_SEARCH }),
      setSearch: (patch) => set({ search: { ...get().search, ...patch } }),
      closeTab: (pid) => {
        const s = get();
        const tabs = s.tabs.filter((p) => p !== pid);
        const saved = { ...s.savedSelections };
        delete saved[pid]; // a closed tab's selection dies with it...
        forgetScroll(pid); // ...and so does its scroll anchor. The two caches had different
                           // lifetimes at one call site -- the shape of the bug already fixed.
        if (s.active !== pid) { set({ tabs, savedSelections: saved }); return; }
        const next = tabs[0] || "browse";
        set({ tabs, active: next, selection: saved[next] ?? emptySel(), savedSelections: saved });
      },

      // The opposite of closeTab: closing hid a transcript, this FORGETS it —
      // lines, coding, events, summary, AI marks and grounding, the lot. The undo
      // stacks go too: snapshot() carries segments but not transcripts, so an undo
      // afterwards would put the coding back pointing at a transcript that no
      // longer exists. The caller confirms; there is no way back from here.
      deleteTranscript: (pid) => {
        const s = get();
        if (!s.transcripts[pid]) return;
        const transcripts = { ...s.transcripts }; delete transcripts[pid];
        const dead = new Set(s.segments.filter((x) => x.pid === pid).map((x) => String(x.sid)));
        const saved = { ...s.savedSelections }; delete saved[pid];
        const video = { ...s.video }; delete video[pid];
        const summaries = { ...s.summaries }; delete summaries[pid];
        // the per-transcript brief override goes too: left behind, a LATER
        // transcript imported under this name would silently inherit a brief
        // written for the deleted one
        const studyBrief = { ...s.studyBrief }; delete studyBrief[pid];
        const substBrief = { ...s.substBrief }; delete substBrief[pid];
        const speakerFocus = { ...s.ui.speakerFocus }; delete speakerFocus[pid];
        const tabs = s.tabs.filter((p) => p !== pid);
        const active = s.active === pid ? (tabs[0] || "browse") : s.active;
        set({
          transcripts,
          segments: s.segments.filter((x) => x.pid !== pid),
          markers: s.markers.filter((m) => m.pid !== pid),
          stretches: s.stretches.filter((x) => x.pid !== pid),
          lastPid: s.lastPid === pid ? "" : s.lastPid, // Escape must not walk into a deleted transcript
          // answers keep their prose, but citations into the deleted
          // transcript go: a claim button that opens nothing is a lie in the
          // record, and the pid leaves the answer's stated scope with it
          answers: s.answers.map((a) => ({
            ...a,
            points: a.points.map((pt) => ({ ...pt,
              refs: pt.refs.filter((r) => !r.startsWith(`${pid}:`) && !r.startsWith(`${pid}@`)) })),
            scope: { ...a.scope, pids: a.scope.pids.filter((x) => x !== pid) },
          })),
          extSegRows: s.extSegRows.filter((r) => parkedPid(r) !== pid),
          aiFlags: Object.fromEntries(Object.entries(s.aiFlags).filter(([k]) => !k.startsWith(`${pid}:`))),
          aiGrounds: Object.fromEntries(Object.entries(s.aiGrounds).filter(([sid]) => !dead.has(sid))),
          summaries, studyBrief, substBrief, video, savedSelections: saved,
          tabs, pinnedTabs: s.pinnedTabs.filter((p) => p !== pid),
          active,
          // the parked copy is for the tab being opened; the one you are on has its live selection
          selection: active !== s.active ? saved[active] ?? emptySel() : s.selection.pid === pid ? emptySel() : s.selection,
          ui: { ...s.ui, speakerFocus },
          undoStack: [], redoStack: [],
        });
        set({ hotbarCache: hotbarCodes(get()) });
        forgetScroll(pid);
        announce(`${pid} deleted`);
      },

      // Put a closed transcript back on the bar. Closing a tab only ever hid the
      // transcript — its lines, coding, events and summary were never touched —
      // so reopening is a view change, not a recovery.
      openTab: (pid) => {
        const s = get();
        if (!s.transcripts[pid] || !isTranscriptView(pid)) return;
        const tabs = placeTab(s, pid);
        const saved = { ...s.savedSelections, [s.active]: s.selection };
        set({ tabs, active: pid, selection: saved[pid] ?? emptySel(), savedSelections: saved });
      },

      moveTab: (pid, to) => {
        const s = get();
        const from = s.tabs.indexOf(pid);
        if (from < 0) return;
        // the pinned group occupies the front (togglePinTab's invariant); clamp
        // the target into the group the tab belongs to
        const nPin = s.tabs.filter((p) => s.pinnedTabs.includes(p)).length;
        const isPin = s.pinnedTabs.includes(pid);
        const t = Math.max(isPin ? 0 : nPin, Math.min(to, isPin ? nPin - 1 : s.tabs.length - 1));
        if (t === from) return;
        const tabs = [...s.tabs];
        tabs.splice(from, 1);
        tabs.splice(t, 0, pid);
        set({
          tabs,
          // pin order = display order; keep the two lists agreeing after a drag
          pinnedTabs: isPin ? tabs.filter((p) => s.pinnedTabs.includes(p)) : s.pinnedTabs,
        });
      },

      togglePinTab: (pid) => {
        const s = get();
        if (s.pinnedTabs.includes(pid)) {
          // Unpinning moves the tab OUT of the pinned block, to the first
          // unpinned slot — leaving it sitting among the pins without a pin icon
          // read as a bug, and "pinned tabs occupy the front" is the invariant
          // moveTab clamps against, so a tab that isn't pinned must not be there.
          const pinnedTabs = s.pinnedTabs.filter((p) => p !== pid);
          const front = s.tabs.filter((t) => pinnedTabs.includes(t));
          const rest = s.tabs.filter((t) => t !== pid && !pinnedTabs.includes(t));
          set({ pinnedTabs, tabs: [...front, pid, ...rest] });
        } else {
          const pinnedTabs = [...s.pinnedTabs, pid];
          const front = pinnedTabs.filter((p) => s.tabs.includes(p));
          set({ pinnedTabs, tabs: [...front, ...s.tabs.filter((t) => !front.includes(t))] });
        }
      },

      // The pid is the KEY everywhere — remap every slice that carries it. Undo
      // stacks are cleared: their snapshots and line entries hold the old pid and
      // replaying them would resurrect it. (Loaded media in the video dock is
      // keyed by pid too and component-local; it drops on rename — re-pick it.)
      // The speaker label is data — it sits on every line and is what the excerpt
      // rule, the speaker map and the exports all key on — so renaming rewrites
      // the lines rather than storing a display alias. Project-wide, matching the
      // Speakers panel it's driven from: one map of colours and weights covers
      // every transcript, so one "P" renamed there is every "P".
      //
      // Renaming ONTO an existing speaker merges the two (the fix for a corpus
      // labelled "P" in one file and "P1" in another). The surviving name keeps
      // its own colour and weight — the merged-away one's settings would
      // otherwise silently redecorate a speaker the researcher already styled.
      renameSpeaker: (fromRaw, toRaw) => {
        const s = get();
        const from = fromRaw.trim(), to = toRaw.trim();
        if (!from) return "That speaker no longer exists.";
        if (!to) return "Type a name.";
        if (to === from) return null;
        const transcripts = { ...s.transcripts };
        let touched = 0;
        for (const [pid, t] of Object.entries(s.transcripts)) {
          if (!t.lines.some((l) => l.speaker.trim() === from)) continue;
          transcripts[pid] = { lines: t.lines.map((l) => l.speaker.trim() === from ? { ...l, speaker: to } : l) };
          touched++;
        }
        if (!touched) return "No lines have that speaker.";
        // A MERGE (the name already belongs to someone) keeps the survivor's own
        // styling — including its defaults, so folding a quiet interviewer into a
        // participant doesn't quietly dim the participant. A plain rename carries
        // the settings across; they describe the same person under a new label.
        const merging = Object.values(s.transcripts)
          .some((t) => t.lines.some((l) => l.speaker.trim() === to));
        const move = <T,>(m: Record<string, T>): Record<string, T> => {
          if (!(from in m)) return m;
          const n = { ...m };
          if (!merging) n[to] = n[from];
          delete n[from];
          return n;
        };
        // speakerFocus is pid -> speaker NAME, so the name lives in the value
        const speakerFocus = Object.fromEntries(
          Object.entries(s.ui.speakerFocus).map(([pid, sp]) => [pid, sp === from ? to : sp]));
        // Undo entries for text edits carry the whole Line, speaker included, so
        // an untouched stack would put the old name back on one line the next time
        // someone undid an edit. Rewrite them instead of clearing the history.
        const fixSpeaker = (o: LineSnap) =>
          o.line.speaker.trim() === from ? { ...o, line: { ...o.line, speaker: to } } : o;
        const fixStack = (stack: UndoEntry[]) => stack.map((o) =>
          o.kind === "line" ? fixSpeaker(o)
            : o.kind === "lines" ? { ...o, entries: o.entries.map(fixSpeaker) } : o);
        set({
          transcripts,
          ui: { ...s.ui, speakerColors: move(s.ui.speakerColors), speakerWeight: move(s.ui.speakerWeight), speakerFocus },
          search: s.search.speaker === from ? { ...s.search, speaker: to } : s.search,
          undoStack: fixStack(s.undoStack), redoStack: fixStack(s.redoStack),
        });
        return null;
      },

      renameTranscript: (from, toRaw) => {
        const s = get();
        const to = toRaw.trim();
        if (!s.transcripts[from]) return "That transcript no longer exists.";
        if (!to) return "Type a name.";
        if (to === from) return null;
        if (!isTranscriptView(to)) return "QuAlly uses that name. Pick another.";
        if (to.includes(":")) return "Names can't contain a colon.";
        if (s.transcripts[to]) return "Another transcript has that name.";
        const transcripts = { ...s.transcripts, [to]: s.transcripts[from] };
        delete transcripts[from];
        const aiFlags: typeof s.aiFlags = {};
        for (const [k, v] of Object.entries(s.aiFlags))
          aiFlags[k.startsWith(`${from}:`) ? `${to}:${k.slice(from.length + 1)}` : k] = v;
        const saved: typeof s.savedSelections = {};
        for (const [k, v] of Object.entries(s.savedSelections))
          saved[k === from ? to : k] = k === from ? { ...v, pid: to } : v;
        const video = { ...s.video };
        if (from in video) { video[to] = video[from]; delete video[from]; }
        const speakerFocus = { ...s.ui.speakerFocus };
        if (from in speakerFocus) { speakerFocus[to] = speakerFocus[from]; delete speakerFocus[from]; }
        const summaries = { ...s.summaries };
        if (from in summaries) { summaries[to] = summaries[from]; delete summaries[from]; }
        // the per-transcript brief override follows its transcript — left keyed
        // to the old name it would silently fall back to the study default
        const studyBrief = { ...s.studyBrief };
        if (Object.hasOwn(studyBrief, from)) { studyBrief[to] = studyBrief[from]; delete studyBrief[from]; }
        const substBrief = { ...s.substBrief };
        if (Object.hasOwn(substBrief, from)) { substBrief[to] = substBrief[from]; delete substBrief[from]; }
        set({
          transcripts,
          segments: s.segments.map((x) => x.pid === from ? { ...x, pid: to } : x),
          markers: s.markers.map((x) => x.pid === from ? { ...x, pid: to } : x),
          stretches: s.stretches.map((x) => x.pid === from ? { ...x, pid: to } : x),
          lastPid: s.lastPid === from ? to : s.lastPid,
          summaries, studyBrief, substBrief,
          // by the segment_ref, as importTranscript places them: a row may carry
          // no pid column at all, and one left on the old name would attach
          // to whatever transcript takes that name next
          extSegRows: s.extSegRows.map((r) => {
            if (parkedPid(r) !== from) return r;
            const ref = parkedRef(r);
            return { ...r, ...(r.pid !== undefined ? { pid: to } : {}),
              ...(ref !== undefined ? { segment_ref: to + r.segment_ref.slice(ref.length) } : {}) };
          }),
          // saved answers cite refs that begin with the pid, and their scope
          // names it — a rename that skipped them would leave every citation on
          // this transcript pointing at a name that no longer exists
          answers: s.answers.map((a) => ({
            ...a,
            points: a.points.map((pt) => ({ ...pt, refs: pt.refs.map((r) => renameRef(r, from, to)) })),
            scope: { ...a.scope, pids: a.scope.pids.map((x) => x === from ? to : x) },
          })),
          tabs: s.tabs.map((x) => x === from ? to : x),
          pinnedTabs: s.pinnedTabs.map((x) => x === from ? to : x),
          active: s.active === from ? to : s.active,
          selection: s.selection.pid === from ? { ...s.selection, pid: to } : s.selection,
          savedSelections: saved,
          aiFlags, video,
          ui: { ...s.ui, speakerFocus },
          undoStack: [], redoStack: [],
        });
        renameScroll(from, to); // same transcript, new name — keep the reader's place
        return null;
      },

      // In-app transcription fix. The imported text is kept in `orig` (first edit
      // wins) so the correction is a recorded, revertible fact, not a silent change;
      // editing back to the original clears the flag. Line ids never change, so
      // segments are untouched. On the undo stack as a targeted line entry (see
      // lineEntry) — `orig` stays the RECORD of the change, Ctrl+Z steps it back.
      replaceInTranscript: (pid, find, repl, only, lang = "source") => {
        const s = get();
        const t = s.transcripts[pid];
        // the sweep is bounded by the SAME filter the bar was counting with:
        // "replace every one of these" means every one it was showing, not
        // every one in the file (see LineScope)
        const inScope = only ? scopeFilter(only) : () => true;
        // NOT `find === repl`: matching is case-insensitive, so replacing
        // "System" with "system" is a real edit. Whether anything changed is
        // decided per line, below, where the answer is actually knowable.
        if (!t || !find) return 0;
        let n = 0;
        const entries: LineSnap[] = [];
        const lines = t.lines.map((l) => {
          if (!inScope(l)) return l;
          // per LINE, because the display resolves per line: an untranslated
          // line inside a translated transcript is showing its spoken words, so
          // that is the text a replace on it must change. Deciding once for the
          // whole transcript left those lines counted as matches and never swept.
          const field = lang === "en" && l.en?.trim() ? "en" : "text";
          const origKey = field === "en" ? "enOrig" : "orig";
          const before = field === "en" ? l.en ?? "" : l.text;
          if (!before) return l;
          const { text, n: k } = replaceAllIn(before, find, repl);
          if (!k || text === before) return l;
          n += k;
          entries.push(lineEntry(s, pid, l.id)!);
          // provenance exactly as a hand edit leaves it (see editLine): the
          // words as transcribed stay recoverable on every line touched, and a
          // replace that lands back on the original text drops the mark
          const orig = l[origKey] ?? before;
          const { [origKey]: _drop, ...rest } = l;
          return !orig || orig === text
            ? { ...rest, [field]: text }
            : { ...rest, [origKey]: orig, [field]: text };
        });
        if (!n) return 0;
        // ONE entry for the whole sweep — the same rule every multi-item
        // gesture in this store follows
        const stack = [...s.undoStack, { kind: "lines" as const, pid, entries }];
        if (stack.length > UNDO_CAP) stack.shift();
        set({ undoStack: stack, redoStack: [], selRun: false });
        set({ transcripts: { ...get().transcripts, [pid]: { lines } } });
        return n;
      },
      // `field` is which text this edits: what was SPOKEN, or its translation.
      // One function rather than two, because everything around the write — the
      // no-op check, the undo entry, the first-original rule, dropping the
      // original when you edit back to it — is the same question asked of a
      // different field, and two copies of it would drift.
      editLine: (pid, id, text, field = "text") => {
        const s = get();
        const t = s.transcripts[pid];
        const cur = t?.lines.find((l) => l.id === id);
        const was = field === "en" ? cur?.en ?? "" : cur?.text;
        if (!t || !cur || was === text) return; // no change, no undo entry
        const entry = lineEntry(s, pid, id)!;
        const stack = [...s.undoStack, entry];
        if (stack.length > UNDO_CAP) stack.shift();
        set({ undoStack: stack, redoStack: [], selRun: false }); // same contract as pushUndo
        const origKey = field === "en" ? "enOrig" : "orig";
        const lines = t.lines.map((l) => {
          if (l.id !== id) return l;
          const before = field === "en" ? l.en ?? "" : l.text;
          if (before === text) return l;
          // the FIRST pre-edit text is the original; later edits keep it
          const orig = l[origKey] ?? before;
          const { [origKey]: _drop, ...rest } = l;
          // No original when there was nothing there: filling an empty field is
          // writing, not correcting, and recording "" as the previous text would
          // put a ✱ on a line that changed nothing and an empty column in the
          // audit. Edited back to where it started drops the mark for the same
          // reason — there is no longer a difference to report.
          return !orig || orig === text
            ? { ...rest, [field]: text }
            : { ...rest, [origKey]: orig, [field]: text };
        });
        set({ transcripts: { ...get().transcripts, [pid]: { lines } } });
      },

      setAi: (patch) => set({ ai: { ...get().ai, ...patch } }),

      // Record EVERY line that was scanned, not just the marked ones: a clean line
      // with no record would look unscanned and be re-sent (and re-billed) next run.
      // A line re-scanned under new lenses keeps its spans from lenses NOT in this
      // scan (they weren't re-evaluated) and accumulates the scanned-lens set.
      // A lens the line was ALREADY scanned under at this text keeps its old
      // spans too, and the model's repeat of them is ignored: adding a lens to a
      // scan re-sends the line, and taking the fresh answer for the old lens
      // would bring back every mark the researcher dismissed under it. Only a
      // deliberate re-read (`rescan`, Contextualize) replaces those.
      // Returns the marks that landed: a rejected one, or one under a lens the
      // line already held, is not among them, and a receipt must not count it.
      addFlags: (pid, flags, lines, scanned, opts = {}) => {
        const next = { ...get().aiFlags };
        const touched: string[] = [];
        const landed: Flag[] = [];
        for (const l of lines) {
          const key = `${pid}:${l.id}`;
          const hash = hashLine(l.text);
          const cur = next[key];
          // the record this reading had, in front or kept behind the other one
          const prev = cur?.hash === hash ? cur : cur?.prevReading?.hash === hash ? cur.prevReading : undefined;
          // and the one it is not, kept behind it (an edited line's old text too:
          // harmless, since nothing shows a record whose hash matches no text)
          // when the line has been edited since, the one whose hash still
          // matches one of its texts is the other reading, not the stale one
          const sl = get().transcripts[pid]?.lines.find((x) => x.id === l.id);
          const liveH = sl ? [sl.text, sl.en].flatMap((t) => (t === undefined ? [] : [hashLine(t)])) : [];
          const cands = [cur && withoutPrev(cur), cur?.prevReading].filter((r): r is LineFlags => !!r && r.hash !== hash);
          const other = cands.find((r) => liveH.includes(r.hash)) ?? cands[0];
          const had = prev ? prev.lenses ?? ["transcription"] : [];
          const redo = opts.rescan ? scanned : scanned.filter((x) => !had.includes(x));
          const kept = (prev?.spans ?? []).filter((s) => !redo.includes(spanLens(s)));
          // D2: what you rejected on this text stays rejected, re-read or not
          const rejected = prev?.rejected ?? [];
          const at = new Date().toISOString();
          const fresh = (flags[l.id] ?? []).filter((s) => (!had.includes(spanLens(s)) || redo.includes(spanLens(s))) && !rejectedMark(rejected, s))
            .map((s) => ({ ...s, ...(opts.model ? { model: opts.model, at } : {}),
              ...(opts.runId ? { runId: opts.runId } : {}) }));
          // nothing new to read, but this reading was behind the other one:
          // it comes back to the front, marks and rejections as they were
          if (!redo.length && !fresh.length && (!prev || prev === cur)) continue;
          touched.push(key);
          const lensRun = { ...prev?.lensRun };
          const displaced = { ...prev?.displaced };
          for (const lens of redo) {
            if (opts.runId && lensRun[lens] === opts.runId) continue;
            if (opts.rescan && opts.runId && prev && had.includes(lens)) {
              displaced[lens] = { runId: lensRun[lens], spans: prev.spans.filter((sp) => spanLens(sp) === lens) };
            } else delete displaced[lens];
            if (opts.runId) lensRun[lens] = opts.runId; else delete lensRun[lens];
          }
          landed.push(...fresh);
          next[key] = {
            hash,
            lenses: [...new Set([...had, ...redo])],
            spans: [...kept, ...fresh],
            ...(Object.keys(displaced).length ? { displaced } : {}),
            ...(Object.keys(lensRun).length ? { lensRun } : {}),
            ...(rejected.length ? { rejected } : {}),
            ...(other ? { prevReading: other } : {}),
          };
        }
        // Line-entry redo snapshots hold flags too, even for callers without a run id.
        set({ aiFlags: next, redoStack: [],
          ...(opts.runId && touched.length ? flagHistory(get(), touched, opts.runId) : {}) });
        return landed;
      },
      undoFlagRun: (runId) => {
        const s = get();
        const aiFlags = { ...s.aiFlags };
        const touched: string[] = [];
        // every record, whatever the reading language; one whose line was edited
        // since (its hash matches neither reading) loses this run's marks but
        // gets nothing it displaced back
        const live = (key: string, hash: string) => {
          const at = key.lastIndexOf(":");
          const l = s.transcripts[key.slice(0, at)]?.lines.find((x) => String(x.id) === key.slice(at + 1));
          return !!l && (hashLine(l.text) === hash || (l.en !== undefined && hashLine(l.en) === hash));
        };
        // undefined: the run left this record alone; null: nothing is left of it
        const undoRec = (key: string, rec: LineFlags): LineFlags | null | undefined => {
          const spans = rec.spans.filter((sp) => sp.runId !== runId);
          const { lensRun: owners = {}, displaced: before, prevReading: other, ...rest } = rec;
          // the other reading's record may hold this run's marks too
          const otherNow = other && undoRec(key, other);
          const behind = otherNow === undefined ? other : otherNow ?? undefined;
          if (spans.length === rec.spans.length && !Object.values(owners).includes(runId) && otherNow === undefined) return undefined;
          const lensRun = { ...owners };
          const displaced = { ...before };
          const lenses = (rec.lenses ?? ["transcription"]).filter((lens) => {
            if (owners[lens] !== runId) return true;
            delete lensRun[lens];
            const prior = displaced[lens];
            delete displaced[lens];
            if (!prior || !live(key, rec.hash)) return false;
            if (prior.runId) lensRun[lens] = prior.runId;
            spans.push(...prior.spans.filter((sp) => !rejectedMark(rec.rejected, sp)));
            return true;
          });
          const now: LineFlags = { ...rest, lenses, spans,
            ...(Object.keys(displaced).length ? { displaced } : {}),
            ...(Object.keys(lensRun).length ? { lensRun } : {}),
          };
          if (lenses.length || spans.length) return behind ? { ...now, prevReading: behind } : now;
          // this reading is read by nothing now: the other one, if it is still
          // on the line, comes back to the front (with this one's rejections
          // kept behind it)
          if (behind && live(key, behind.hash)) return rec.rejected?.length ? { ...behind, prevReading: now } : behind;
          return rec.rejected?.length ? now : null;
        };
        for (const [key, rec] of Object.entries(s.aiFlags)) {
          const now = undoRec(key, rec);
          if (now === undefined) continue;
          touched.push(key);
          if (now) aiFlags[key] = now; else delete aiFlags[key];
        }
        if (touched.length) set({ aiFlags, redoStack: [], ...flagHistory(s, touched) });
      },
      // grounding results merge in; a deleted segment's record goes with it (below)
      addGrounds: (recs) => set({ aiGrounds: { ...get().aiGrounds, ...recs } }),
      // Ground's "Undo this run": record by record, so it works even after
      // other steps were taken since (the run's own undo step, pushed before
      // its first landing, is what Ctrl+Z takes back)
      restoreGrounds: (before, runId) => {
        const next = { ...get().aiGrounds };
        const restore = Object.entries(before).filter(([sid]) => !runId || (next[+sid]?.runId === runId && next[+sid].hash));
        if (!restore.length) return;
        if (runId) get().pushUndo();
        for (const [sid, rec] of restore) {
          if (rec) next[+sid] = rec; else delete next[+sid];
        }
        set({ aiGrounds: next });
      },
      markDecisionUndone: (at) => {
        if (!get().ledger[at] || get().ledger[at].undone) return;
        set({ ledger: get().ledger.map((x, i) => (i === at ? { ...x, undone: true } : x)) });
      },
      // "I disagree with this mark": the span goes, the line stays recorded as
      // scanned under that lens (no re-fetch), and the rejection is kept on
      // the line's record so a deliberate re-read (Contextualize) or a scan
      // under an added lens does not bring it back. Its own undo entry (the
      // line's flags, with the ledger state so Ctrl+Z marks the row).
      rejectMark: (pid, id, lens, quote) => {
        const s = get();
        const key = `${pid}:${id}`;
        const line = s.transcripts[pid]?.lines.find((l) => l.id === id);
        const text = line ? lineText(line, s.ui.lang) : "";
        const cur = facing(s.aiFlags[key], text);
        const span = cur?.spans.find((x) => (x.lens ?? "transcription") === lens && x.quote === quote);
        const entry = lineEntry(s, pid, id);
        if (!cur || !span || !entry) return;
        const rec = { lens, quote, ...(lens === SUBST_LENS && span.fix !== undefined ? { fix: span.fix } : {}) };
        // the entry puts back this ONE mark, not the line's whole record: a scan
        // landing marks on the line after this must survive the Ctrl+Z
        const stack = [...s.undoStack, { ...entry, ledgerLen: s.ledger.length,
          ledgerUndone: s.ledger.map((d) => !!d.undone), mark: { span, rec, back: true, text } }];
        if (stack.length > UNDO_CAP) stack.shift();
        // redoStack cleared too: redoing an older line edit would restore the flag
        // snapshot from before this rejection — the rejected mark would come back
        // every copy: the rejection below matches them all by lens and quote,
        // so one left standing would be a mark already rejected (restoreMark
        // treats them as one too)
        set({ undoStack: stack, redoStack: [], selRun: false, aiFlags: { ...s.aiFlags, [key]: { ...cur,
          spans: cur.spans.filter((x) => (x.lens ?? "transcription") !== lens || x.quote !== quote),
          rejected: [...(cur.rejected ?? []), rec] } } });
        get().logDecision({ kind: "reject-mark", codes: [], source: "ai", ...(span.model ? { model: span.model } : {}), pid,
          why: `Rejected ${lens === SUBST_LENS ? "the substitution" : lens === "transcription" ? "the transcription fix" : "the observation"} “${quote}”${span.fix ? ` → “${span.fix}”` : ""} at ${pid}:${id}` });
      },
      // One-click transcription repair from a mark's popover. Rides editLine (so
      // `orig` tracking, the ✱ diff and exports behave exactly like a manual
      // repair), then re-hashes the flag record with marks still pointing at the
      // same words — an edit normally invalidates every mark on the line, which
      // would strand a second error until a re-scan.
      applyFix: (pid, id, quote, fix, lang = "source") => {
        const l = get().transcripts[pid]?.lines.find((x) => x.id === id);
        if (!l) return false;
        // The scan reads through viewLines, so a mark on a translated line quotes
        // the TRANSLATION — repairing the source there would leave the misheard
        // words on screen and rewrite a line the model never saw. Follow the
        // reading, like editLine and replaceInTranscript, and a repair still
        // never writes a translation over the source.
        const field = lang === "en" && l.en?.trim() ? "en" : "text";
        const was = lineText(l, lang);
        if (!was.includes(quote)) return false;
        const key = `${pid}:${id}`;
        const cur = facing(get().aiFlags[key], was);
        const requested: Flag = { quote, fix, reason: "", lens: "transcription" };
        const { text, spans: kept } = applySpanFixes(was, [requested, ...(cur?.spans ?? [])], (sp) => sp === requested);
        get().editLine(pid, id, text, field);
        if (!cur) return true; // the line was repaired; there was simply no mark to retire
        const spans = kept.filter((sp) => !(isRepair(sp) && sp.quote === quote));
        // new text: what was rejected on the old text is forgotten (D2)
        const { rejected: _r, displaced: _d, ...same } = cur; void _r; void _d;
        set({ aiFlags: { ...get().aiFlags, [key]: { ...same, hash: hashLine(text), spans } } });
        return true;
      },
      // The same write applyFix makes, over every fix of one lens on one
      // transcript, as one gesture: thirty substitutions accepted at once are
      // one thing the researcher did, so they are one Ctrl+Z (the rule
      // replaceInTranscript already follows). A mark whose quote an earlier
      // edit has moved is skipped, not guessed at.
      applyFixes: (pid, lens, lang = "source", skip) => {
        const s = get();
        const t = s.transcripts[pid];
        if (!t) return 0;
        let n = 0;
        const entries: LineSnap[] = [];
        const flags = { ...s.aiFlags };
        const lines = t.lines.map((l) => {
          const key = `${pid}:${l.id}`;
          const field = lang === "en" && l.en?.trim() ? "en" : "text";
          const before = lineText(l, lang);
          const cur = facing(s.aiFlags[key], before);
          if (!cur || cur.hash !== hashLine(before)) return l;
          const { text, spans } = applySpanFixes(before, cur.spans,
            (sp) => spanLens(sp) === lens && !!sp.fix && !skip?.(sp));
          if (text === before) return l;
          // "All except these" promises the skipped stay pending; a write that
          // would drop one (its words now first-occur inside an inserted term)
          // leaves the whole line for one-by-one review instead
          if (skip && cur.spans.some((sp) => spanLens(sp) === lens && !!sp.fix && skip(sp) && !spans.includes(sp)))
            return l;
          n++;
          entries.push(lineEntry(s, pid, l.id)!);
          const { rejected: _r, displaced: _d, ...kept } = cur; void _r; void _d;
          flags[key] = { ...kept, hash: hashLine(text), spans };
          const origKey = field === "en" ? "enOrig" : "orig";
          const orig = l[origKey] ?? before;
          const { [origKey]: _drop, ...rest } = l;
          return !orig || orig === text
            ? { ...rest, [field]: text }
            : { ...rest, [origKey]: orig, [field]: text };
        });
        if (!n) return 0;
        const stack = [...s.undoStack, { kind: "lines" as const, pid, entries }];
        if (stack.length > UNDO_CAP) stack.shift();
        set({ undoStack: stack, redoStack: [], selRun: false });
        set({ transcripts: { ...get().transcripts, [pid]: { lines } }, aiFlags: flags });
        return n;
      },

      logAiCall: (call) => set({ aiLog: [...get().aiLog, call] }),
      // One helper for every run's catch block, so "every AI request made" is
      // true of ai-provenance.csv rather than nearly true. Usage is zero because
      // the API reported none — the money may still have been spent, and the
      // data certainly left. An AbortError is a cancelled run, not a failure,
      // and the two are worth telling apart in an appendix.
      logAiIncomplete: (e, c) => get().logAiCall({
        at: new Date().toISOString(), ...c, inTok: 0, outTok: 0, costUsd: 0,
        // a refused or cut-off answer was still billed
        ...(e instanceof AiError && e.usage && { ...e.usage, costUsd: +e.usage.costUsd.toFixed(5) }),
        outcome: (e as Error)?.name === "AbortError" ? "aborted" : "failed",
      }),

      // Append-only, and deliberately NOT undoable: see Decision. Called from
      // inside the codebook actions themselves rather than from every caller,
      // so a merge made from the sidebar, the map or a modal all land the same
      // row — the caller only has to supply the reason when it has one.
      logDecision: (d) => set({ ledger: [...get().ledger, { ...d, at: d.at ?? new Date().toISOString() }] }),
      // Appendix B: what was decided, why, and whose idea it was.
      exportLedger: () => toCSV(
        get().ledger.map((d) => ({
          at: d.at, kind: d.kind, codes: d.codes.join(" | "), why: d.why,
          // a verdict on a coding or section stores the model's name (it is read
          // off proposed_by), every other row its id: one spelling per model here,
          // the id the AI log uses, or a count by model splits in two
          source: d.source, model: MODELS.find((m) => m.name === d.model)?.id ?? d.model ?? "",
          count: d.moved ?? "", excerpts_after: d.now ?? "",
          blind: d.blind ?? "", undone: d.undone ? "yes" : "",
          // last, so a script that reads the older columns by position still works
          transcript: d.pid ?? "",
        })),
        ["at", "kind", "codes", "why", "source", "model", "count", "excerpts_after", "blind", "undone", "transcript"]
      ),
      // Sections had no CSV of their own until F7 gave the AI a way to propose
      // them — which also gave the bundle a way to be wrong: it calls itself
      // "the whole bundle", and a co-author reading it would have found every
      // section missing. Rejected rows go too: they are the memory a re-run
      // consults, and an appendix that says which boundaries were turned down
      // is saying something about how the analysis was made.
      exportSections: () => toCSV(
        [...get().stretches]
          .sort((a, b) => a.pid.localeCompare(b.pid) || a.start - b.start || a.end - b.end
            || a.dim.localeCompare(b.dim) || a.value.localeCompare(b.value))
          .map((x) => ({
            pid: x.pid, line_start: x.start, line_end: x.end, dim: x.dim, value: x.value,
            // blank means the researcher marked it themselves — the same thing
            // an absent status has always meant in the store (see Stretch)
            status: x.status ?? "", proposed_by: x.proposedBy ?? "", why: x.why ?? "",
          })) as unknown as Record<string, unknown>[],
        ["pid", "line_start", "line_end", "dim", "value", "status", "proposed_by", "why"]
      ),
      exportAiLog: () => toCSV(
        get().aiLog as unknown as Record<string, unknown>[],
        // outcome: blank for a run that completed, which is what every row
        // written before the field existed was (see AiCall). The cache columns
        // are blank, not 0, on rows written before they were recorded: "not
        // known" and "nothing cached" are different claims about the bill.
        ["at", "model", "task", "pid", "lines", "redactions", "inTok", "outTok", "cachedTok", "writeTok",
          "costUsd", "outcome", "runId"]
      ),

      // The other half of the CSV interchange story: importCodebook has always
      // existed with no exporter, so colors and definitions could only ever be lost.
      exportCodebook: () => {
        const cb = get().codebook;
        // def_source travels with the definition: without it, re-importing this
        // file into a fresh workspace would relabel untouched AI text as
        // human-written — the one direction of that error that matters, since it
        // launders a draft nobody has checked as a researcher's own words.
        const rows = Object.keys(cb).sort().map((code) => ({
          code, color: cb[code].color, short_def: cb[code].def, status: cb[code].status,
          def_source: cb[code].def ? (cb[code].defAi ? "ai" : "human") : "",
          // which codes you set aside belongs in an appendix as much as which
          // you kept: a codebook of 90 codes reads differently when 30 more
          // are sitting beside it, unrejected
          set_aside: cb[code].parked ? "yes" : "",
        }));
        return toCSV(rows, ["code", "color", "short_def", "status", "def_source", "set_aside"]);
      },

      // Re-importable transcript, carrying the CORRECTED text. `original` is the
      // pre-correction text (informational; the importer ignores unknown columns).
      exportTranscript: (pid, named) => {
        const t = get().transcripts[pid];
        if (!t) return "";
        const rows = t.lines.map((l) => ({
          line_id: String(l.id), timestamp: l.ts, end_timestamp: l.end ?? "",
          speaker: l.speaker, text: l.text, text_en: l.en ?? "",
          original: l.orig ?? "", text_en_original: l.enOrig ?? "", transcript_name: pid,
        }));
        // Each optional column earns its place only when the data has one.
        // text_en is written BESIDE text, never instead of it: an export is the
        // evidence trail, and one that carried only the translation would leave
        // no way back to what was actually said.
        const cols = ["line_id", "timestamp",
          ...(t.lines.some((l) => l.end) ? ["end_timestamp"] : []),
          "speaker", "text",
          ...(t.lines.some((l) => l.en) ? ["text_en"] : []),
          "original",
          // a corrected translation keeps its own pre-correction text, for the
          // same reason a corrected transcription does
          ...(t.lines.some((l) => l.enOrig) ? ["text_en_original"] : []),
          ...(named ? ["transcript_name"] : [])];
        return toCSV(rows, cols);
      },

      // Events for ONE transcript, from that tab's own "Load events…". Additive and
      // idempotent: a row already held (same time, event, code, text) is skipped, so
      // re-dropping the same file is a no-op while a second file merges in. Rows with
      // no readable time are counted as skipped, not silently lost.
      importMarkers: (pid, rows) => {
        const s = get();
        // A row that NAMES a different transcript belongs to that one, and
        // stamping this tab's pid on it would move another participant's events
        // onto this participant's timeline. A row with no pid at all is from an
        // export made before the column existed, and the only thing that can be
        // meant is the tab it was dropped on — so those still load.
        // exact compare: a transcript imported from " P01 .csv" IS named " P01 ",
        // and trimming both sides made its own exported rows fail to match it.
        // Only a genuinely absent or empty pid is the legacy case.
        const mine = rows.filter((r) => !(r.pid ?? "").trim() || r.pid === pid);
        const parsed = parseMarkers(mine, pid, s.nextMid);
        const seen = new Set(s.markers.map(markerIdent));
        // added to as we go: without it two identical rows in ONE file both
        // passed, because each was only compared against what was already held
        const fresh = parsed.filter((m) => {
          const k = markerIdent(m);
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
        if (fresh.length) {
          get().pushUndo(); // an import is an edit: undoable, and it invalidates redo
          // re-number from nextMid: the parse numbered every row, dupes included
          const added = fresh.map((m, i) => ({ ...m, mid: s.nextMid + i }));
          set({ markers: [...get().markers, ...added], nextMid: s.nextMid + added.length });
          earcon.mark(); // one mark for the batch, not one per row
        }
        return {
          added: fresh.length,
          skipped: mine.length - fresh.length,
          // counted apart from `skipped`: "already loaded, or no usable time" is
          // a false explanation for a row that simply belongs to P02
          foreign: rows.length - mine.length,
        };
      },
      editMarker: (mid, label) => {
        const cur = get().markers.find((m) => m.mid === mid);
        if (!cur || cur.label === label) return; // no change, no undo entry
        get().pushUndo();
        set({ markers: foldMarkers(get().markers.map((m) => m.mid === mid ? { ...m, label } : m)) });
        earcon.mark();
      },
      // An event written IN the app (add-event modal), not from a file. event:"marker"
      // and an empty raw: the export writes the canonical columns for it, so it
      // round-trips like any recorded one. Same identity dedup as the importer —
      // adding the exact same event twice is a no-op, not a duplicate.
      addMarker: (pid, m) => {
        const s = get();
        const marker: Marker = { mid: s.nextMid, pid, event: "marker",
          code: m.code.trim(), label: m.label.trim(), t: m.t, detail: "", raw: {} };
        if (s.markers.some((x) => markerIdent(x) === markerIdent(marker))) {
          announce("The same event is already here.");
          return;
        }
        get().pushUndo();
        set({ markers: [...s.markers, marker], nextMid: s.nextMid + 1 });
        earcon.mark();
        announce("Event added");
      },

      updateMarker: (mid, m) => {
        const cur = get().markers.find((x) => x.mid === mid);
        if (!cur) return;
        const next = { ...cur, t: m.t, code: m.code.trim(), label: m.label.trim() };
        if (next.t === cur.t && next.code === cur.code && next.label === cur.label) return; // no change, no undo entry
        get().pushUndo();
        set({ markers: foldMarkers(get().markers.map((x) => x.mid === mid ? next : x)) });
        earcon.mark();
        announce("Event updated");
      },

      // Rename every event of one type — the codebook's renameCode, for events.
      // Writes the new name into `code` even where the key came from `event`
      // (recording_start & co), which is exactly what markerKey prefers; the chosen
      // colour follows the name so the type doesn't visually reset.
      renameMarkerType: (from, to) => {
        const name = to.trim();
        if (!name || name === from) return;
        get().pushUndo();
        const s = get();
        set({ markers: foldMarkers(s.markers.map((x) => markerKey(x) === from ? { ...x, code: name } : x)) });
        const colors = { ...get().ui.markerColors };
        if (from in colors && !(name in colors)) { colors[name] = colors[from]; }
        delete colors[from];
        set({ ui: { ...get().ui, markerColors: colors } });
      },

      // Recolour one event type: one undo step for the whole pick, like setColor.
      setMarkerColor: (key, color) => {
        get().pushUndo("marker-color:" + key);
        set({ ui: { ...get().ui, markerColors: { ...get().ui.markerColors, [key]: color } } });
      },

      deleteMarker: (mid) => {
        if (!get().markers.some((m) => m.mid === mid)) return;
        get().pushUndo();
        set({ markers: get().markers.filter((m) => m.mid !== mid) });
        earcon.unmark();
        announce("Event deleted");
      },
      // Clear one transcript's event log — the way back out of a wrong events CSV,
      // which otherwise had to be undone one row at a time. Markers ride in the
      // snapshot, so this is a single undoable step.
      clearMarkers: (pid) => {
        const s = get();
        const rest = s.markers.filter((m) => m.pid !== pid);
        const n = s.markers.length - rest.length;
        if (!n) return 0;
        get().pushUndo();
        set({ markers: rest });
        announce(`${n} event${n === 1 ? "" : "s"} deleted from ${pid}`);
        return n;
      },
      // Round-trip: every column the source file carried, edits applied. Ordered by
      // transcript then time, so a multi-session export reads like the sessions ran.
      exportMarkers: () => {
        const s = get();
        const order = [...s.tabs, ...Object.keys(s.transcripts).filter((p) => !s.tabs.includes(p))];
        const rank = (pid: string) => { const i = order.indexOf(pid); return i < 0 ? order.length : i; };
        const sorted = [...s.markers].sort((a, b) => rank(a.pid) - rank(b.pid) || a.t - b.t);
        const { rows, fields } = markerRows(sorted);
        return toCSV(rows, fields);
      },

      exportNotices: () => toCSV(noticeRows(get()), ["pid", "line_id", "speaker", "lens", "quote", "note", "line"]),

      exportProject: () => {
        const s = get();
        const p: Project = {
          format: FORMAT,
          // Stamped for what the file CONTAINS, not for the build that wrote
          // it: a project holding nothing an older build could get wrong stays
          // v1 and stays openable there.
          // Two things make it v2. A stretch with a status, because a v1 build
          // has no notion of one and would count an unjudged candidate as a
          // section the researcher drew. And a study brief, because a v1 build
          // does not carry the field at all — it would open the file, not know
          // studyBrief exists, and drop it on the next save. A brief survives a
          // run that proposed nothing and a run whose proposals were discarded,
          // so "has a statused stretch" was never the whole test.
          // Verdict and discard rows make it v3: a v2 build treats every AI row
          // as a codebook proposal and would inflate the consolidation account
          // with codings and sections that never changed a code's identity.
          // F9 state makes it v4: a v3 build opens the file, does not know
          // substBrief, and drops it on the next save — the same reason the
          // study brief made v2. Substitution marks are ordinary aiFlags and
          // survive as unlabelled marks, so they are not what decides this.
          version: Object.values(s.substBrief).some((t) => t.trim())
            ? VERSION
            : s.ledger.some((d) =>
              d.kind === "accept-coding" || d.kind === "reject-coding" || d.kind === "discard-coding"
              || d.kind === "accept-section" || d.kind === "reject-section" || d.kind === "discard-section"
              // the same reason: an AI-sourced verdict a v2 build would count
              // as a codebook consolidation
              || d.kind === "accept-definition" || d.kind === "reject-definition"
              // Applied-run rows (logRunDecision) need v3 for that reason too,
              // but no new version: every v3+ build counts codebook decisions
              // from a fixed list of kinds, so it shows an unknown kind by its
              // raw name, counts it nowhere, and keeps the row (pid included)
              // on the next save. Nothing in it can be misread, only unlabelled.
              || RUN_DECISION_KINDS.has(d.kind) || d.kind === "reject-mark")
              ? 3
              : s.stretches.some((x) => x.status)
                || Object.values(s.studyBrief).some((t) => t.trim()) ? 2 : 1,
          savedAt: new Date().toISOString(),
          // a run id is session bookkeeping (Review, Undo this run), not part
          // of the segment contract: it stays out of the file
          transcripts: s.transcripts, segments: s.segments.map(({ runId: _r, ...x }) => x), codebook: s.codebook,
          extSegRows: s.extSegRows, tabs: s.tabs, pinnedTabs: s.pinnedTabs, active: s.active,
          hotbar: s.hotbar, video: s.video,
          ai: s.ai, aiFlags: s.aiFlags, aiGrounds: s.aiGrounds, aiLog: s.aiLog,
          ledger: s.ledger,   // what was decided, and why — the methods appendix
          markers: s.markers, // session events + field notes: study data, not a preference
          markerColors: s.ui.markerColors,
          stretchColors: s.ui.stretchColors,
          summaries: s.summaries, // session summaries: the researcher's artifact, study data
          projectNotes: s.projectNotes, // the project memo document — ditto
          projectName: s.projectName,     // the study's name — ditto
          codeGroups: s.codeGroups,       // Code map groupings — ditto
          codeAreas: s.codeAreas,         // the AI areas view — an AI pass, worth keeping
          codeAreasFp: s.codeAreasFp,
          stretches: s.stretches,         // what each span of talk belongs to — study data
          studyBrief: s.studyBrief,       // the study's shape, in the researcher's words — study data
          substBrief: s.substBrief,       // the conditions and their names — ditto
          codePlan: s.codePlan,           // pending reconciliation verdicts — ditto
          codeClusters: s.codeClusters,   // pending merge-clusters — ditto
          mergeProposals: s.mergeProposals, // Find duplicates' waiting pairs — ditto (D3)
          answers: s.answers,     // …and so are the questions asked of the material
          // the speaker map rides along even though it lives in `ui`: who the
          // interviewer is belongs to the study, not to my font size (see project.ts)
          speakers: { colors: s.ui.speakerColors, weight: s.ui.speakerWeight },
          // NB: no API key (not in the store), no other UI prefs, no media — see project.ts
        };
        return JSON.stringify(p, null, 2);
      },

      setPendingProject: (p) => set({ pendingProject: p }),

      // Replaces the workspace wholesale. Merging would mean sid collisions and
      // code-name conflicts for no benefit; the modal confirms before we get here.
      openProject: (p) => {
        for (const x of takeInflight(activeKey())) clearInflight(x.id); // the project it replaces goes, marks and all (see newProject)
        const s = get();
        // A file written before the speaker map existed carries none — re-guess the
        // interviewer from its own speakers, so an old project still opens with the
        // researcher quieted rather than everyone flat.
        const speakers = p.speakers ?? {
          colors: {},
          weight: Object.fromEntries(
            guessQuiet(speakersOf({ transcripts: p.transcripts, tabs: p.tabs }))
              .map((sp) => [sp, "quiet" as SpeakerWeight])),
        };
        set({
          // the project's half of ui starts blank (speakerFocus, the reading
          // language, the map camera: none travels between studies — a stale
          // focus name matching a speaker here would silently dim everyone else)
          ui: { ...blankProject(s).ui, speakerColors: speakers.colors, speakerWeight: speakers.weight,
            markerColors: p.markerColors ?? {},
            stretchColors: p.stretchColors ?? {} },
          lastPid: "", // "the transcript you were last on" was in the other study
          // ascending line ids are an invariant everything downstream leans on
          // (binary searches, rowsToLines) — rehydrate enforces it, and a
          // hand-edited project file must not be the one path that skips it
          transcripts: Object.fromEntries(Object.entries(p.transcripts).map(([pid, t]) =>
            [pid, t.lines.some((l, i) => i > 0 && l.id < t.lines[i - 1].id)
              ? { ...t, lines: [...t.lines].sort((a, b) => a.id - b.id) } : t])),
          segments: p.segments, codebook: p.codebook,
          extSegRows: p.extSegRows, tabs: p.tabs, pinnedTabs: p.pinnedTabs ?? [], active: p.active,
          hotbar: p.hotbar, video: p.video, ai: p.ai, aiFlags: p.aiFlags, aiGrounds: p.aiGrounds ?? {}, aiLog: p.aiLog,
          ledger: p.ledger ?? [],
          markers: p.markers ?? [],
          summaries: p.summaries ?? {},
          projectNotes: p.projectNotes ?? "",
          // an unnamed file opened OVER an untouched project keeps that slot's
          // name — blank or the "Untitled project N" it was given — so two rows
          // never read the same; over real work (the one-project session's
          // replace) it stays unnamed, as before
          projectName: p.projectName?.trim() ? p.projectName : hasProjectWork(s) ? "" : s.projectName,
          codeGroups: p.codeGroups ?? [],
          codeAreas: p.codeAreas ?? [],
          stretches: p.stretches ?? [],
          studyBrief: p.studyBrief ?? {},
          substBrief: p.substBrief ?? {},
          codeAreasFp: p.codeAreasFp ?? "",
          codePlan: (p.codePlan ?? []).filter((a) => a.action !== "merge"),
          mergeProposals: p.mergeProposals ?? [],
          // emit-never, load-always: pairwise merges from older files become
          // 2-member clusters, so saved plans keep working
          codeClusters: stampCids([
            ...(p.codeClusters ?? []),
            ...(p.codePlan ?? []).filter((a) => a.action === "merge" && a.into).map((a) => ({
              survivor: a.into!, codes: [a.code, a.into!],
              ...(a.newName ? { newName: a.newName } : {}), rationale: a.rationale,
            })),
          ], { fromFile: true }),
          answers: p.answers ?? [],
          // transient state belongs to the old workspace, not the loaded one —
          // the map layouts included: they are keyed by this project's code
          // names and cluster ids, and the next project reuses both with
          // different meanings, so its capsules would materialize on the spots
          // someone arranged for a different study
          mapPositions: emptyLayout(), mapIslandPos: emptyLayout(),
          selection: emptySel(), savedSelections: {}, undoStack: [], redoStack: [],
          jump: null, search: NO_SEARCH,
          pendingImports: [], pendingProject: null, pendingSegUpdates: [], pendingImportSign: null, pendingCoderAsk: false,
          nextSid: p.segments.reduce((m, x) => Math.max(m, x.sid), 0) + 1, // reduce, not spread: spreading throws past ~65k elements
          nextMid: (p.markers ?? []).reduce((m, x) => Math.max(m, x.mid), 0) + 1,
          nextAid: (p.answers ?? []).reduce((m, x) => Math.max(m, x.aid), 0) + 1,
        });
        set({
          hotbarCache: hotbarCodes(get()),
          codeClusters: stampCids(normalizeClusters(get(), get().codeClusters)),
        });
        forgetScroll(); // every pid in the new project is a different transcript
        projectSwapped(); // ...and view session state keyed by code names goes too
      },

      exportEdits: () => {
        const s = get();
        const rows: Record<string, string>[] = [];
        // Both kinds of correction, in one audit: `field` says which text was
        // changed. A translation correction is the same act on the same line and
        // belongs in the same file — in a study read in English it is also the
        // text the excerpts quote.
        for (const [pid, t] of Object.entries(s.transcripts))
          for (const l of t.lines) {
            if (l.orig !== undefined)
              rows.push({ pid, line_id: String(l.id), timestamp: l.ts, speaker: l.speaker,
                field: "text", original: l.orig, corrected: l.text });
            if (l.enOrig !== undefined)
              rows.push({ pid, line_id: String(l.id), timestamp: l.ts, speaker: l.speaker,
                field: "text_en", original: l.enOrig, corrected: l.en ?? "" });
          }
        return toCSV(rows, ["pid", "line_id", "timestamp", "speaker", "field", "original", "corrected"]);
      },

      // These two mutate snapshotted state per drag-move, under the one undo entry
      // the caller pushed, but they MUST invalidate redo: a stale redo snapshot
      // would otherwise overwrite the edit and resurrect undone coding.
      setStretchRange: (i, start, end) =>
        set({ stretches: get().stretches.map((x, k) => k === i ? { ...x, start, end } : x), redoStack: [] }),
      endStretchResize: () => {
        const stretches = foldSections(get().stretches);
        if (stretches.length !== get().stretches.length) set({ stretches });
      },
      setSegmentRange: (sid, start, end) =>
        set({ segments: get().segments.map((x) => x.sid === sid ? { ...x, start, end } : x), redoStack: [] }),
      endSegmentResize: () => {
        const segments = foldTwins(get().segments);
        if (segments.length === get().segments.length) return;
        set({ segments });
        set(pruneGrounds(get()));
      },
      deleteSegment: (sid) => {
        const seg = get().segments.find((x) => x.sid === sid);
        get().pushUndo();
        const grounds = { ...get().aiGrounds };
        delete grounds[sid]; // its grounding dies with it
        set({ segments: get().segments.filter((x) => x.sid !== sid), aiGrounds: grounds });
        // A candidate removed through its own popover made the same decision as
        // Clear candidates. The row must survive the proposal it explains; once
        // the segment is gone, no current-state field can recover that it left
        // without a verdict.
        if (seg?.status === "candidate" && isAiProposed(seg.proposedBy)) {
          get().logDecision({ kind: "discard-coding", codes: [seg.code],
            ...decisionSourceOf(seg.proposedBy), moved: 1,
            // A discard row's kind and count already say what happened and to how many.
            // Restating that as the reason prints it twice in the panel and fills the
            // export's `why` column with something the researcher never wrote.
            why: "No reason recorded" });
        }
        earcon.uncode();
        announce("Segment deleted");
      },
      // The way out of a suggestion run you didn't want: rejecting each candidate
      // one at a time is the same work twice over. Undoable in one step — this can
      // remove a lot at once, and the accepted case removes actual analysis.
      deleteSegmentsBy: ({ pid, status, runId }) => {
        const s = get();
        const doomed = s.segments.filter((x) => x.status === status && (!pid || x.pid === pid)
          && (!runId || x.runId === runId));
        if (!doomed.length) return 0;
        get().pushUndo();
        const gone = new Set(doomed.map((x) => x.sid));
        set({ segments: s.segments.filter((x) => !gone.has(x.sid)) });
        set({ ...pruneGrounds(get()), hotbarCache: hotbarCodes(get()) });
        // Only a candidate batch records a new disposition. Clearing settled
        // codings is housekeeping: their verdict is already a row, while a
        // candidate batch leaves without ever acquiring one.
        // ...and only for the PROPOSALS in it. A hand-marked candidate is not a
        // proposal, so counting it here would put the researcher's own work into
        // a row about what a model suggested — and attributing the whole batch to
        // the researcher because one member was theirs would hide the AI discards
        // from the methods paragraph entirely (it counts source "ai" rows).
        const proposed = doomed.filter((x) => isAiProposed(x.proposedBy));
        if (status === "candidate" && proposed.length) {
          get().logDecision({ kind: "discard-coding", codes: distinct(proposed.map((x) => x.code)),
            ...batchDecisionSource(proposed), moved: proposed.length,
            // A discard row's kind and count already say what happened and to how many.
            // Restating that as the reason prints it twice in the panel and fills the
            // export's `why` column with something the researcher never wrote.
            why: "No reason recorded" });
        }
        announce(`${doomed.length} ${status === "candidate" ? "waiting" : status} segment${doomed.length === 1 ? "" : "s"} deleted`);
        return doomed.length;
      },
      setStatus: (sid, status) => {
        const s = get();
        const seg = s.segments.find((x) => x.sid === sid);
        get().pushUndo();
        // A span may hold the same code from the same coder under two verdicts —
        // addSegment keeps that pair on purpose. Flipping one onto the verdict
        // its twin already holds would leave two IDENTICAL rows, and nothing
        // downstream dedupes: the hotbar and grounding counts would count the
        // span twice and the export would write it twice. Merge into the twin
        // rather than duplicate it; the whole thing is one undo entry either way.
        const twin = seg && s.segments.find((x) => x.sid !== sid && x.pid === seg.pid
          && x.start === seg.start && x.end === seg.end && norm(x.code) === norm(seg.code)
          && x.proposedBy === seg.proposedBy && x.status === status);
        set({ segments: twin
          ? s.segments.filter((x) => x.sid !== sid).map((x) => (x === twin ? withNote(x, seg) : x))
          : s.segments.map((x) => x.sid === sid ? { ...x, status } : x) });
        // The ledger is history, so changing an earlier verdict is a new row,
        // not an edit to the first one. Restricting this to the persisted AI
        // prefix keeps ordinary hand-marked status changes out of provenance.
        //
        // resolveSegUpdates deliberately sits outside this boundary: importing a
        // CSV is one act of accepting a FILE, not a verdict passed on each row it
        // carries, and writing a decision per imported status would claim the
        // researcher judged excerpts they never saw. The imported provenance
        // travels in the file's own status/proposed_by columns, and the paragraph
        // stays correct either way because it counts current state, not rows.
        if (seg && isAiProposed(seg.proposedBy)
          && seg.status !== status && (status === "accepted" || status === "rejected")) {
          get().logDecision({ kind: status === "accepted" ? "accept-coding" : "reject-coding",
            codes: [seg.code], ...decisionSourceOf(seg.proposedBy), moved: 1,
            // Grounding says which words carry a code, not why the researcher
            // accepted it; it can also be stale unless its hash is revalidated.
            // "No reason recorded", as dismissCluster does: a fallback that
            // restates the verdict would read in the export as a rationale the
            // researcher gave, and they gave none
            why: seg.notes.trim() || "No reason recorded" });
        }
        // the audible twin of the status flip — Accept/Reject buttons in the
        // popover and the Assist queue had no mark at all
        if (status === "accepted") earcon.accept();
        else if (status === "rejected") earcon.reject();
        announce(`Segment ${status}`);
      },
      acceptCandidates: (sids) => {
        const want = new Set(sids);
        // read now, not from the click: only what is still a candidate is accepted
        const take = get().segments.filter((x) => want.has(x.sid) && x.status === "candidate");
        if (!take.length) return 0;
        get().pushUndo();
        const ids = new Set(take.map((x) => x.sid));
        // the same twin rule setStatus follows: a candidate whose accepted twin
        // already exists merges into it rather than doubling the row
        const twin = (x: Segment) => JSON.stringify([x.pid, x.start, x.end, norm(x.code), x.proposedBy]);
        const accepted = new Map(get().segments.filter((y) => !ids.has(y.sid) && y.status === "accepted").map((y) => [twin(y), y]));
        const drop = take.filter((x) => accepted.has(twin(x)));
        // the candidate's note goes with it into the twin that stays
        // (every one of them, when several share a twin)
        const into = new Map<number, Segment[]>();
        for (const x of drop) { const k = accepted.get(twin(x))!.sid; into.set(k, [...into.get(k) ?? [], x]); }
        set({ segments: get().segments.filter((x) => !drop.includes(x))
          .map((x) => (ids.has(x.sid) ? { ...x, status: "accepted" } : into.has(x.sid) ? into.get(x.sid)!.reduce(withNote, x) : x)) });
        const proposed = take.filter((x) => isAiProposed(x.proposedBy));
        if (proposed.length) {
          get().logDecision({ kind: "accept-coding", codes: [...new Set(proposed.map((x) => x.code))],
            ...batchDecisionSource(proposed), moved: proposed.length, why: "No reason recorded" });
        }
        earcon.accept();
        return take.length;
      },
      rejectCode: (code, why, source, model, undoable = true) => {
        if (undoable) get().pushUndo();
        let n = 0;
        // the twin rule setStatus follows: a span already rejected by hand stays one row
        set({ segments: foldTwins(get().segments.map((x) =>
          norm(x.code) === norm(code) && x.status === "accepted" ? (n++, { ...x, status: "rejected" }) : x)) });
        set({ ...pruneGrounds(get()), hotbarCache: hotbarCodes(get()) });
        get().logDecision({ kind: "remove", codes: [code], source: source ?? "you",
          why: why || `Rejected all ${n} excerpt${n === 1 ? "" : "s"} of this code`, ...(model ? { model } : {}),
          moved: n, now: 0 });
        announce(`${n} excerpt${n === 1 ? "" : "s"} of ${code} rejected`);
      },
      setNotes: (sid, notes) => {
        typedAt.set(sid, snapSeq);
        set({ segments: get().segments.map((x) => x.sid === sid ? { ...x, notes } : x), redoStack: [] });
      },
      // per keystroke, like notes. Summaries aren't in the undo snapshot, so no
      // redo invalidation is needed — undo/redo never touch them.
      setSummary: (pid, text) => set({ summaries: { ...get().summaries, [pid]: text } }),
      setProjectNotes: (text) => set({ projectNotes: text }),
      setProjectName: (name) => set({ projectName: name }),
      // every map mutation is one undoable history entry (design premise 7)
      setCodeGroups: (groups) => { get().pushUndo(); set(regroup(get(), { codeGroups: groups })); },
      // the areas view: stored with the signature of the codebook it read, so
      // the map can offer a re-run once the book has moved on
      setCodeAreas: (areas, fp) => {
        get().pushUndo();
        set({ ...regroup(get(), { codeAreas: areas }), codeAreasFp: fp });
      },
      markStretch: (st) => {
        // an exact duplicate is a full no-op: no state change, no history entry.
        // Overlaps are allowed on purpose (dims, and re-marking).
        // A rejected proposal is not a duplicate: it is drawn nowhere and asserts
        // nothing, so it must not stop you marking the span yourself (addSegment
        // keeps a rejection beside a later coding the same way).
        const cur = get().stretches;
        const i = cur.findIndex((x) => x.status !== "rejected" && x.pid === st.pid && x.start === st.start && x.end === st.end
          && x.dim === st.dim && x.value === st.value);
        // the same section as one still waiting for you: marking it is your yes
        if (cur[i]?.status === "candidate") get().setStretchStatus(i, "accepted");
        if (i >= 0) return;
        get().pushUndo();
        set({ stretches: [...cur, st] });
      },
      // The brief is not project-shaped state that a run may quietly rewrite:
      // it is something the researcher wrote. Only these two, both behind an
      // explicit button, change it.
      setStudyBrief: (pid, text) => set({ studyBrief: { ...get().studyBrief, [pid]: text } }),
      clearStudyBrief: (pid) => {
        const next = { ...get().studyBrief };
        delete next[pid]; // DELETE, not "": an empty string is a real override
        set({ studyBrief: next });
      },
      setSubstBrief: (pid, text) => set({ substBrief: { ...get().substBrief, [pid]: text } }),
      clearSubstBrief: (pid) => {
        const next = { ...get().substBrief };
        delete next[pid];
        set({ substBrief: next });
      },

      // A run's proposals land in ONE store gesture. markStretch owns its own
      // pushUndo, so looping it over thirty proposals would leave thirty undo
      // entries and thirty presses of Ctrl+Z to take a run back — F3 settled
      // this shape already (one push per run; addSegment pushes nothing).
      landSections: (pid, proposals, proposedBy, runId) => {
        if (!proposals.length) return 0;
        get().pushUndo(runId);
        set({ stretches: [...get().stretches, ...proposals.map((p) => ({
          pid, start: p.start, end: p.end, dim: p.dim, value: p.value,
          status: "candidate" as const, proposedBy, why: p.why, ...(runId ? { runId } : {}),
        }))] });
        return proposals.length;
      },
      setStretchStatus: (i, status) => {
        const cur = get().stretches;
        const stretch = cur[i];
        if (!stretch || stretch.status === status) return;
        get().pushUndo();
        set({ stretches: foldSections(cur.map((x, k) => k === i ? { ...x, status } : x)) });
        // A later change of mind is another decision in the history. Hand-drawn
        // sections have no AI prefix and remain ordinary edits rather than
        // model-proposal verdicts.
        if (isAiProposed(stretch.proposedBy) && status !== "candidate") {
          get().logDecision({ kind: status === "accepted" ? "accept-section" : "reject-section",
            codes: sectionDecisionLabels([stretch]), ...decisionSourceOf(stretch.proposedBy), moved: 1,
            // `stretch.why` is the model's pitch and remains on the stretch for
            // the review UI. Copying it here would attribute the model's words
            // to the researcher as the reason for their verdict.
            why: "No reason recorded" });
        }
        if (status === "accepted") earcon.accept();
        else if (status === "rejected") earcon.reject();
        announce(`Section ${status}`);
      },
      acceptSections: (pid) => {
        const cur = get().stretches;
        const candidates = cur.filter((x) => x.pid === pid && x.status === "candidate");
        const n = candidates.length;
        if (!n) return 0;
        get().pushUndo();
        set({ stretches: foldSections(cur.map((x) =>
          x.pid === pid && x.status === "candidate" ? { ...x, status: "accepted" as const } : x)) });
        const proposed = candidates.filter((x) => isAiProposed(x.proposedBy));
        if (proposed.length) {
          get().logDecision({ kind: "accept-section", codes: sectionDecisionLabels(proposed),
            ...batchDecisionSource(proposed), moved: proposed.length,
            // The batch control records no researcher-authored note. Its model
            // pitches remain on the stretches, but none may impersonate the
            // researcher's reason in the decision export.
            why: "No reason recorded" });
        }
        earcon.accept();
        announce(`${n} section${n === 1 ? "" : "s"} accepted`);
        return n;
      },
      // Discarding is not rejecting: a rejected stretch is KEPT as memory so a
      // re-run does not propose it again, while a deleted one is forgotten and
      // may come back. Both are offered; the buttons say which is which.
      deleteStretchesBy: ({ pid, status, runId }) => {
        const cur = get().stretches;
        const doomed = cur.filter((x) => x.status === status && (!pid || x.pid === pid)
          && (!runId || x.runId === runId));
        if (!doomed.length) return 0;
        get().pushUndo();
        const gone = new Set(doomed);
        set({ stretches: cur.filter((x) => !gone.has(x)) });
        // Same rule as deleteSegmentsBy: a settled section already has its verdict,
        // and of the candidates only the PROPOSED ones leave a row — a section the
        // researcher drew by hand and then cleared is their own work being undone,
        // not a proposal they declined to judge.
        const proposed = doomed.filter((x) => isAiProposed(x.proposedBy));
        if (status === "candidate" && proposed.length) {
          get().logDecision({ kind: "discard-section", codes: sectionDecisionLabels(proposed),
            ...batchDecisionSource(proposed), moved: proposed.length,
            // A discard row's kind and count already say what happened and to how many.
            // Restating that as the reason prints it twice in the panel and fills the
            // export's `why` column with something the researcher never wrote.
            why: "No reason recorded" });
        }
        announce(`${doomed.length} ${status === "candidate" ? "waiting" : status} section${doomed.length === 1 ? "" : "s"} deleted`);
        return doomed.length;
      },
      unmarkStretch: (i) => {
        get().pushUndo();
        set({ stretches: get().stretches.filter((_, k) => k !== i) });
      },
      // re-label ONE stretch in place (the pill's right-click edit): same
      // dup-guard as markStretch, one undo entry
      editStretch: (i, dim, value) => {
        const cur = get().stretches;
        const st = cur[i];
        const d = dim.trim(), v = value.trim();
        if (!st || !d || !v || (st.dim === d && st.value === v)) return false;
        const same = cur.filter((x, k) => k !== i && x.status !== "rejected" && x.pid === st.pid && x.start === st.start
          && x.end === st.end && x.dim === d && x.value === v);
        if (same.some((x) => x.status !== "candidate")) return false;
        get().pushUndo();
        // a proposal waiting to say the same thing is answered by yours
        set({ stretches: cur.map((x, k) => (k === i ? { ...x, dim: d, value: v } : x)).filter((x) => !same.includes(x)) });
        return true;
      },
      setStretchColor: (value, color) =>
        set({ ui: { ...get().ui, stretchColors: { ...get().ui.stretchColors, [value.toLowerCase().trim()]: color } } }),
      setCodePlan: (plan) => { get().pushUndo(); set({ codePlan: plan }); },
      resetMapLayout: (stage) => {
        const s = get();
        if (!Object.keys(s.mapPositions[stage]).length && !Object.keys(s.mapIslandPos[stage]).length) {
          announce("The layout is already the default"); return false;
        }
        get().pushUndo();
        // only THIS stage: the other one's layout is a different piece of work
        set({
          mapPositions: { ...s.mapPositions, [stage]: {} },
          mapIslandPos: { ...s.mapIslandPos, [stage]: {} },
        });
        announce("Layout reset");
        return true;
      },
      undoGroupRun: ({ runId, before, row }) => {
        const s = get();
        if (!ownsGroups("codeAreas" in before ? s.codeAreas : s.codeGroups, runId)) return;
        s.pushUndo();
        set("codeAreas" in before ? {
          ...restoreLayout({ ...s, ...regroup(s, { codeAreas: before.codeAreas }) }, "areas", {}, before.islands),
          codeAreas: before.codeAreas, codeAreasFp: before.codeAreasFp,
        } : {
          ...restoreLayout({ ...s, ...regroup(s, { codeGroups: before.codeGroups }) }, "themes", before.positions, before.islands),
          codeGroups: before.codeGroups,
        });
        s.markDecisionUndone(row);
      },
      applyThemeGroups: (groups) => {
        get().pushUndo();
        set({
          codeGroups: groups.filter((g) => g.codes.length > 0),
          // a fresh theming lays the ISLAND stage out again; Reconcile keeps its own
          mapPositions: { ...get().mapPositions, themes: {} },
          mapIslandPos: { ...get().mapIslandPos, themes: {} },
        });
      },
      applyReconcilePlan: (clusters, actions, resetLayout, source, model, runId) => {
        const at = new Date().toISOString();
        // stamp where these came from ONCE, here, where a run lands — the
        // ledger row is written much later, when the researcher accepts, and
        // by then nothing else remembers whose idea it was. Only UNSTAMPED
        // entries: a scoped rerun carries surviving pending proposals through
        // (mergeScopedClusters / mergeFocusResults), and those already know
        // their origin — restamping would credit e.g. a wording-sweep capsule
        // to a model that never saw it.
        // `fresh`: only this run's own proposals — an unstamped pending one
        // (a project saved before stamping) is not this run's to claim either
        const from = <T extends { source?: DecisionSource; model?: string; at?: string }>(x: T, fresh: boolean): T =>
          source && fresh && !x.source ? { ...x, source, ...(model ? { model } : {}), ...(runId ? { runId } : {}), at } : x;
        // The answer lands in the codebook as it is NOW, not as it was sent:
        // a code renamed or deleted while the request ran is a member of
        // nothing, and an action naming it would act on nothing (or on a
        // later code that reuses the name). A rename onto a name another code
        // already holds goes too: the run may never have seen that code
        // (island scope), and renameCode would quietly make it a merge.
        const cb = get().codebook;
        const live = (k?: string) => !!k && Object.hasOwn(cb, k);
        const taken = (code: string, name?: string) =>
          !!name && Object.keys(cb).some((k) => k !== code && norm(k) === norm(name));
        // D3: a pair turned down in either finder is not proposed again. Only
        // what this run proposed: a capsule carried through a scoped rerun
        // (it has a cid) or one made by hand stays as it is. A member leaves a
        // fresh cluster when its pair with ANY member kept so far was refused,
        // so no two refused codes end up merged together.
        const refused = refusedPairs(get().ledger);
        let droppedC = 0;
        clusters = clusters.map((c) => {
          if (c.cid !== undefined || !refused.size) return c;
          const kept = [c.survivor];
          for (const m of c.codes) if (m !== c.survivor && !kept.some((k) => refused.has(pairKey(m, k)))) kept.push(m);
          // counted only when nothing is left to merge; a trimmed one still lands
          if (kept.length < 2) droppedC++;
          return kept.length < c.codes.length ? { ...c, codes: c.codes.filter((m) => kept.includes(m)) } : c;
        });
        const had = new Set(get().codePlan.map((a) => JSON.stringify([a.code, a.action, a.into ?? "", a.newName ?? ""])));
        const n0 = actions.length;
        actions = actions.filter((a) => had.has(JSON.stringify([a.code, a.action, a.into ?? "", a.newName ?? ""])) || !refused.has(actionKey(a)));
        const dropped: { clusters: number; actions: number; stale?: number; staleClusters?: number } =
          { clusters: droppedC, actions: n0 - actions.length };
        // a whole-codebook run replaces what is pending: but one whose every
        // proposal was refused has nothing to replace it with, and must not
        // clear the pending work (and its placements) while saying nothing landed
        if (resetLayout && droppedC + dropped.actions > 0 && !actions.length
          && !clusters.some((c) => c.codes.length >= 2)) return dropped;
        const kept = actions.filter((a) => live(a.code)
          && (a.action !== "merge" || live(a.into))
          && (a.action !== "rename" || !taken(a.code, a.newName)));
        // this run's own: a capsule without a cid, an action that is not one
        // of the plan's own objects. By identity, not by value: every caller
        // carries pending actions through as they are (mergeScopedClusters,
        // mergeFocusResults), and an answer that proposes A → X again is a
        // new proposal — its model gets the credit, its drop gets counted.
        const pendingObjs = new Set<CodePlanAction>(get().codePlan);
        const isNew = (a: CodePlanAction) => !pendingObjs.has(a);
        const plan = kept.map((a) => from(a, isNew(a)));
        // the sanitizer already enforced a valid member survivor; keep that
        // deliberate direction, fall back to evidence only when it broke
        // (normalizeClusters does both, after dropping members that are gone)
        const keptClusters = normalizeClusters(get(), clusters);
        // what the codebook as it is now could not take: not refused, not
        // landed. Only this run's own: a pending proposal going stale beside
        // them is not one the receipt counted in, so it must not be counted out
        const staleA = actions.filter(isNew).length - kept.filter(isNew).length;
        const staleC = clusters.filter((c) => c.cid === undefined && c.codes.length >= 2).length
          - keptClusters.filter((c) => c.cid === undefined).length;
        if (staleA > 0) dropped.stale = staleA;
        if (staleC > 0) dropped.staleClusters = staleC;
        // Nothing of this run's own survived, and something was thrown away:
        // there is nothing to replace the pending work with, whatever the scope.
        // A scoped caller has already taken out what the answer was to replace
        // (mergeScopedClusters, mergeFocusResults); landing that would clear it
        // under a receipt that says nothing landed, with no run to undo it by.
        // An answer that proposed nothing at all still replaces: "fine as they
        // are" is an answer.
        if (!keptClusters.some((c) => c.cid === undefined) && !kept.some(isNew)
          && droppedC + dropped.actions + Math.max(staleA, 0) + Math.max(staleC, 0) > 0) return dropped;
        // A cluster's newName is decided here too, against every code and every
        // proposal that will be pending — the sanitizer saw only what was sent
        // (an island, a focus set), and applyCluster folds a code that already
        // holds the name into the merge. A live code outside the cluster keeps
        // its name and the cluster keeps the survivor's (the sanitizer's rule);
        // two proposals naming the same concept are told apart as "Name (2)",
        // the way sanitizeClusterReply keeps two areas apart. Only this run's
        // own: a carried capsule's name was settled before (a name you typed,
        // even one that folds the group into an existing code, is your call),
        // and it is reserved first so a fresh one cannot take it.
        const names = new Set(keptClusters.flatMap((c) => (c.cid !== undefined && c.newName ? [norm(c.newName)] : [])));
        const heldOutside = (c: CodeCluster, name: string) =>
          Object.keys(cb).some((k) => !c.codes.includes(k) && norm(k) === norm(name));
        const named = (c: CodeCluster): CodeCluster => {
          if (!c.newName || c.cid !== undefined) return c;
          if (heldOutside(c, c.newName)) { const { newName: _drop, ...rest } = c; return rest; }
          let name = c.newName;
          for (let i = 2; names.has(norm(name)) || heldOutside(c, name); i++) name = `${c.newName} (${i})`;
          names.add(norm(name));
          return name === c.newName ? c : { ...c, newName: name };
        };
        const landed = stampCids(keptClusters.map(named).map((c) => from(c, c.cid === undefined)));
        if (runId) {
          const s = get();
          const fresh = [...landed, ...plan].filter((p) => p.runId === runId);
          // No replacement survived validation, so there would be nothing
          // on the receipt to undo a layout reset or a displaced proposal.
          if (!fresh.length && resetLayout) return dropped;
          const carried = new Set(landed.map((c) => c.cid));
          const prior: PriorPlan = {
            actions: s.codePlan.filter((a) => !plan.includes(a)),
            clusters: s.codeClusters.filter((c) => !carried.has(c.cid)),
            proposed: new Set(),
            ...(resetLayout ? { layout: { positions: s.mapPositions.reconcile, islands: s.mapIslandPos.reconcile } } : {}),
          };
          // A rerun can replace a cluster with actions or vice versa. Track
          // which codes got replacements, including ones later decided.
          for (const item of fresh) {
            item[displaced] = prior;
            for (const code of "codes" in item ? item.codes : [item.code]) prior.proposed.add(code);
          }
        }
        get().pushUndo();
        set({
          codeClusters: landed,
          codePlan: plan,
          ...(resetLayout ? {
            mapPositions: { ...get().mapPositions, reconcile: {} },
            mapIslandPos: { ...get().mapIslandPos, reconcile: {} },
          } : {}),
        });
        return dropped;
      },
      // a completed Reconcile drop: position + membership change, ONE entry.
      // targetCi === null leaves whatever cluster the code was in (outside is
      // just outside); a number joins that cluster (leaving any other).
      // The batched drop. React Flow reports a multi-selection drag ONCE, with
      // the whole set, so filing only the grabbed node left every other
      // selected code snapping back to its packed spot on the next rebuild.
      applyMapDrop: (d) => {
        const s = get();
        const stage = d.stage;
        let clusters = s.codeClusters;
        for (const { code, ci } of d.reconcile ?? []) {
          const cur = clusters.findIndex((c) => c.codes.includes(code));
          // null is "in no cluster", which findIndex spells -1
          if (cur === (ci ?? -1)) continue;
          clusters = clusters.map((c, i) => {
            let codes = c.codes;
            if (i === cur) codes = codes.filter((x) => x !== code);
            if (i === ci && !codes.includes(code)) codes = [...codes, code];
            return codes === c.codes ? c : { ...c, codes };
          });
        }
        if (clusters !== s.codeClusters) {
          clusters = clusters
            .filter((c) => c.codes.length >= 2)
            .map((c) => ({ ...c, survivor: bestSurvivor(get(), c.codes, c.survivor) }));
        }
        let groups = s.codeGroups;
        const positions = { ...s.mapPositions[stage], ...(d.chips ?? {}) };
        for (const { code, gi } of d.themes ?? []) {
          const cur = groups.findIndex((g) => g.codes.includes(code));
          if (cur === gi) continue;
          groups = groups.map((g, i) => ({
            ...g,
            codes: i === gi ? [...g.codes, code] : g.codes.filter((x) => x !== code),
          }));
        }
        let areas = s.codeAreas;
        for (const { code, ai } of d.areas ?? []) {
          const cur = areas.findIndex((a) => a.codes.includes(code));
          if (cur === ai) continue;
          areas = areas.map((a, i) => ({
            ...a,
            codes: i === ai ? [...a.codes, code] : a.codes.filter((x) => x !== code),
          }));
        }
        // the caller decides which codes forget their spot; a membership change
        // no longer implies it, because leaving a container to open canvas must
        // leave the code exactly where it was dropped
        for (const code of d.tidy ?? []) delete positions[code];
        const islands = { ...s.mapIslandPos[stage], ...(d.islands ?? {}) };
        // A keyboard move commits on every arrow keyup, so letting go of a
        // diagonal's two arrows drops twice, the second time onto the spot the
        // first already saved. Only a drop that changed something is a step.
        const samePos = (a: Record<string, { x: number; y: number }>, b: Record<string, { x: number; y: number }>) =>
          Object.keys(a).length === Object.keys(b).length
          && Object.entries(a).every(([k, p]) => Object.hasOwn(b, k) && b[k].x === p.x && b[k].y === p.y);
        if (clusters !== s.codeClusters || groups !== s.codeGroups || areas !== s.codeAreas
          || !samePos(positions, s.mapPositions[stage]) || !samePos(islands, s.mapIslandPos[stage])) get().pushUndo();
        // still set on a no-op: the rebuild it triggers is what snaps a chip
        // dragged around inside its own container back to its packed spot
        set({
          codeClusters: clusters,
          mapPositions: { ...s.mapPositions, [stage]: positions },
          ...regroup({ ...s, mapIslandPos: { ...s.mapIslandPos, [stage]: islands } }, { codeGroups: groups, codeAreas: areas }),
        });
      },
      reconcileDrop: (code, pos, targetCi, undoable = true) => {
        if (undoable) get().pushUndo();
        const s = get();
        const cur = s.codeClusters.findIndex((c) => c.codes.includes(code));
        let clusters = s.codeClusters;
        if (cur !== targetCi) {
          clusters = clusters.map((c, i) => {
            let codes = c.codes;
            if (i === cur) codes = codes.filter((x) => x !== code);
            if (i === targetCi && !codes.includes(code)) codes = [...codes, code];
            return codes === c.codes ? c : { ...c, codes };
          })
          .filter((c) => c.codes.length >= 2)
          // membership changed here, so re-derive — but only where it had to:
          // a survivor still in its cluster keeps the direction it was given
          // (an evicted survivor is no longer a member and falls back)
          .map((c) => ({ ...c, survivor: bestSurvivor(get(), c.codes, c.survivor) }));
        }
        set({ codeClusters: clusters,
          mapPositions: { ...s.mapPositions, reconcile: { ...s.mapPositions.reconcile, [code]: pos } } });
      },
      // Adjusting the layout is a layout EDIT, not a view mode: it writes the
      // nudged positions like a hand-drag would, so it persists, exports, and
      // comes back with one undo — unlike the old view-only spread, which
      // vanished on reload and could not be reasoned about.
      applyMapLayout: (chips, islands, moved, stage) => {
        const s = get();
        // `moved` counts what actually shifted; the maps carry EVERY top-level
        // position so the packer cannot refill the gaps that were just opened
        if (!moved) { announce("Nothing was overlapping at this zoom"); return; }
        get().pushUndo();
        set({
          mapPositions: { ...s.mapPositions, [stage]: { ...s.mapPositions[stage], ...chips } },
          mapIslandPos: { ...s.mapIslandPos, [stage]: { ...s.mapIslandPos[stage], ...islands } },
        });
        announce(`Adjusted ${moved} position${moved === 1 ? "" : "s"} so nothing overlaps at this zoom`);
      },
      applyCluster: (ci) => {
        const s0 = get();
        const c = s0.codeClusters[ci];
        if (!c || c.codes.length < 2) return;
        get().pushUndo();
        // the proposal leaves the plan, then the merges + rename apply through
        // the same integrity path mergeCode/renameCode use — but silently, so
        // the whole cluster is ONE history entry
        set({ codeClusters: s0.codeClusters.filter((_, i) => i !== ci) });
        // counted before the merges run, or there is nothing left to count
        let moved = c.codes.filter((m) => m !== c.survivor).reduce((n, m) => n + countCode(s0, m), 0);
        for (const m of c.codes) if (m !== c.survivor) mergeInto(get, set, m, c.survivor);
        // the ledger row names the code that actually survived: a typed name
        // that norm-collides with an existing code MERGES into it, and the row
        // must not name an alias nobody can open
        let kept = c.survivor;
        const folded = c.codes.filter((m) => m !== c.survivor);
        if (c.newName && c.newName !== c.survivor) {
          const s1 = get();
          const existing = Object.keys(s1.codebook).find((k) => norm(k) === norm(c.newName!) && k !== c.survivor);
          if (existing) {
            // the survivor's own name folds away too — the row records it, or
            // its verdicts, provenance, and history stop following the merge
            mergeInto(get, set, c.survivor, existing); kept = existing;
            folded.push(c.survivor);
            moved += countCode(s0, c.survivor);
          }
          else {
            renameInto(get, set, c.survivor, c.newName!); kept = c.newName!;
            // the row names the survivor's old name as well, or its history
            // (an accepted AI rename, its verdicts) stops at the new name —
            // unless it IS the new name in another case, which is one identity
            if (norm(c.survivor) !== norm(kept)) folded.push(c.survivor);
          }
        }
        set({ ...pruneGrounds(get()), hotbarCache: hotbarCodes(get()) });
        // one row for the capsule, not one per member merge: what the
        // researcher decided was "these are one code", once
        get().logDecision({
          kind: "merge",
          // a member's name typed as the new name came back as the survivor's:
          // listed once, as what survived
          codes: [kept, ...folded.filter((f) => norm(f) !== norm(kept))],
          source: c.source ?? "you",
          ...(c.model ? { model: c.model } : {}),
          why: c.rationale || `Merged ${c.codes.length} codes into “${kept}”`,
          moved, now: countCode(get(), kept),
        });
        announce(`Merged ${c.codes.length} codes into ${kept}`);
      },
      // A rejected proposal is evidence: "the model suggested 41 merges and the
      // researcher took 34" is only sayable if the sevens are written down too.
      dismissCluster: (ci) => {
        const c = get().codeClusters[ci];
        if (!c) return;
        get().pushUndo();
        set({ codeClusters: get().codeClusters.filter((_, i) => i !== ci) });
        get().logDecision({
          kind: "dismiss",
          // the survivor's REAL name, not a newName typed into the halo: a
          // dismiss renamed nothing, and the wording sweep's refusedPairs()
          // matches this row against actual code names — a typed name here
          // would let the sweep re-nag a pair the researcher just turned down
          codes: [c.survivor, ...c.codes.filter((m) => m !== c.survivor)],
          source: c.source ?? "you",
          ...(c.model ? { model: c.model } : {}),
          why: c.rationale || "No reason recorded",
        });
        // D3: the same pair waiting in Find duplicates is refused now too
        const refused = refusedPairs(get().ledger);
        set({ mergeProposals: get().mergeProposals.filter((p) => !refused.has(pairKey(p.from, p.into))) });
      },
      undoProposalRun: (runId) => {
        const s = get();
        const codebook = { ...s.codebook };
        let removed = false;
        for (const [code, entry] of Object.entries(codebook)) {
          if (entry.defDraft?.runId !== runId || !draftWaiting(entry)) continue;
          const { defDraft, ...rest } = entry;
          const old = defDraft[displaced];
          codebook[code] = old ? { ...rest, defDraft: old } : rest;
          removed = true;
        }
        const pairs = s.mergeProposals.some((p) => p.runId === runId);
        const current = [...s.codeClusters, ...s.codePlan].filter((p) => p.runId === runId);
        if (!removed && !pairs && !current.length) return;
        const patch: Partial<State> = {};
        if (removed) patch.codebook = codebook;
        if (pairs) patch.mergeProposals = s.mergeProposals.flatMap((p) =>
          p.runId !== runId ? p : p[displaced] ?? []);
        if (current.length) {
          const clusters = s.codeClusters.filter((p) => p.runId !== runId);
          const plan = s.codePlan.filter((p) => p.runId !== runId);
          const prior = current[0][displaced];
          if (prior) {
            const waiting = new Set(current.flatMap((p) => "codes" in p ? p.codes : [p.code]));
            const occupied = new Set([...clusters.flatMap((c) => c.codes), ...plan.map((a) => a.code)]);
            const available = (code: string) => Object.hasOwn(s.codebook, code) && !occupied.has(code)
              && (!prior.proposed.has(code) || waiting.has(code));
            clusters.push(...prior.clusters.filter((c) => c.codes.every(available)));
            plan.push(...prior.actions.filter((a) => available(a.code) && (!a.into || Object.hasOwn(s.codebook, a.into))));
            if (prior.layout) Object.assign(patch, restoreLayout(s, "reconcile", prior.layout.positions, prior.layout.islands));
          }
          patch.codeClusters = normalizeClusters(s, clusters); // a code set aside since stays out
          patch.codePlan = plan;
        }
        s.pushUndo();
        set(patch);
      },
      setMergeProposals: (ps, runId) => {
        get().pushUndo();
        const at = new Date().toISOString();
        const fresh = new Set(ps.map((p) => pairKey(p.from, p.into)));
        const previous = new Map(get().mergeProposals.map((p) => [pairKey(p.from, p.into), p]));
        set({ mergeProposals: [...ps.map((p) => ({ ...p, at,
          ...(runId ? { runId, [displaced]: previous.get(pairKey(p.from, p.into)) } : {}) })),
          ...get().mergeProposals.filter((p) => !fresh.has(pairKey(p.from, p.into)))] });
      },
      acceptMergeProposal: (key) => {
        const p = get().mergeProposals.find((x) => pairKey(x.from, x.into) === key);
        if (!p) return;
        const from = p.flipped ? p.into : p.from, into = p.flipped ? p.from : p.into;
        // mergeCode pushes the undo step; the proposal leaves inside it
        get().mergeCode(from, into, p.rationale, "ai", p.model ?? get().ai.model);
        set({ mergeProposals: get().mergeProposals.filter((x) => x !== p) });
      },
      rejectMergeProposal: (key) => {
        const p = get().mergeProposals.find((x) => pairKey(x.from, x.into) === key);
        if (!p) return;
        get().pushUndo();
        // D3: a capsule on the map holding both codes loses the one that is not
        // its survivor (and goes, with fewer than two left), in the same step
        const clusters = get().codeClusters.map((c) => {
          if (!c.codes.includes(p.from) || !c.codes.includes(p.into)) return c;
          const out = c.survivor === p.from ? p.into : p.from;
          return { ...c, codes: c.codes.filter((m) => m !== out) };
        }).filter((c) => c.codes.length >= 2);
        set({ mergeProposals: get().mergeProposals.filter((x) => x !== p), codeClusters: clusters });
        // the row is the memory: refusedPairs reads it, so neither Find
        // duplicates nor Consolidate proposes the pair again until it is undone
        get().logDecision({
          kind: "dismiss", codes: [p.into, p.from], source: "ai", model: p.model ?? get().ai.model,
          why: p.rationale || "A suggested merge, rejected",
        });
      },
      flipMergeProposal: (key) => {
        if (!get().mergeProposals.some((x) => pairKey(x.from, x.into) === key)) return;
        // its own step: the snapshots carry mergeProposals, so without one the
        // next Ctrl+Z would take the flip back along with an older change
        get().pushUndo();
        set({ mergeProposals: get().mergeProposals.map((x) =>
          pairKey(x.from, x.into) === key ? { ...x, flipped: !x.flipped } : x) });
      },
      setClusterNote: (cid, note) => set({ codeClusters: get().codeClusters.map((c) =>
        (c.cid === cid ? { ...c, ...note } : c)) }),
      setCodeClusters: (clusters) => {
        get().pushUndo();
        // a code is in ONE capsule: the last to claim it wins, because a new
        // proposal is appended after the ones it may take codes from
        const owner = new Map(clusters.flatMap((c, i) => c.codes.map((x) => [x, i] as const)));
        set({ codeClusters: stampCids(clusters)
          .map((c, i) => (c.codes.every((x) => owner.get(x) === i) ? c
            : { ...c, codes: c.codes.filter((x) => owner.get(x) === i) }))
          // one policy for every cluster entering the store: a survivor that is
          // still a member holds (renaming a halo or storing a glimpse must not
          // silently flip a merge's direction), and anything else falls back to
          // the best-evidenced member
          .filter((c) => c.codes.length >= 2)
          .map((c) => ({ ...c, survivor: bestSurvivor(get(), c.codes, c.survivor) })) });
      },
      setLastPid: (pid) => set({ lastPid: pid }),
      // Newest first: the list is a record of what you asked, read most-recent
      // down. Not undoable — an answer costs an API call, and Ctrl+Z after some
      // unrelated edit must never be able to spend it again.
      addAnswer: (a) => {
        const aid = get().nextAid;
        set({ answers: [{ ...a, aid, at: new Date().toISOString() }, ...get().answers], nextAid: aid + 1 });
      },
      deleteAnswer: (aid) => set({ answers: get().answers.filter((x) => x.aid !== aid) }),
      // One row per CITATION, so the file joins against coded-segments.csv on
      // segment_ref — an answer you can't trace back to the excerpts is not
      // something to put in a methods section.
      exportAnswers: () => {
        const rows: Record<string, string>[] = [];
        for (const a of [...get().answers].reverse()) {
          // the scope goes out in full, in its own columns: a count of codes told
          // a later reader nothing about WHICH material the answer covered, and a
          // space-joined list is ambiguous for names that contain spaces
          const meta = {
            asked_at: a.at, question: a.question, model: a.model,
            scope_transcripts: a.scope.pids.join("; "),
            scope_codes: a.scope.excerpts ? a.scope.codes.join("; ") : "",
            scope_material: [a.scope.excerpts && "excerpts", a.scope.events && "events"].filter(Boolean).join("; "),
          };
          const add = (kind: string, text: string, ref: string) =>
            rows.push({ ...meta, kind, point: text, ref });
          for (const p of a.points) for (const r of p.refs) add("point", p.text, r);
          for (const u of a.unsupported) add("unsupported", u, "");
          // an answer that produced nothing is still a question that was asked
          if (!a.points.length && !a.unsupported.length) add("empty", "", "");
        }
        return toCSV(rows, ["asked_at", "question", "kind", "point", "ref",
          "scope_transcripts", "scope_codes", "scope_material", "model"]);
      },
      // a colour chosen by hand is LOCKED: a later recolour pass can be asked to
      // keep these and colour the generated ones around them
      // (one undo step per code however many colours the picker tried on the way:
      // its custom field fires on every movement)
      setColor: (code, color) => {
        get().pushUndo("color:" + code);
        set({ codebook: { ...get().codebook, [code]: { ...get().codebook[code], color, colorLock: true } } });
      },

      // Recolour the whole codebook so that no two codes appearing on the same
      // line share a colour (codeColors.ts does the graph colouring). Undoable —
      // it rewrites every code's colour, which is exactly the kind of sweeping
      // change Ctrl+Z exists for. Returns how many colours actually moved.
      recolorCodes: (keepManual) => {
        const s = get();
        const codes = Object.keys(s.codebook);
        if (!codes.length) return 0;
        s.pushUndo();
        const locked = keepManual
          ? Object.fromEntries(codes.filter((c) => s.codebook[c].colorLock).map((c) => [c, s.codebook[c].color]))
          : {};
        const plan = recolorPlan(codes, conflictGraph(s.segments), locked);
        const cb = { ...s.codebook };
        let changed = 0;
        for (const c of codes) {
          const color = plan[c] ?? cb[c].color;
          if (color.toLowerCase() !== cb[c].color.toLowerCase()) changed++;
          // recolouring everything discards the hand-picked colours, so the locks
          // they stood for go with them
          cb[c] = keepManual ? { ...cb[c], color } : { ...cb[c], color, colorLock: false };
        }
        set({ codebook: cb });
        return changed;
      },
      // Undoable like every other codebook edit (rename/merge/delete/colour):
      // applying an AI draft OVERWRITES whatever the researcher had written, and
      // that has to be recoverable. No-ops don't push — an undo entry that
      // restores identical text just eats a slot on the stack.
      setDef: (code, def, ai) => {
        const cur = get().codebook[code];
        if (!Object.hasOwn(get().codebook, code) || (cur.def === def && !!cur.defAi === (!!def && ai === true))) return;
        get().pushUndo();
        const codebook = { ...get().codebook, [code]: { ...cur, def, defAi: !!def && ai === true } };
        set({ ...staleGrounds(get(), codebook), codebook });
      },
      // Draft definitions used to write straight into the codebook, replacing
      // definitions the researcher had written, with one Ctrl+Z for the whole
      // run and no row in Decisions. Now a run only PROPOSES: each draft waits on
      // its code until you accept, edit or reject it, as every other codebook run
      // in the app already does. Landing is still one undo step, like
      // landSections: the run is one thing that happened.
      landDefDrafts: (drafts, model, runId) => {
        const next = { ...get().codebook };
        const waiting: string[] = [];
        let same = 0, rejected = 0;
        const at = new Date().toISOString();
        for (const d of drafts) {
          const text = d.def.trim();
          if (!Object.hasOwn(next, d.code) || !text) continue;
          const cur = next[d.code];
          // The model is fed the current definition and told to refine it, so an
          // echo is routine. It proposes nothing, and listing it would ask you
          // to rule on your own words.
          if (text === (cur.def ?? "").trim()) { same++; continue; }
          // The same text against the same definition is the proposal you
          // already turned down; a new text, or a definition that has changed
          // since, is a new question and may be asked again.
          const old = cur.defDraft;
          // every wording turned down against this definition, not only the last
          const refused = old?.prev === cur.def
            ? [...(old.refused ?? []), ...(old.status === "rejected" ? [old.text] : [])].slice(-REFUSED_MAX) : [];
          if (refused.includes(text)) { rejected++; continue; }
          next[d.code] = { ...cur, defDraft: {
            text, prev: cur.def, ...(runId ? { runId, [displaced]: old } : {}), model: model.id, modelName: model.name, at, status: "waiting",
            ...(refused.length ? { refused } : {}) } };
          waiting.push(d.code);
        }
        if (waiting.length) {
          get().pushUndo();
          set({ codebook: next });
        }
        return { waiting, same, rejected };
      },
      acceptDefDraft: (code, edited) => {
        const cur = get().codebook[code];
        const draft = Object.hasOwn(get().codebook, code) ? cur.defDraft : undefined;
        if (!draft || !draftWaiting(cur)) return false;
        const text = (edited ?? draft.text).trim();
        if (!text) return false;
        // Verbatim model text stays marked AI however it got here, including
        // an editor opened and saved without a change: nobody shaped it, so
        // nobody may be credited with it. Any change makes the words yours.
        const ai = text === draft.text;
        get().pushUndo();
        const { defDraft: _gone, ...rest } = cur;
        const codebook = { ...get().codebook, [code]: { ...rest, def: text, defAi: ai } };
        set({ ...staleGrounds(get(), codebook), codebook });
        get().logDecision({ kind: "accept-definition", codes: [code], source: "ai", model: draft.model,
          ...(ai ? {} : { edited: true }),
          why: ai ? "Accepted the drafted definition as written"
            : "Edited the drafted definition, then accepted it" });
        announce(`Definition for ${code} ${ai ? "accepted" : "edited and accepted"}`);
        return true;
      },
      acceptDefDrafts: (codes) => {
        const cb = get().codebook;
        // read now: only drafts still waiting are taken
        const take = codes.filter((c) => Object.hasOwn(cb, c) && cb[c].defDraft && draftWaiting(cb[c]));
        if (!take.length) return 0;
        get().pushUndo();
        const next = { ...cb };
        for (const c of take) {
          const { defDraft: draft, ...rest } = next[c];
          next[c] = { ...rest, def: draft!.text, defAi: true };
        }
        set({ ...staleGrounds(get(), next), codebook: next });
        // a row per definition, all inside the one undo step: the methods
        // paragraph counts definitions, and Ctrl+Z marks every row reversed
        for (const c of take) get().logDecision({ kind: "accept-definition", codes: [c], source: "ai",
          model: cb[c].defDraft!.model, why: "Accepted the drafted definition as written" });
        earcon.accept();
        return take.length;
      },
      rejectDefDraft: (code) => {
        const cur = get().codebook[code];
        const draft = Object.hasOwn(get().codebook, code) ? cur.defDraft : undefined;
        if (!draft || !draftWaiting(cur)) return false;
        get().pushUndo();
        set({ codebook: { ...get().codebook, [code]: { ...cur, defDraft: { ...draft, status: "rejected" } } } });
        // the model's words are not the researcher's reason: same rule as
        // setStretchStatus, which keeps the pitch off the verdict row
        get().logDecision({ kind: "reject-definition", codes: [code], source: "ai", model: draft.model,
          why: "Rejected the drafted definition" });
        announce(`Draft for ${code} rejected`);
        return true;
      },
      renameCode: (code, newName, why, source, model, undoable = true) => {
        const name = newName.trim();
        if (!name || name === code) return;
        const s = get();
        const existing = Object.keys(s.codebook).find((c) => norm(c) === norm(name) && c !== code);
        // rename into existing -> merge, and the ledger row says merge, because
        // that is what happened to the data
        // (still under the caller's undo entry when it batches: tell-apart's
        // merge-then-rename is one gesture, collision or not)
        if (existing) { get().mergeCode(code, existing, why, source, model, undoable); return; }
        if (undoable) get().pushUndo();
        renameInto(get, set, code, name);
        set({ hotbarCache: steadyHotbar(get(), s.hotbarCache.map((c) => c === code ? name : c)) });
        get().logDecision({ kind: "rename", codes: [name, code], source: source ?? "you",
          why: why || `Renamed from “${code}”`, ...(model ? { model } : {}),
          now: countCode(get(), name) });
      },
      // One coherent first letter across the whole codebook (AI proposals tend
      // to arrive Capitalized while hand-typed codes are often lowercase).
      // First letter ONLY — the rest of a name is the researcher's wording.
      // One history entry for the whole sweep; pure case changes can't collide
      // (norm-equal names never coexist in the codebook), but guard anyway.
      // returns what it announces, so the Settings row can SHOW the outcome —
      // the sweep's visible effect is behind the modal, and a button whose
      // only answer is a screen-reader line reads as dead
      normalizeCodeCase: (style) => {
        const s = get();
        const tf = (n: string) =>
          (style === "lower" ? n.charAt(0).toLowerCase() : n.charAt(0).toUpperCase()) + n.slice(1);
        const ren = new Map<string, string>();
        for (const k of Object.keys(s.codebook)) {
          const next = tf(k);
          if (next !== k && !Object.hasOwn(s.codebook, next)) ren.set(k, next);
        }
        if (!ren.size) {
          const msg = "No change. The names already match.";
          announce(msg); return msg;
        }
        get().pushUndo();
        const r = (n: string) => ren.get(n) ?? n;
        const cb: State["codebook"] = Object.create(null);
        for (const k of Object.keys(s.codebook)) cb[r(k)] = s.codebook[k];
        set({
          codebook: cb,
          segments: s.segments.map((x) => ren.has(x.code) ? { ...x, code: r(x.code) } : x),
          hotbar: { ...s.hotbar, pinned: s.hotbar.pinned.map(r) },
          codeGroups: s.codeGroups.map((g) => ({ ...g, codes: g.codes.map(r) })),
          codeAreas: s.codeAreas.map((g) => ({ ...g, codes: g.codes.map(r) })),
          codePlan: s.codePlan.map((a) => ({ ...a, code: r(a.code), ...(a.into ? { into: r(a.into) } : {}) })),
          mergeProposals: s.mergeProposals.map((p) => ({ ...p, from: r(p.from), into: r(p.into) })),
          codeClusters: s.codeClusters.map((c) => ({ ...c, survivor: r(c.survivor), codes: c.codes.map(r),
            // same members under new spelling: the glimpse is NOT stale
            ...(c.descCodes ? { descCodes: c.descCodes.map(r) } : {}),
            ...(c.againstCodes ? { againstCodes: c.againstCodes.map(r) } : {}) })),
          // a case sweep must not cost the researcher their map layout
          mapPositions: mapLayouts(s.mapPositions,
            (rec) => Object.fromEntries(Object.entries(rec).map(([k, v]) => [r(k), v]))),
        });
        set({ hotbarCache: steadyHotbar(get(), s.hotbarCache.map(r)) });
        const msg = `${ren.size} code name${ren.size === 1 ? "" : "s"} now start ${style === "lower" ? "lowercase" : "with a capital"}`;
        announce(msg);
        return msg;
      },
      deleteCode: (code, why) => {
        const s = get();
        if (!Object.hasOwn(s.codebook, code)) return;
        get().pushUndo();
        const lost = s.segments.filter((x) => norm(x.code) === norm(code)).length;
        const cb = { ...s.codebook }; delete cb[code];
        set({
          codebook: cb,
          segments: s.segments.filter((x) => norm(x.code) !== norm(code)), // A: drop its segments too
          hotbar: { ...s.hotbar, pinned: s.hotbar.pinned.filter((c) => c !== code) },
          ...regroup(s, {
            codeGroups: s.codeGroups.map((g) => ({ ...g, codes: g.codes.filter((c) => c !== code) })),
            codeAreas: s.codeAreas.map((g) => ({ ...g, codes: g.codes.filter((c) => c !== code) })) }),
          codePlan: s.codePlan.filter((a) => a.code !== code && a.into !== code),
          // a deleted member leaves its cluster; a deleted survivor (or a
          // cluster thinned below 2) drops the whole proposal
          codeClusters: s.codeClusters
            .map((c) => ({ ...c, codes: c.codes.filter((x) => x !== code) }))
            .filter((c) => c.survivor !== code && c.codes.length >= 2),
          mergeProposals: s.mergeProposals.filter((p) => p.from !== code && p.into !== code),
          mapPositions: mapLayouts(s.mapPositions, (rec) => dropKey(rec, code)),
        });
        set({ ...pruneGrounds(get()), hotbarCache: steadyHotbar(get(), get().hotbarCache) });
        get().logDecision({ kind: "delete", codes: [code], source: "you",
          why: why || `Deleted the code and its ${lost} coding${lost === 1 ? "" : "s"}`, moved: lost });
      },
      mergeCode: (from, into, why, source, model, undoable = true) => {
        if (norm(from) === norm(into)) return;
        if (undoable) get().pushUndo();
        const moved = countCode(get(), from);
        // segment dedup inside includes proposedBy + status: two coders at the
        // same span, or an accepted vs a candidate, are distinct data — not
        // duplicates the merge should collapse (matches addSegment's dedup).
        // The definition carries over when the survivor has none.
        mergeInto(get, set, from, into);
        set({ ...pruneGrounds(get()), hotbarCache: steadyHotbar(get(), get().hotbarCache) });
        get().logDecision({ kind: "merge", codes: [into, from], source: source ?? "you",
          why: why || `Merged “${from}” into “${into}”`, ...(model ? { model } : {}),
          moved, now: countCode(get(), into) });
      },
      // Parking never touches segments — that is the whole point of it existing
      // beside rejectCode. hotbarCache is rebuilt because a parked code must
      // stop being offered by the digit keys.
      setParked: (code, parked, why) => {
        const s = get();
        const cur = s.codebook[code];
        if (!Object.hasOwn(s.codebook, code) || !!cur.parked === parked) return;
        get().pushUndo();
        set({ codebook: { ...s.codebook, [code]: { ...cur, parked: parked || undefined } } });
        set({ hotbarCache: steadyHotbar(get(), get().hotbarCache),
          ...(parked ? { codeClusters: normalizeClusters(get(), get().codeClusters) } : {}) });
        get().logDecision({ kind: parked ? "park" : "unpark", codes: [code], source: "you",
          now: countCode(get(), code),
          why: why || (parked
            ? "Set aside from the working codebook; its excerpts are untouched"
            : "Brought back into the working codebook") });
        announce(parked ? `${code} set aside` : `${code} back in the codebook`);
      },
      // No pushUndo and no state: the ledger row IS the outcome. Reading a
      // code and deciding it stands is a decision worth recording — it is what
      // makes a second pass through the tail skip it — but there is nothing to
      // reverse, so undo leaves these alone (see INERT_DECISIONS).
      noteVerdict: (code, why) => {
        if (!Object.hasOwn(get().codebook, code)) return;
        get().logDecision({ kind: "keep", codes: [code], source: "you",
          why: why || "Read its excerpts; the code stands as it is" });
        announce(`${code} kept`);
      },
      // The sentence that separates two codes is the definition of each, so it
      // lands as ONE act: two setDefs would be two undo steps with a state in
      // between where one code is defined and the other is not, which is not a
      // state the researcher ever chose.
      defineBoth: (a, b, def, source, model) => {
        const s = get();
        const text = def.trim();
        if (!text || !Object.hasOwn(s.codebook, a) || !Object.hasOwn(s.codebook, b) || a === b) return;
        get().pushUndo();
        const codebook = { ...s.codebook,
          [a]: { ...s.codebook[a], def: text, defAi: false },
          [b]: { ...s.codebook[b], def: text, defAi: false } };
        set({ ...staleGrounds(s, codebook), codebook });
        // NOT "keep": this row changed state (two definitions), so undo must
        // be able to strike it — keep is inert and restore() would skip it.
        // source/model: keeping apart an AI-proposed pair answers the AI's
        // question, with the same provenance merging it would have carried
        get().logDecision({ kind: "define", codes: [a, b], source: source ?? "you", why: text,
          ...(model ? { model } : {}) });
        // D3: the same pair waiting in Find duplicates is answered too
        set({ mergeProposals: s.mergeProposals.filter((p) => pairKey(p.from, p.into) !== pairKey(a, b)) });
        announce(`${a} and ${b} kept apart, and that sentence is now the definition of both`);
      },
      // The counterpart to noteVerdict. These rows are invisible to undo by
      // design, so taking one back is its own act: the row stays, marked, and
      // the code goes back into whatever queue was skipping it.
      retractVerdict: (at) => {
        const d = get().ledger[at];
        if (!d || d.undone || !INERT_DECISIONS.has(d.kind)) return;
        set({ ledger: get().ledger.map((x, i) => (i === at ? { ...x, undone: true } : x)) });
        announce(`Undone: ${d.codes[0] ?? "that decision"}`);
      },
      togglePin: (code) => {
        const p = get().hotbar.pinned;
        const pinned = p.includes(code) ? p.filter((c) => c !== code) : [...p, code];
        get().pushUndo(); // the pins are snapshotted: see ensureCode
        set({ hotbar: { ...get().hotbar, pinned } });
        if (get().hotbar.mode === "pinned") set({ hotbarCache: hotbarCodes(get()) });
      },
      refreshHotbar: () => set({ hotbarCache: hotbarCodes(get()) }),

      // `sectionRun`: consecutive pushes with the same key are one step (a run's
      // requests, one colour pick)
      pushUndo: (sectionRun) => {
        const s = get();
        const top = s.undoStack.at(-1);
        if (sectionRun && top && !top.kind && top.sectionRun === sectionRun) {
          set({ redoStack: [], selRun: false });
          return;
        }
        const stack = [...s.undoStack, { ...snapshot(s), sectionRun }];
        if (stack.length > UNDO_CAP) stack.shift();
        // clears the selection gesture too: any real edit ends it, so the NEXT click is
        // its own undo step rather than being swallowed as "the same gesture"
        set({ undoStack: stack, redoStack: [], selRun: false }); // new action invalidates redo
      },
      // Selection changes are undoable, but they must not DROWN the real edits: a drag
      // fires selectLine on every mousemove, and holding an arrow key on key-repeat used to
      // push an entry per press -- enough to evict every actual coding edit from the
      // 80-entry stack in about a second. So a RUN of consecutive selection-only changes
      // collapses into the single entry taken before the run; the next real edit (or a
      // mouseup) ends the run. Undo steps back over a whole drag, or a whole burst of
      // arrowing, in one go -- and your coding history survives.
      //
      // (This used to key off a gesture NAME, with the keyboard passing
      // `key:${undoStack.length}` to be unique per press. The stack is capped at 80, so once
      // full that number stops changing, every press produced the same name, and the
      // coalescer swallowed them all: arrow-key selection silently stopped being undoable.
      // A boolean cannot have that bug.)
      pushSelUndo: () => {
        const s = get();
        // (a run whose entry is gone, the stacks cleared under it, is over)
        if (s.selRun && s.undoStack.length) {
          // still inside the run: no new entry, but this IS a new action, so a stale redo
          // branch must not survive it (pushUndo would normally do this)
          if (s.redoStack.length) set({ redoStack: [] });
          return;
        }
        s.pushUndo();           // clears selRun...
        set({ selRun: true });  // ...so claim it after
      },
      endSelGesture: () => set({ selRun: false }),
      // Full snapshots and targeted line or flag entries share one stack.
      // The opposite stack gets the SAME kind, capturing
      // the same slice of state, so undo/redo round-trips whichever kind it meets.
      undo: () => {
        const s = get();
        // the edge of the history is a real answer, not a no-op: say so, or a
        // silent nothing reads as "the undo worked and changed nothing"
        if (!s.undoStack.length) { earcon.nothing(); announce("Nothing left to undo"); return; }
        const o = s.undoStack[s.undoStack.length - 1];
        const back = inverse(s, o);
        // selRun too: the run's entry was just taken back, so the next arrow press
        // needs its own, or the Ctrl+Z after it takes the coding before the run
        set({ redoStack: [...s.redoStack, back], undoStack: s.undoStack.slice(0, -1), selRun: false });
        applyEntry(get, set, o);
        earcon.undo();
        announce("Undone");
      },
      redo: () => {
        const s = get();
        if (!s.redoStack.length) { earcon.nothing(); announce("Nothing left to redo"); return; }
        const o = s.redoStack[s.redoStack.length - 1];
        const back = inverse(s, o);
        set({ undoStack: [...s.undoStack, back], redoStack: s.redoStack.slice(0, -1), selRun: false });
        applyEntry(get, set, o);
        earcon.redo();
        announce("Redone");
      },

      setFontSize: (n) => set({ ui: { ...get().ui, fontSize: n } }),
      setSidebarFontSize: (n) => set({ ui: { ...get().ui, sidebarFontSize: n } }),
      setUi: (patch) => set({ ui: { ...get().ui, ...patch } }),
      // Sign the unsigned work as the current coder. Relabels every "(default)" (and any
      // legacy blank) segment to the committed name — BLANKET, by design: with no
      // provenance flag we can't tell your own default rows from imported ones, and the
      // user owns that call (they're nudged at export before it ships). Call on COMMIT
      // (blur/Enter/save), never per keystroke, or "jo" typed one letter at a time stamps
      // everything "j" and leaves nothing to claim. Dedup after: relabeling can land two
      // rows on the same pid+span+code+coder (e.g. a "(default)" onto an existing name).
      claimUnattributed: () => {
        const by = get().ui.coderName.trim();
        if (!by || by === "(default)") return;
        // nothing unsigned: a name field left without a change must not cost the redo
        if (get().segments.every((s) => s.proposedBy.trim() && s.proposedBy !== "(default)")) return;
        // relabel + dedup DELETES rows, so it goes on the undo stack like
        // resolveImportSign's identical pass (pushUndo also clears redo, which
        // would otherwise restore "(default)" over the name you just claimed)
        get().pushUndo();
        const segments = foldTwins(get().segments
          .map((s) => (s.proposedBy.trim() && s.proposedBy !== "(default)" ? s : { ...s, proposedBy: by })));
        set({ segments });
        set(pruneGrounds(get())); // the dedup above deletes rows
      },
      toggleTheme: () => set({ ui: { ...get().ui, dark: !get().ui.dark } }),
      setHotbarMode: (mode) => { set({ hotbar: { ...get().hotbar, mode } }); set({ hotbarCache: hotbarCodes(get()) }); },
      setZen: (v) => set({ ui: { ...get().ui, zen: v } }),

      exportCSV: () => {
        const s = get();
        // `src` rides along so the dominance rule weighs the spoken text in both
        // runs — otherwise excerpt and excerpt_source could quote two different
        // speakers on the same row, which is a mislabel nothing would catch.
        const rowLines = (seg: Segment) => linesOf(s.transcripts, s.ui.lang, seg.pid)
          .filter((l) => l.id >= seg.start && l.id <= seg.end)
          .map((l) => ({ text: l.text, speaker: l.speaker, src: l.src }));
        const excerptFor = (seg: Segment) => excerptOf(rowLines(seg)).excerpt;
        const sourceFor = (seg: Segment) =>
          excerptOf(rowLines(seg).map((l) => ({ ...l, text: l.src ?? l.text }))).excerpt;
        // Only a study actually being read in a translation earns the second
        // column: adding an empty one to every other export would tell a reader
        // that a source text was looked for and not found.
        const transcribed = s.ui.lang !== "source"
          && Object.values(s.transcripts).some((t) => t.lines.some((l) => l.en?.trim()));
        const fields = ["segment_ref", "pid", "excerpt",
          ...(transcribed ? ["excerpt_source"] : []),
          "code", "proposed_by", "status", "notes"];
        // A parked row belongs to a transcript this workspace has not loaded, and
        // DATA-FORMAT.md promises it passes through untouched. toCSV emits only
        // `fields`, so any column outside this list was being dropped — including
        // excerpt_source, which is in the list only when YOUR OWN workspace is
        // being read in a translation. A colleague's row from a translated study
        // therefore exported as English-only under a header calling it `excerpt`:
        // a wrong quote in an appendix, not a missing column. Same union
        // markerRows already does for events.
        for (const r of s.extSegRows) for (const k of Object.keys(r)) if (!fields.includes(k)) fields.push(k);
        const rows = s.segments.map((seg) => ({
          segment_ref: formatSegRef(seg.pid, seg.start, seg.end),
          pid: seg.pid,
          // the excerpt is quoted in the language the study is being read in,
          // and `excerpt_source` below carries what was actually said — an
          // export is the evidence trail, so it may never hold only a
          // translation (the column is omitted entirely when there is none)
          excerpt: excerptFor(seg),
          excerpt_source: transcribed ? sourceFor(seg) : "",
          // never-empty invariant enforced at the write edge, whatever the source
          code: seg.code, proposed_by: seg.proposedBy.trim() || "(default)", status: seg.status, notes: seg.notes,
        })).concat(s.extSegRows.map((r) => ({ ...r, proposed_by: (r.proposed_by || "").trim() || "(default)" })) as never[]);
        return toCSV(rows, fields);
      },
    }),
    {
      name: FIRST_KEY, // the first project's key; persistence.ts decides which one opens
      // Debounced IndexedDB (see persistence.ts for why localStorage lost the
      // job). A refused write still surfaces: persistence.ts reports save
      // health and the callback below drives saveFailed / the App banner.
      storage: projectStorage as PersistStorage<Partial<State>>,
      partialize: (s) => ({
        transcripts: s.transcripts, segments: s.segments, codebook: s.codebook,
        extSegRows: s.extSegRows, tabs: s.tabs, pinnedTabs: s.pinnedTabs, active: s.active,
        hotbar: s.hotbar, video: s.video, ui: { ...currentUi(s.ui), zen: false }, // zen is per-session view state
        ai: s.ai, aiFlags: s.aiFlags, aiGrounds: s.aiGrounds, aiLog: s.aiLog, ledger: s.ledger, // NB: the API key is not in the store (ai/key.ts)
        markers: s.markers, summaries: s.summaries, projectNotes: s.projectNotes, projectName: s.projectName, codeGroups: s.codeGroups, codeAreas: s.codeAreas, codeAreasFp: s.codeAreasFp, stretches: s.stretches, studyBrief: s.studyBrief, substBrief: s.substBrief, codePlan: s.codePlan, codeClusters: s.codeClusters, mergeProposals: s.mergeProposals, answers: s.answers,
      }),
      onRehydrateStorage: () => (s) => {
        // writes are dropped until hydration lands (a boot-time set() must not
        // clobber the saved project) — open the gate even on an empty/failed
        // hydration, or a fresh workspace would never save at all
        markHydrated();
        scrollFor(activeKey()); // the project that opened brings its own reading positions
        // Thrown from here, it would leave the app waiting for a hydration that
        // never finishes (main.tsx): a blank page on every launch, the work
        // behind it. Kept for the crash screen, and nothing saves over it.
        try { if (s) { migrateState(s); markLoaded(s); } }
        catch (e) { bootError = e; stopSaving(); }
        // after create() returns: a synchronous storage hydrates inside it,
        // before useStore exists
        queueMicrotask(logInterrupted);
      },
    }
  )
);

/** Requests that were on the wire when the open project was last open (the
    page went away mid-request, ai/inflight.ts), logged as interrupted. A mark
    goes only once the project, as opened, already holds its row: that row is
    on disk. Until then (a save that failed, a reload inside the save
    debounce) each open logs it again, and never twice in one log. */
function logInterrupted() {
  const marks = takeInflight(activeKey());
  if (!marks.length) return;
  const id = (r: { at: string; task: string; pid: string; model: string; runId?: string }) =>
    JSON.stringify([r.at, r.task, r.pid, r.model, r.runId]);
  const log = useStore.getState().aiLog;
  const saved = new Set(log.filter((r) => r.outcome === "interrupted").map(id));
  // or the row it was cleared for: saved, but the page went before the mark did.
  // A run sends one request at a time, so its first row since is this one's
  const lost = marks.filter((x) => !saved.has(id({ ...x.call, at: x.at })) && !(x.call.runId && log.some((r) =>
    r.runId === x.call.runId && r.pid === x.call.pid && r.at > x.at)));
  for (const x of marks) if (!lost.includes(x)) clearInflight(x.id);
  if (lost.length) useStore.setState((st) => ({ aiLog: [...st.aiLog, ...lost.map((x) => ({
    ...x.call, at: x.at, inTok: 0, outTok: 0, costUsd: 0, outcome: "interrupted" as const,
  }))] }));
}

/** The observations as they export: only marks whose words are still on the
    line (a correction leaves the old ones behind). The Export menu counts
    these too, so its number is the file's. */
export function noticeRows(s: Pick<State, "tabs" | "transcripts" | "aiFlags">): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  // every loaded transcript, not just open tabs — a closed tab's noticings are
  // still project data; tabs first to keep the familiar row order
  const pids = [...s.tabs, ...Object.keys(s.transcripts).filter((p) => !s.tabs.includes(p))];
  for (const pid of pids) {
    if (!s.transcripts[pid]) continue;
    // A mark is hashed against the text it was made on, so it validates in
    // ONE reading. The screen shows the current reading and rightly hides
    // the rest — but a file called "every observation" that quietly holds
    // half of them because of a display switch is a worse answer, so this
    // asks in both and writes each mark against the words it was made on.
    // both readings that EXIST, not both that are currently selected: which
    // switch happens to be thrown when the file is written is not a fact
    // about the study, and must not decide what the file contains
    const readings = [linesOf(s.transcripts, "source", pid),
      ...(hasTranslation(s.transcripts[pid].lines) ? [linesOf(s.transcripts, "en", pid)] : [])];
    const seen = new Set<string>();
    for (const l of readings.flat()) {
      const f = facing(s.aiFlags[`${pid}:${l.id}`], l.text);
      if (!f || f.hash !== hashLine(l.text)) continue;
      // a line whose two readings are identical (untranslated) appears in
      // both passes and would otherwise export its marks twice; one marked
      // in both readings has two records, and both belong in the file
      if (seen.has(`${l.id}:${f.hash}`)) continue;
      seen.add(`${l.id}:${f.hash}`);
      for (const sp of f.spans) {
        const lens = sp.lens ?? "transcription";
        if (isRepair(sp)) continue;
        rows.push({ pid, line_id: String(l.id), speaker: l.speaker, lens, quote: sp.quote, note: sp.reason, line: l.text });
      }
    }
  }
  return rows;
}

/** Whether the open project holds anything at all: what would be saved of it
    differs from what a blank project would save. Generic on purpose — a
    decision ledger left after its codes were deleted counts, and so will any
    field added later; a false "yes" only means a file opens beside it. */
export function hasProjectWork(s: State): boolean {
  if (Object.keys(s.transcripts).length || s.segments.length) return true; // the cheap, common answer
  const save = useStore.persist.getOptions().partialize!;
  // an "Untitled project 3" given at creation is not something anyone wrote
  const blank = { ...s, ...blankProject(s), ...(isUntitled(s.projectName) ? { projectName: s.projectName } : {}) };
  return JSON.stringify(save(s)) !== JSON.stringify(save(blank));
}

const RUN_WHY: Record<RunDecisionKind, (n: number, s: string) => string> = {
  ground: (n, s) => `Updated the quotes of ${n} excerpt${s}`,
  group: (n) => `Replaced the themes with the ${n} the AI suggested`,
  areas: (n) => `Replaced the areas with the ${n} the AI suggested`,
  summary: () => "Used the drafted session summary",
};
/** One Decisions row for a run whose answer was applied as a whole. Call it
    AFTER the change is in the store (and after its pushUndo, where it has
    one), so undoing that change marks this row reversed like any other. A
    summary is the exception: it is outside the undo history, so its row is
    never flagged by Ctrl+Z (see OUTSIDE_UNDO).
    `codes`: the codes it touched (grounded, or placed in a group or area);
    `moved`: codings grounded, or groups or areas made; omit for a summary. */
/** A run that was tried again: its one row now says what the whole run did. */
export function reviseRunDecision(at: number, { codes, moved }: { codes: string[]; moved: number }): void {
  const d = useStore.getState().ledger[at];
  if (!d || !(d.kind in RUN_WHY)) return;
  useStore.setState({ ledger: useStore.getState().ledger.map((x, i) => (i === at
    ? { ...x, codes, moved, why: RUN_WHY[d.kind as RunDecisionKind](moved, moved === 1 ? "" : "s") } : x)) });
}
export function logRunDecision(kind: RunDecisionKind,
  { codes, moved, model, pid }: { codes: string[]; moved?: number; model: string; pid?: string }): void {
  useStore.getState().logDecision({
    kind, codes, source: "ai", model, why: RUN_WHY[kind](moved ?? 0, moved === 1 ? "" : "s"),
    ...(moved !== undefined ? { moved } : {}), ...(pid ? { pid } : {}),
  });
}

// What another tab's copy can be behind on: everything saved, less which views
// and tabs are open and the personal half of ui.
setWorkOf((state: Partial<State>) => {
  const { active: _a, tabs: _t, pinnedTabs: _p, ui, ...work } = useStore.persist.getOptions().partialize!(state as State);
  return [...Object.values(work), ui?.speakerColors, ui?.speakerWeight, ui?.markerColors, ui?.stretchColors];
});

// Bring a persisted state written by any older build into today's shape.
// Boot's hydration and a project switch (loadProjectState) both pass through
// here; it mutates in place, as persist's rehydrate callback always has.
function migrateState(s: State) {
  s.nextSid = s.segments.reduce((m, x) => Math.max(m, x.sid), 0) + 1; // reduce, not spread: spreading throws past ~65k elements
  // Ascending line ids are an assumption everything downstream makes (see
  // rowsToLines). A workspace saved before that sort existed can hold an
  // out-of-order transcript, and re-import alignment would then compare two
  // differently-ordered line lists and drop or misplace coding.
  for (const t of Object.values(s.transcripts))
    if (t.lines.some((l, i) => i > 0 && l.id < t.lines[i - 1].id))
      t.lines = [...t.lines].sort((a, b) => a.id - b.id);
  s.markers ??= [];
  s.nextMid = s.markers.reduce((m, x) => Math.max(m, x.mid), 0) + 1;
  s.hotbar = cleanHotbar(s.hotbar);
  s.hotbarCache = hotbarCodes(s as State);
  // fields added after a persisted state was written (persist merges shallowly)
  s.ai.lenses ??= ["transcription"];
  s.pinnedTabs ??= [];
  // what parseProject now repairs on the way in, for a workspace that took a
  // hand-edited file before it did: every gate's readout reads these in render
  s.aiLog = cleanAiLog(s.aiLog);
  s.aiFlags = cleanAiFlags(s.aiFlags);
  s.aiGrounds ??= {};
  // a rename or merge row naming no code (History reads its codes[0]), and a
  // pair proposed both ways, as parseProject drops them
  s.ledger = (s.ledger ?? []).filter((d) => d.codes?.length > 0 || (d.kind !== "rename" && d.kind !== "merge"));
  if (Array.isArray(s.mergeProposals)) s.mergeProposals = onePerPair(s.mergeProposals);
  s.codeClusters = stampCids(s.codeClusters ?? [], { fromFile: true });
  s.mergeProposals ??= [];
  s.ui.assistPanel ??= "observations";
  s.studyBrief ??= {}; // added with F7; a workspace saved before it has none
  s.substBrief ??= {}; // F9, likewise
  s.ui.stretchView ??= "show";
  s.ui.tailLimit ??= 1;
  s.ui.stretchBand ??= "sm";
  s.ui.stretchLabel ??= "md";
  s.stretches ??= [];
  s.ui.eventSort ??= "type";
  // normalize, not just default: a corrupt persisted value would make the
  // sidebar chip index SORTS with -1 and crash the whole sidebar
  if (!SORTS.some((x) => x.id === s.ui.codeSort)) s.ui.codeSort = "name";
  s.ui.markerColors ??= {};
  s.ui.eventListHeight = clampEventHeight(s.ui.eventListHeight ?? 200);
  s.ui.videoDockHeight = clampVideoHeight(s.ui.videoDockHeight ?? 0);
  s.summaries ??= {};
  s.projectNotes ??= "";
  s.projectName ??= "";
  s.codeGroups ??= [];
  s.codeAreas ??= [];
  s.codeAreasFp ??= "";
  s.codePlan ??= [];
  s.codeClusters ??= [];
  // same pairwise->cluster migration for a persisted local session
  if (s.codePlan.some((a) => a.action === "merge")) {
    s.codeClusters = [...s.codeClusters,
      ...s.codePlan.filter((a) => a.action === "merge" && a.into).map((a) => ({
        survivor: a.into!, codes: [a.code, a.into!],
        ...(a.newName ? { newName: a.newName } : {}), rationale: a.rationale,
      }))];
    s.codePlan = s.codePlan.filter((a) => a.action !== "merge");
  }
  s.codeClusters = normalizeClusters(s as State, s.codeClusters);
  s.answers ??= [];
  s.nextAid = s.answers.reduce((m, x) => Math.max(m, x.aid), 0) + 1;
  s.ui.summaryLayout ??= "side";
  s.ui.mapMinimap ??= "bottom-right";
  s.ui.mapViewport ??= null;
  s.ui.mapSounds ??= true;
  s.ui.stretchColors ??= {};
  s.ui.soundVolume ??= 1;
  s.ui.mapRing ??= "md";
  s.ui.summarySplit = clampSummarySplit(s.ui.summarySplit ?? 0.5);
  s.ui.groundBold ??= true;
  s.ui.groundWash ??= true;
  s.ui.groundUnderline ??= false;
  s.ui.showNotices ??= true;
  s.ui.hiddenLenses ??= [];
  s.ui.lanePattern ??= false;
  s.ui.scrollSpeed ??= 1;
  s.ui.loopEdit ??= true;
  s.ui.loopSpeed ??= 0.75;
  // bounds moved (44–160 → 64–256): pull an old persisted width into range
  s.ui.minimapWidth = clampMinimapWidth(s.ui.minimapWidth ?? 66);
  // was `string | null` (global) before it went per-transcript — an old
  // scalar value can't be mapped to a pid, so it resets to everyone
  if (typeof s.ui.speakerFocus !== "object" || s.ui.speakerFocus === null) s.ui.speakerFocus = {};
  // dim/collapse were one exclusive mode before they became combinable
  // toggles; the old "collapse" mode dimmed too, so it maps to both on
  const legacyMode = (s.ui as { speakerFocusMode?: string }).speakerFocusMode;
  s.ui.focusDim ??= true;
  s.ui.focusCollapse ??= legacyMode === "collapse";
  s.ui.speakerColors ??= {};
  s.ui.speakerWeight ??= {};
  s.ui.fontFamily ??= "system";
  s.ui.coderName ??= "";
  s.ui.mergeGapOn ??= false;
  s.ui.mergeGap ??= 3;
  s.ui.lang = asLang(s.ui.lang);
  s.ui = currentUi(s.ui);
  // never-empty invariant: rows written empty by an earlier build become "(default)"
  s.segments = s.segments.map((x) => (x.proposedBy?.trim() ? x : { ...x, proposedBy: "(default)" }));
}

// Save health → the App's autosave-failing banner. Deferred a microtask so the
// flag's own persist attempt can't recurse into the write path mid-flush.
setOnOvertaken(() => useStore.setState({ overtaken: true }));
setOnSaveResult((ok) => {
  const failed = !ok;
  if (useStore.getState().saveFailed === failed) return;
  queueMicrotask(() => useStore.setState({ saveFailed: failed }));
});

// ── import helpers (module-scope so they can call ensureCode/addSegment) ──
type Get = () => State;
type Set_ = (partial: Partial<State>) => void;

function ensureCode(get: Get, set: Set_, code: string): string {
  const cb = get().codebook;
  const existing = Object.keys(cb).find((c) => norm(c) === norm(code));
  if (existing) return existing;
  // least-used palette colour, NOT a counter over the codebook size: the counter
  // handed out a colour another code already held as soon as one was deleted
  // codebook is snapshotted: without clearing redo, a code created after an undo
  // vanishes again on the next Ctrl+Y
  set({ redoStack: [], codebook: { ...cb, [code]: {
    color: pickNewColor(Object.values(cb).map((c) => c.color)), def: "", status: "candidate",
  } } });
  // a newly created code should appear in the hotbar immediately (no manual refresh)
  set({ hotbarCache: steadyHotbar(get(), get().hotbarCache) });
  return code;
}

// Import gate for transcript CSVs: every row needs a unique, numeric line_id.
// Returns a message naming the offending rows (header = row 1), or null when clean.
function badLineIds(rows: Record<string, string>[]): string | null {
  const bad: number[] = [], dup: number[] = [];
  // by VALUE, not spelling: "1" and "01" are both line 1 once stored
  const seen = new Set<number>();
  rows.forEach((r, i) => {
    const id = (r.line_id || "").trim();
    // safe-integer too, not just digits: past 2^53 distinct ids collapse onto
    // the same number once `+r.line_id` rounds them, silently merging lines
    if (!/^\d+$/.test(id) || !Number.isSafeInteger(+id)) bad.push(i + 2);
    else if (seen.has(+id)) dup.push(i + 2);
    else seen.add(+id);
  });
  const list = (ns: number[]) => ns.slice(0, 5).join(", ") + (ns.length > 5 ? ", …" : "");
  if (bad.length) return `line_id must be a whole number, up to 15 digits. Check row${bad.length > 1 ? "s" : ""} ${list(bad)}`;
  if (dup.length) return `line_id is repeated on row${dup.length > 1 ? "s" : ""} ${list(dup)}`;
  return null;
}

function rowsToLines(rows: Record<string, string>[]): Line[] {
  return rows
    .map((r) => {
      const l: Line = { id: +r.line_id, ts: r.timestamp || "", speaker: (r.speaker || "P").trim(), text: r.text || "" };
      if (r.end_timestamp?.trim()) l.end = r.end_timestamp.trim();
      // a translation column, if the file has one. Trimmed-empty is NOT a
      // translation: it would otherwise read as "this line translates to
      // nothing" and blank the line under an English reading.
      if (r.text_en?.trim()) l.en = r.text_en;
      // our own export writes `original` for a corrected line; without reading it
      // back, a round-trip through CSV laundered the correction into the source
      // text and lost the ✱ diff
      if (r.original?.trim() && r.original !== l.text) l.orig = r.original;
      if (r.text_en_original?.trim() && r.text_en_original !== l.en) l.enOrig = r.text_en_original;
      return l;
    })
    .filter((l) => Number.isFinite(l.id))
    // Ascending ids are an assumption everything downstream makes: mergeGroups
    // walks in array order, so out-of-order rows built a group whose startId
    // exceeded its endId, and groupIdxOf's range test then matched no line at
    // all — the transcript rendered but could not be coded, with no error.
    .sort((a, b) => a.id - b.id);
}

// "interview-p3" -> "interview-p3 (2)" when the name is taken (import-as-new)
export function uniquePid(s: State, pid: string): string {
  let n = 2;
  while (s.transcripts[`${pid} (${n})`]) n++;
  return `${pid} (${n})`;
}

/** Returns how many parked segments it had to leave parked. */
// The transcript a parked row belongs to: its segment_ref's, the one thing
// every parked row has (a `pid` column is optional, and a ref that disagrees
// with it wins: importSegments places the row by the ref). Parsed whole, the
// way importSegments parses it, so "P01:2:5" is line 5 of "P01:2".
const parkedRef = (r: Record<string, string>) => /^(.+?):(\d+)(?:-(\d+))?$/.exec(r.segment_ref || "")?.[1];
const parkedPid = (r: Record<string, string>) => {
  const ref = parkedRef(r);
  return ref === undefined ? r.pid : transcriptPid(ref);
};

function importTranscript(get: Get, set: Set_, pid: string, rows: Record<string, string>[]): number {
  const lines = rowsToLines(rows);
  const s = get();
  const knownBefore = new Set(speakersOf(s)); // must be read BEFORE the import lands
  // REPLACING an existing transcript, not adding one. The consent modal path already
  // clears this state, but it only runs when the transcript has SEGMENTS — re-importing
  // an uncoded transcript came straight here, leaving an undo stack full of selections
  // (and a parked selection, and a scroll anchor) that point at line ids the new file may
  // not have. Coding from a restored one of those writes segments onto lines that no
  // longer exist.
  const replacing = !!s.transcripts[pid];
  if (replacing) {
    const saved = { ...s.savedSelections };
    delete saved[pid];
    // AI marks are kept under their line's id: they follow it to its new one, or
    // one line added at the top would hide every observation below it (a mark
    // shows only on the words it was made on). Nothing aligned, nothing moves.
    const { map } = alignLines(s.transcripts[pid].lines, lines);
    if (map.size) {
      const aiFlags: State["aiFlags"] = {};
      for (const [k, rec] of Object.entries(s.aiFlags)) {
        const id = k.startsWith(`${pid}:`) ? k.slice(pid.length + 1) : "";
        if (!/^\d+$/.test(id)) { aiFlags[k] = rec; continue; } // another transcript's
        const to = map.get(+id);
        if (to !== undefined) aiFlags[`${pid}:${to}`] = rec;
      }
      set({ aiFlags });
    }
    forgetScroll(pid);
    set({
      undoStack: [], redoStack: [], selRun: false,
      selection: s.selection.pid === pid ? emptySel() : s.selection,
      savedSelections: saved,
    });
  }
  set({
    transcripts: { ...get().transcripts, [pid]: { lines } },
    tabs: placeTab(s, pid), // a re-import of a pinned-but-closed transcript lands back in the pinned group
    active: s.active === "browse" && !s.tabs.length ? pid : s.active,
  });
  // Guess the interviewer for speakers we've never seen before. Only for new ones, so
  // a deliberate change to someone's weight survives a re-import instead of being undone.
  const fresh = [...new Set(lines.map((l) => l.speaker.trim()).filter(Boolean))]
    .filter((sp) => !knownBefore.has(sp));
  const guessed = guessQuiet(fresh).filter((sp) => !(sp in get().ui.speakerWeight));
  if (guessed.length) {
    const w = { ...get().ui.speakerWeight };
    for (const sp of guessed) w[sp] = "quiet";
    set({ ui: { ...get().ui, speakerWeight: w } });
  }
  // Inline codes become independent contiguous runs per code, so overlaps stay legal.
  const coded: CodedLine[] = rows.map((r) => ({
    n: +r.line_id,
    codes: new Set((r.codes || "").split(";").map((c) => c.trim()).filter(Boolean)),
  })).filter((l) => Number.isFinite(l.n)).sort((a, b) => a.n - b.n);
  for (const [code, spans] of collapseRuns(coded)) {
    const canon = ensureCode(get, set, code);
    for (const [start, end] of spans) get().addSegment(pid, start, end, canon);
  }
  // segments that arrived BEFORE their transcript were parked in extSegRows as
  // passthrough; now that the transcript exists they become real (visible, editable)
  // segments — otherwise export would emit both the parked row and any re-coding
  const parked = get().extSegRows.filter((x) => parkedPid(x) === pid);
  if (!parked.length) return 0;
  set({ extSegRows: get().extSegRows.filter((x) => !parked.includes(x)) });
  // A row this file cannot hold (it ends far past the last line: a partial
  // transcript, or timestamps as ids) goes BACK to the parked rows. The
  // researcher may no longer have the file it came from, and a fuller
  // transcript loaded later still places it.
  const left = importSegments(get, set, parked);
  if (left.length) set({ extSegRows: [...get().extSegRows, ...left] });
  return left.length;
}

function importCodebook(get: Get, set: Set_, rows: Record<string, string>[]) {
  rows.forEach((r) => {
    const code = (r.code ?? "").trim();
    if (!code) return;
    const key = ensureCode(get, set, code);
    const cb = get().codebook;
    // Column PRESENCE decides, not truthiness: `||` meant a file that
    // deliberately blanked a definition could never clear the one in the app.
    // A file with no short_def column at all still leaves it alone.
    const def = r.short_def !== undefined ? r.short_def.trim() : cb[key].def;
    const codebook = { ...cb, [key]: {
      ...cb[key],
      // our own export says where the definition came from; a hand-made or
      // older file has no column, and then an unchanged definition keeps the
      // provenance it had while a new one counts as the file author's
      defAi: !def ? false
        : r.def_source ? r.def_source.trim().toLowerCase() === "ai"
        : def === cb[key].def ? cb[key].defAi : false,
      def,
      status: r.status || cb[key].status,
      // colors come from our own codebook.csv export; older files have no column
      color: /^#[0-9a-f]{6}$/i.test(r.color || "") ? r.color : cb[key].color,
      // absent column leaves the flag alone — a hand-made file must not
      // silently bring back everything you set aside
      parked: r.set_aside === undefined ? cb[key].parked
        : /^(yes|true|1)$/i.test(r.set_aside.trim()) || undefined,
    } };
    set({ ...staleGrounds(get(), codebook), codebook });
  });
}

/** A segments row's verdict. "Accepted", typed in a spreadsheet, drew as a
    waiting code and counted nowhere; an unknown word is no verdict, so it waits
    for one, as it does in a project file (cleanSegments). */
const rowStatus = (r: Record<string, string>) => {
  const v = (r.status || "").trim().toLowerCase();
  return !v ? "accepted" : STATUSES.has(v) ? v : "candidate";
};

/** Returns the rows it could not place on a loaded transcript, so the caller
    can say so: a refused row is never just gone. */
function importSegments(get: Get, set: Set_, rows: Record<string, string>[]): Record<string, string>[] {
  // One pass over the rows, ONE set() at the end. The per-row version did an
  // O(segments) dedup .find plus one-to-three store writes — each a persist —
  // per row: a few thousand imported rows froze the tab for the better part of
  // a minute. The Maps below carry the same dedup rules in O(1) per row.
  const s0 = get();
  const segments = [...s0.segments];
  const codebook: State["codebook"] = Object.assign(Object.create(null), s0.codebook);
  const extSegRows = [...s0.extSegRows];
  const pendingSegUpdates = [...s0.pendingSegUpdates];
  let nextSid = s0.nextSid;
  let cbChanged = false;
  const refused: Record<string, string>[] = [];

  // dedup is per coder: two coders holding the same span+code is agreement data
  // NUL-joined, not "|": a code or coder name CONTAINING "|" must not make two
  // distinct rows collide into one key
  const segKey = (pid: string, start: number, end: number, code: string, by: string) =>
    [pid, start, end, norm(code), by].join("\u0000");
  // first-wins, like the old .find(): with pre-existing duplicate logical
  // segments, a consent row must target the same (earliest) sid it used to
  const bySeg = new Map<string, Segment>();
  const bySegExact = new Map<string, Segment>();
  for (const x of segments) {
    const k = segKey(x.pid, x.start, x.end, x.code, x.proposedBy);
    if (!bySeg.has(k)) bySeg.set(k, x);
    const exact = [k, x.status].join("\u0000");
    if (!bySegExact.has(exact)) bySegExact.set(exact, x);
  }
  // Exact identity, status included. A span can carry the same code from the
  // same coder both accepted and rejected — addSegment and mergeInto both keep
  // the pair on purpose, because the disagreement IS the data — and without
  // this the second row of that pair hit the first one's key and proposed
  // FLIPPING it, so the pair could never survive the round trip
  // DATA-FORMAT.md calls lossless. It is matched FIRST, so a row whose only
  // change is its notes reaches the consent path below on the right sid.
  // ...and whether the FILE is carrying more than one verdict for a logical row.
  // Where it is, the rows are a pair to be completed, not a verdict change to
  // be consented to; where it is not, the existing consent flow is right.
  const fileVerdicts = new Map<string, Set<string>>();
  for (const r of rows) {
    const k = [r.segment_ref || "", norm(r.code || ""), (r.proposed_by || "").trim()].join("\u0000");
    (fileVerdicts.get(k) ?? fileVerdicts.set(k, new Set()).get(k)!).add(rowStatus(r));
  }
  // parked passthrough rows dedup too, or re-importing the same file grows
  // them without bound and export re-emits the duplicates
  const extKey = (x: Record<string, string>) =>
    [x.segment_ref, norm(x.code || ""), (x.proposed_by || "").trim(), rowStatus(x)]
      .join("\u0000");
  const extSeen = new Set(extSegRows.map(extKey));
  const pendingSids = new Set(pendingSegUpdates.map((u) => u.sid));
  // first-wins, like the old Object.keys().find() — if two norm-equal keys ever
  // coexist, imports must keep canonicalizing to the same one they always did
  const byNorm = new Map<string, string>();
  for (const c of Object.keys(codebook)) if (!byNorm.has(norm(c))) byNorm.set(norm(c), c);
  const ensure = (code: string): string => {
    const hit = byNorm.get(norm(code));
    if (hit) return hit;
    codebook[code] = { color: pickNewColor(Object.values(codebook).map((c) => c.color)), def: "", status: "candidate" };
    byNorm.set(norm(code), code);
    cbChanged = true;
    return code;
  };

  for (const r of rows) {
    const m = /^(.+?):(\d+)(?:-(\d+))?$/.exec(r.segment_ref || "");
    if (!m) { refused.push(r); continue; }
    // a transcript already named "notes" (from before transcriptPid) keeps its rows
    const pid = Object.hasOwn(s0.transcripts, m[1]) ? m[1] : transcriptPid(m[1]);
    const start = +m[2], end = +(m[3] || m[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) { refused.push(r); continue; }
    if (!Object.hasOwn(s0.transcripts, pid)) {
      // parked, not imported — the transcript isn't here (yet)
      if (!extSeen.has(extKey(r))) { extSeen.add(extKey(r)); extSegRows.push(r); }
      continue;
    }
    // a corrupt/hand-edited ref like p1:1-999999999 ends far past the last line.
    // The WIDTH of a span is no test: line ids may be timestamps (project.ts SPAN_SLACK)
    const lines = s0.transcripts[pid].lines;
    if (end > (lines.length ? lines[lines.length - 1].id : 0) + SPAN_SLACK) { refused.push(r); continue; }
    const code = (r.code ?? "").trim();
    if (!code) { refused.push(r); continue; }
    const canon = ensure(code);
    // an imported row with no coder is NOT yours — mark it "(default)", never your name
    const coder = (r.proposed_by || "").trim() || "(default)";
    const status = rowStatus(r), notes = r.notes || "";
    const key = segKey(pid, start, end, canon, coder);
    const exact = [key, status].join("\u0000");
    const pairInFile = (fileVerdicts.get(
      [r.segment_ref || "", norm(r.code || ""), (r.proposed_by || "").trim()].join("\u0000"))?.size ?? 0) > 1;
    const existing = bySegExact.get(exact) ?? (pairInFile ? undefined : bySeg.get(key));
    if (existing) {
      // a re-imported row that only changed status/notes must not vanish into
      // the dedup — but it would OVERWRITE in-app review work, so it's parked
      // for consent (SegUpdateModal) instead of applied silently
      // Column PRESENCE decides, as in importCodebook: a file with no notes
      // column says nothing about notes, so it never proposes erasing one. A
      // file WITH the column and an empty cell does ask to clear it — through
      // the same consent as any other overwrite, so an old export that predates
      // the note shows up there as a clear the researcher can decline.
      const keepNotes = r.notes === undefined ? existing.notes : notes;
      if ((existing.status !== status || existing.notes !== keepNotes) && !pendingSids.has(existing.sid)) {
        pendingSids.add(existing.sid);
        pendingSegUpdates.push({
          sid: existing.sid, ref: formatSegRef(pid, start, end), code: canon,
          from: { status: existing.status, notes: existing.notes },
          to: { status, notes: keepNotes },
        });
      }
    } else {
      const seg = { sid: nextSid++, pid, start, end, code: canon, notes, proposedBy: coder, status };
      segments.push(seg);
      bySeg.set(key, seg);
      bySegExact.set(exact, seg);
    }
  }

  set({ segments, codebook, extSegRows, pendingSegUpdates, nextSid,
    // a new code clears redo (codebook is snapshotted — a code created after an
    // undo must not vanish on the next Ctrl+Y), same as ensureCode
    ...(cbChanged ? { redoStack: [] } : {}) });
  // new codes should appear in the hotbar immediately (no manual refresh)
  if (cbChanged) set({ hotbarCache: hotbarCodes(get()) });
  return refused;
}

// selector helpers
// ── speakers ────────────────────────────────────────────────────────────────────
// Speaker identity used to be a single hardcoded rule: speaker.startsWith("R") means
// "researcher, dim it". That silently mislabels a participant called Rachel, renders
// every member of a focus group (P1/P2/P3) identically, and does nothing at all if the
// interviewer is called "Interviewer". Speakers are now first-class: each gets a colour
// and can be quieted, whatever they're called.
//
// All chips are dark enough for white text (>= 4.5:1), so the label inside them stays
// legible without a per-colour contrast dance.
const SPEAKER_COLORS = ["#6d28d9", "#0f766e", "#b45309", "#b91c1c",
  "#1d4ed8", "#4d7c0f", "#a21caf", "#0369a1"];

// stable default: the same speaker gets the same colour across sessions and transcripts
export const speakerColor = (ui: Pick<Ui, "speakerColors">, speaker: string): string => {
  const key = speaker.trim();
  const own = ui.speakerColors[key];
  if (own) return own;
  let h = 0x811c9dc5; // FNV-1a
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return SPEAKER_COLORS[(h >>> 0) % SPEAKER_COLORS.length];
};

// every speaker across every loaded transcript, in first-appearance order
export const speakersOf = (s: Pick<State, "transcripts" | "tabs">): string[] => {
  const seen: string[] = [];
  for (const pid of s.tabs) {
    for (const l of s.transcripts[pid]?.lines ?? []) {
      const sp = l.speaker.trim();
      if (sp && !seen.includes(sp)) seen.push(sp);
    }
  }
  return seen;
};

export const weightOf = (ui: Pick<Ui, "speakerWeight">, speaker: string): SpeakerWeight =>
  ui.speakerWeight[speaker.trim()] ?? "normal";

// The chip's label used to be hardcoded white, which is fine for the eight defaults
// (all >= 4.5:1) and a disaster the moment someone picks pale yellow from the colour
// picker — the speaker's name vanishes. Pick the label colour from the chip's own
// luminance so ANY colour, including a user's, stays readable.
export const inkOn = (hex: string): string => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return "#ffffff";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Pure black, not a soft near-black. Against #14181c a mid-tone chip tops out at
  // ~4.19:1 with EITHER ink — below AA whichever you pick. Black lifts that worst case
  // to 4.58:1, so every colour the picker can produce has a readable label.
  // white: 1.05/(L+.05)   ·   black: (L+.05)/.05
  return 1.05 / (L + 0.05) >= (L + 0.05) / 0.05 ? "#ffffff" : "#000000";
};

// A GUESS at who the interviewer is, applied once when a transcript first loads and
// freely editable afterwards — a default you can correct, not a law you can't.
//
// Deliberately WHOLE-LABEL matches only. An earlier `^r\b` prefix test also caught
// "R. Singh", "R (participant)" and "Rae" — quietly dimming participants, which is the
// exact failure the old startsWith("R") rule was removed for. A bare "R", or the word
// itself, is the whole label or it isn't a match. The regex itself lives in the
// contract (excerpt.ts) so the export prefix and this guess can't drift apart.
export const guessQuiet = (speakers: string[]): string[] =>
  speakers.filter((sp) => RESEARCHER.test(sp.trim()));

// A lane bar used to say WHICH code it is by hue alone (the name was hover-only) —
// unusable at low acuity, and the 12-colour rotation contains near-neighbours.
// Pattern is a second, independent channel, shown on the lane AND on the sidebar
// swatch so the mapping is learnable. Derived from the code NAME rather than stored:
// no schema change, and two codes that happen to share a colour still get different
// patterns — the very case this fixes. Diagonal stripes are deliberately NOT in the
// set: those mean "rejected" and must stay unambiguous.
export const PATTERNS = 6;
export const patternOf = (code: string): number => {
  let h = 0x811c9dc5; // FNV-1a, as in ai/flag.ts
  const s = norm(code);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0) % PATTERNS;
};

// `rows` are the display rows when line merging joins several lines into one: a
// row draws ONE bar per lane, so two segments that meet in a row must not share a
// lane even when their own lines don't overlap. Each segment is widened to the
// rows its ends fall in before the greedy pass; the segments keep their own ids.
export const laneAssign = (
  segs: Segment[],
  rows?: readonly { startId: number; endId: number; ids: readonly number[] }[],
): (Segment & { lane: number })[] => {
  const rowOf = new Map<number, { startId: number; endId: number }>();
  for (const r of rows ?? []) for (const id of r.ids) rowOf.set(id, r);
  const lo = (s: Segment) => rowOf.get(s.start)?.startId ?? s.start;
  const hi = (s: Segment) => rowOf.get(s.end)?.endId ?? s.end;
  const sorted = [...segs].sort((a, b) => lo(a) - lo(b) || hi(b) - hi(a));
  const laneEnd: number[] = [];
  return sorted.map((s) => {
    let lane = laneEnd.findIndex((e) => e < lo(s));
    if (lane === -1) { lane = laneEnd.length; laneEnd.push(0); }
    laneEnd[lane] = hi(s);
    return { ...s, lane };
  });
};
