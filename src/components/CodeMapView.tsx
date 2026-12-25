// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The Code map: the whole codebook as a spatial surface, in ONE view at a
// time. A view says what containers you see and what a drag means in them —
// there is no second selector, because there never were two independent
// dimensions here (see VIEWS below).
//
// The rule that makes a drag anticipatable across all of them:
//
//   Position and membership are mutually exclusive carriers of meaning.
//   INSIDE a container a code's coordinates mean nothing — it is a set — so
//   the view packs them. OUTSIDE, coordinates are the only thing carrying the
//   researcher's intent, so nothing touches them.
//
// From that: dropping a code into a container appends it (nothing already
// inside moves); dropping it on open canvas takes it out and leaves it exactly
// where you let go; dropping it on the catch-all pile takes it out AND forgets
// its spot, so the packer tidies it in with the other unfiled codes.
// Performance shape per the react-flow skill: uncontrolled flow, narrow
// per-component subscriptions, memo'd nodes, imperative marquee.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow, ReactFlowProvider, MiniMap, Controls, Panel, SelectionMode,
  useReactFlow, useStore as useFlowStore, useStoreApi as useFlowStoreApi,
  type Node, type NodeProps, type Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { linesOf, useStore, bestSurvivor, liveCodes, MAP_RING_PX, type DecisionSource, type MapStage } from "../state/store";
import { codeStats } from "../codeStats";
import { speakerBuckets } from "../speakerBuckets";
import { preselectBrowse } from "./BrowseView";
import { CodeCounts } from "./CodeCounts";
import { Icon, countIconSize } from "./Icon";
import { ReconcileModal } from "./ReconcileModal";
import { GroupModal } from "./GroupModal";
import { MapAiGate, RunBar } from "./AiModal";
import { useAiRun, type RunSpec, runKey } from "./useAiRun";
import { modelOf, estimateTokens, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { segExcerpt } from "../contract/excerpt";
import { renderMergePayload, type MergeCodeInput } from "../ai/dedupe";
import { announce } from "../announce";
import { Provenance } from "./Provenance";
import { onProjectSwap } from "../sessionReset";
import { relaxBoxes } from "../mapRelax";
import { isClear, moveClear } from "../mapSpot";
import { earcon } from "../earcons";
import { norm } from "../contract/segments";
import { cooccurrence, pairOf, companionsOf, type Companion } from "../cooccur";
import { coverageOf, stretchDims, evidence } from "../stretches";
import { findSimilar } from "../similar";
import { sweepWording, refusedPairs, familyReason } from "../sweep";
import { openTailQueue } from "./TailQueue";
import { TellApartModal } from "./TellApartModal";
import { DescribeModal } from "./DescribeModal";
import { estimateSimilarTokens, type SemanticMatch } from "../ai/similar";
import { gateIndex, mergeScopedClusters, dropAction, estimateGlimpseTokens, glimpseCluster, argueAgainst, estimateAgainstTokens, reconcileFocus, mergeFocusResults, estimateFocusTokens, haloIdsFor, renameTaken, nameArea, estimateNameAreaTokens, renderFocusPayload, type CodeAction, type ReconcilePlan } from "../ai/reconcile";
import { wherePid } from "../ai/run";
import { useMenuArrows, useMenuToggleFocus } from "../usePopover";
import { SimilarModal } from "./SimilarModal";
import { CodeMenu } from "./CodeMenu";

// chip geometry in WORLD units — the viewport transform scales the world.
// Chips fit their content: width is the measured name plus the count block
// (uniform padding would leave a field of dead air around short names), and
// everything scales with the sidebar text ramp so large accessible settings
// never clip. Rows are shelf-packed toward a near-square map.
const GX = 14, GY = 12, PAD = 18, ISLAND_GAP = 64, HALO_PAD = 26, HALO_GAP = 72;
const chipH = (fs: number) => Math.round(fs * 2.4);
const measurer = document.createElement("canvas").getContext("2d")!;
// `badge` is the proposal mark (✎ / ⊘) that sits between the name and the
// counts. It was not measured, so a chip carrying one was built at the width of
// a chip without one — and .mapChip clips, so the badge pushed the counts out
// of the node and they simply vanished. The node is what should grow.
const chipW = (fs: number, name: string, segs: number, pids: number, badge = false) => {
  const family = getComputedStyle(document.body).fontFamily;
  measurer.font = `600 ${fs}px ${family}`;
  const nameW = measurer.measureText(name).width;
  measurer.font = `700 ${fs}px ${family}`; // the counts render bold
  const counts = measurer.measureText(`${segs}${pids}`).width + fs * 2.6; // icons + inner gaps
  // the glyph itself plus the flex gap it introduces (map.css: .mapChip gap:14px)
  const mark = badge ? measurer.measureText("✎").width + 14 : 0;
  // borders + padding + name/counts gap, with slack — a measured width that
  // comes up 2px short reads as a bug on every single chip
  return Math.round(nameW + counts + mark + 64);
};

// Captions (island and halo) float ABOVE their block and counter-scale against
// the viewport, so zoomed out they are the widest thing on the map while the
// blocks they name stay small — pack without reserving their room and the
// names collide. Both dimensions are in WORLD units at a given zoom: the
// caption's on-screen size is meant to hold steady, so its world size grows as
// the zoom shrinks (capped, mirroring IslandNode/HaloNode).
const captionFs = (fs: number, zoom: number, cap: number) => {
  const base = fs * 1.3;
  return Math.min(base * cap, Math.max(base, base / zoom));
};
const captionBox = (fs: number, zoom: number, cap: number, text: string, extraEm: number, family?: string) => {
  const size = captionFs(fs, zoom, cap);
  // the family read forces a style recalc — the layout memo hoists it and
  // passes it in rather than paying that per block
  measurer.font = `800 ${size}px ${family ?? getComputedStyle(document.body).fontFamily}`;
  // extraEm covers the caption's trailing furniture (tag, count, buttons)
  return { w: Math.round(measurer.measureText(text).width + size * extraEm), h: Math.round(size * 1.5) };
};

// A map shortcut's run: its stable name, its progress line, and what its
// answer did (set as it lands), for the strip at the top of the map.
type MapJob = {
  name: string; progress: string; spec: RunSpec;
  done?: string;
  // makeArea announces for itself
  quiet?: boolean;
  // the nodes the answer is about, for the keyboard once it lands
  focus?: string[];
  show?: string[]; showLabel?: string;
  /** the merge capsule whose card holds the answer: another view needs a way
      there, and once the capsule is settled the note has nothing to point at */
  card?: number;
};
type ChipData = { code: string; color: string; segs: number; pids: number; act?: CodeAction;
  /** compare view: the code's evidence split, appended to the tooltip */
  cover?: string };
type ChipNodeT = Node<ChipData, "chip">;
// lens islands are synthetic (gi indexes the LENS grouping, not codeGroups),
// so they carry their member list — the context menu must never reach into
// saved theme groups through a lens island's gi
type IslandData = { name: string; gi: number; pile?: boolean; list?: string[];
  // areas view only: which stored area this pile is (-1 = Unassigned)
  ai?: number;
  // lens islands only: the grouping's own name, without the count suffix —
  // the stable key session positions hang off (gi is just row order)
  gkey?: string };
type IslandNodeT = Node<IslandData, "island">;
type HaloData = { name: string; renamed: boolean; joins: boolean; ci: number; count: number; open: boolean;
  /** whose idea this merge was — the capsule says so on its face (see SOURCE_MARK) */
  source?: DecisionSource };
type HaloNodeT = Node<HaloData, "halo">;
type CardData = { ci: number; gen?: "describe" | "against"; // the note being written on it
  /** how often a PAIR's two codes land on the same lines — cited against the merge */
  co?: number };
type CardNodeT = Node<CardData, "card">;
// the "find similar" results: a node tethered to the code you asked about, so
// it pans and zooms with the map instead of floating over it
type SimilarRow = { name: string; score: number; why: string; band?: "very" | "related" };
type SimilarData = {
  source: string; rows: SimilarRow[]; ticked: Set<string>;
  /** codes that keep landing on the source's lines — companionship, not duplication */
  companions: Companion[];
  ai: "idle" | "busy" | "done"; cost?: number; inTok: number; costEst: number;
  /** what filing these together MEANS in the view you are in, or null where
      nothing files (the derived groupings edit no membership) */
  take: TakeSpec | null;
};
type SimilarNodeT = Node<SimilarData, "similar">;
// the by-definition view's branch: the definition hangs under its chip on a
// stem, always open — text you can select, not a line the chip clips
type DefCardData = { def: string; color: string };
type DefCardNodeT = Node<DefCardData, "defcard">;
type MapNode = ChipNodeT | IslandNodeT | HaloNodeT | CardNodeT | SimilarNodeT | DefCardNodeT;

/** What a node is CALLED — the thing map search matches on, and the only text
    a researcher can be looking for when they type into it. Cards and stems
    have no name of their own; they hang off a chip that does. */
// The node a merge capsule's AI answer belongs to, for focus: the capsule,
// whose caption is its one focusable part. Not the card the answer lands in:
// the card's first control is "Accept merge", and a stray Enter must not merge.
const haloIdOf = (cid?: number): string[] => (cid === undefined ? [] : [`halo:${cid}`]);


const labelOf = (n: MapNode): string =>
  n.type === "chip" ? n.data.code
    : n.type === "island" || n.type === "halo" ? n.data.name : "";

// THE VIEWS. One value — not a stage crossed with a lens. The old pair could
// express eight situations for a product that has five, and every feature had
// to answer "is this a stage thing or a lens thing?" with "neither, it
// depends". Each view declares what a drag means in it and which layout slot
// it owns; `layout: null` marks a DERIVED view, whose piles come from the data
// rather than from anything you filed. There is no membership to edit there,
// so a CHIP never moves — but the piles themselves rearrange, in the session
// only, because a derived pile drifts as the coding grows.
export type MapView = "reconcile" | "themes" | "areas" | "pids" | "segs" | "defs" | "speaker" | "compare";
type TakeSpec = {
  mode: "merge" | "group" | "area";
  /** the button, e.g. "Group as theme" */
  label: string;
  /** one line saying what it does to the codes, shown above the button */
  what: string;
};
type ViewSpec = {
  label: string;
  /** the one-liner under the label in the Map tab's menu */
  hint: string;
  /** said out loud beside the view name, and announced on every switch */
  drag: string;
  /** the layout slot this view owns, or null when nothing here can move */
  layout: MapStage | null;
  /** Taking a set of similar codes files them the way THIS view files things.
      Merge is not one of these dressed differently: it folds codes into one
      and shrinks the codebook, so it is offered only where merges live. */
  take: TakeSpec | null;
};
const VIEWS: Record<MapView, ViewSpec> = {
  reconcile: {
    // "Consolidate" is the word the methods literature uses for this step and
    // the one this app's own prompts use ("consolidate a first-cycle inductive
    // codebook"). "Reconcile" reads as settling a disagreement between two
    // coders, which is a different thing QuAlly may yet want the word for.
    // The KEY stays `reconcile`: it names a layout slot saved in every
    // project file, and renaming it would cost a migration for nothing.
    label: "Consolidate", hint: "Merge codes that mean the same", layout: "reconcile",
    drag: "Drag a code in or out to change the merge",
    take: { mode: "merge", label: "Propose a merge", what: "Combines them into one code. You review it first." },
  },
  themes: {
    label: "Themes", hint: "Group codes into themes", layout: "themes",
    drag: "Drag a code to change its theme",
    take: { mode: "group", label: "Group as theme", what: "They stay separate codes" },
  },
  areas: {
    label: "Areas", hint: "Sort codes into broad areas", layout: "areas",
    drag: "Drag a code to move it to an area",
    take: { mode: "area", label: "Group as area", what: "They stay separate codes" },
  },
  pids: {
    label: "By transcripts", hint: "How many transcripts each code is in", layout: null,
    drag: "Drag a group to move it",
    take: null,
  },
  segs: {
    label: "By excerpts", hint: "How many excerpts each code has", layout: null,
    drag: "Drag a group to move it",
    take: null,
  },
  defs: {
    label: "By definition", hint: "Which codes have a definition", layout: null,
    drag: "Drag a group to move it",
    take: null,
  },
  speaker: {
    label: "By speaker", hint: "Who each code comes from", layout: null,
    drag: "Drag a group to move it",
    take: null,
  },
  compare: {
    label: "By section", hint: "Which sections each code appears in", layout: null,
    drag: "Drag a group to move it",
    take: null,
  },
};
const VIEW_ORDER: MapView[] = ["reconcile", "themes", "areas", "pids", "segs", "defs", "speaker", "compare"];

// The Map tab's menu (Tabs.tsx) is the way into a view now — same shape as the
// Assist menu. It needs the views' names and the current choice without
// mounting the map, so both are exported here where the views live.
export const MAP_VIEW_ITEMS = VIEW_ORDER.map((id) => ({
  id, label: VIEWS[id].label, hint: VIEWS[id].hint, grouping: VIEWS[id].layout === null,
}));
/** what the map would show right now (the session override, else the default
    that follows the work) — for the tab menu's checkmark */
export function currentMapView(pending: number): MapView {
  return remembered.view ?? (pending > 0 ? "reconcile" : "themes");
}
/** pick a view from outside the map: remembered for the next mount, an event
    for a map already on screen (it switches with the camera settle) */
export function openMapView(v: MapView) {
  remembered.view = v;
  window.dispatchEvent(new CustomEvent("qually:mapview", { detail: v }));
  useStore.getState().setActive("map");
}

// session view state that outlives the unmounting view; positions ride the
// store's undo history and the camera persists in ui (across reloads)
const remembered = {
  // the view override: null = derived (Reconcile while anything is pending).
  // NULLABLE on purpose — an eager value stops the default following the work.
  view: null as MapView | null,
  selected: new Set<string>(),
  // which halos have their card unfolded (session)
  openCards: new Set<number>(),
  // where the researcher parked the Revision plan panel (screen offset)
  planPos: { x: 0, y: 0 },
  planMin: false,
  // which comparison dimensions the compare view divides by (session; null = all)
  compareDims: null as string[] | null,
  // hand-moved PILES in the derived grouping views (session only: the piles
  // themselves drift as coding continues, so remembering them across sessions
  // would pin stale geography). Chips inside never move — only the groups do.
  bucketPos: {} as Partial<Record<MapView, Record<string, { x: number; y: number }>>>,
};

// A project swap makes every one of these meaningless — they are keyed by
// code and group NAMES, which the next project reuses with different
// meanings. The map is remounted by then, so the reset only has to clear the
// module state the next mount reads.
onProjectSwap(function forgetMapSession() {
  remembered.view = null; // stays NULL, so the next project derives its own
  remembered.selected = new Set();
  remembered.openCards = new Set();
  remembered.planPos = { x: 0, y: 0 };
  remembered.planMin = false;
  remembered.bucketPos = {};
  remembered.compareDims = null;
});

const ChipNode = memo(function ChipNode({ data, selected }: NodeProps<ChipNodeT>) {
  const fs = MAP_FS;
  return (
    <div className={"mapChip" + (selected ? " sel" : "")}
      style={{ "--chip-c": data.color } as React.CSSProperties}
      title={`${data.code} — ${data.segs} excerpt${data.segs === 1 ? "" : "s"} in ${data.pids} transcript${data.pids === 1 ? "" : "s"}${data.cover ? `\n${data.cover}` : ""}`}>
      <span className="mapName">{data.code}</span>
      {data.act && data.act.action !== "merge" && (
        <span className={"mapActBadge " + data.act.action}
          title={`${data.act.action}: ${data.act.rationale}`}>
          {data.act.action === "rename" ? "✎" : "⊘"}
        </span>
      )}
      <CodeCounts stat={{ segs: data.segs, pids: data.pids }} size={countIconSize(fs)} />
    </div>
  );
});
const LOOSE = "\u0000loose";

// Showing the whole map means all of it: the floating bar covers the top 58px
// of the canvas, and a group's caption (its name, its fold arrow) floats above
// the box React Flow measures. Fitted evenly, the first capsule's verdict sat
// under the bar.
const FIT = { padding: { top: "100px", x: 0.15, bottom: 0.15 } } as const;
// The revision plan stands on the canvas too, in whichever top corner it was
// dragged to, so a fit goes beside it or under it: whichever shows `box` (what is
// being fitted) larger. Always beside shrank the codes until the groups' names,
// which do not shrink, ran into each other in a 1000px window.
// Nothing when there is no plan, or it is folded into the room FIT keeps on top.
const besidePlan = (canvas: HTMLElement | null, box: { width: number; height: number }) => {
  const plan = canvas?.querySelector(".mapPlan")?.getBoundingClientRect(), c = canvas?.getBoundingClientRect();
  if (!plan || !c || plan.bottom < c.top + 100) return {};
  const onLeft = plan.left + plan.right < c.left + c.right;
  const side = Math.round(onLeft ? plan.right - c.left : c.right - plan.left) + 24;
  const top = Math.round(plan.bottom - c.top) + 42; // the caption's room, as FIT leaves under the bar
  const zoom = (w: number, h: number) => Math.min(w / box.width, h / box.height, 1.1);
  return { padding: { ...FIT.padding, ...(zoom(c.width, c.height - top) > zoom(c.width - side, c.height - 100)
    ? { top: `${top}px` as const } : { [onLeft ? "left" : "right"]: `${side}px` as const }) } };
};

// Four targets, not a cycle: the old button stepped to "the next corner", so
// putting the minimap somewhere meant clicking until it landed there. Each
// corner is now its own radio, drawn where it puts the minimap; the label
// survives as the tooltip and the accessible name.
const CORNERS = [
  ["top-left", "Top left"], ["top-right", "Top right"],
  ["bottom-left", "Bottom left"], ["bottom-right", "Bottom right"],
] as const;
const RING_SIZES = ["xs", "sm", "md", "lg", "xl"] as const;

const openInCodebook = (list: string[]) => {
  preselectBrowse(list);
  useStore.getState().setActive("browse");
};

// The one selection subscriber. A newline-joined id string is its own
// equality check, so this re-renders exactly when membership changes —
// and nothing else in the tree does.
const selectedIdsSel = (s: { nodes: Node[] }) =>
  // containers ride along so that picking a group wakes the sync that adopts
  // its codes; the HUD counts codes only (see `sel` below)
  s.nodes.filter((n) => n.selected).map((n) => n.type + ":" + n.id).join("\n");
function SelectionHud({ canEvict, onSelectionChanged }: { canEvict: boolean; onSelectionChanged: () => void }) {
  const joined = useFlowStore(selectedIdsSel);
  const sel = useMemo(() => (joined ? joined.split("\n")
    .filter((x) => x.startsWith("chip:")).map((x) => x.slice(5)) : []), [joined]);
  useEffect(() => { remembered.selected = new Set(sel); }, [sel]);
  // the one place that already re-renders exactly when chip selection changes
  useEffect(() => { onSelectionChanged(); }, [joined, onSelectionChanged]);
  const clusters = useStore((st) => st.codeClusters);
  const { getNodes, getInternalNode } = useReactFlow();
  // The selected codes as text, one name per line, in the order they are laid
  // out — reading order, top row first, because that is the order the
  // researcher sees and the only one they can predict. (Click order would be
  // the other candidate; react-flow does not keep it, and a marquee has none.)
  const selectedText = useCallback(() => {
    const at = (id: string) => getInternalNode(id)?.internals.positionAbsolute ?? { x: 0, y: 0 };
    // what the chip itself says: the name and its two counts, so a line of the
    // paste carries the same evidence the map showed — not just a bare word
    const say = (id: string) => {
      const d = getNodes().find((n) => n.id === id)?.data as ChipData | undefined;
      if (!d) return id;
      return `${id} (${d.segs} excerpt${d.segs === 1 ? "" : "s"}, ${d.pids} transcript${d.pids === 1 ? "" : "s"})`;
    };
    // rows first: chips packed in a container sit on visual rows, and raw
    // y-sorting would zigzag between two chips a pixel apart in height
    return sel.slice().sort((a, b) => {
      const pa = at(a), pb = at(b);
      return Math.round(pa.y / 24) - Math.round(pb.y / 24) || pa.x - pb.x;
    }).map(say).join("\n");
  }, [sel, getInternalNode, getNodes]);
  const copySelected = () => {
    const t = selectedText();
    if (!t) return;
    const said = `Copied ${sel.length} code name${sel.length === 1 ? "" : "s"}`;
    // No async clipboard (an insecure origin — this app is offline-first and
    // gets served off a LAN address as often as localhost): ask the document
    // to copy instead, which fires the copy event the handler below already
    // fills. Silently doing nothing is the one outcome a copy button must not
    // have.
    if (!navigator.clipboard) {
      if (document.execCommand("copy")) announce(said);
      else announce("Couldn't copy. Press Ctrl+C instead.", { assertive: true });
      return;
    }
    navigator.clipboard.writeText(t).then(() => announce(said), () => announce("Couldn't copy. Press Ctrl+C instead."));
  };
  // Ctrl/Cmd+C with the map open. On the copy EVENT, like the transcript's own
  // copy (App.tsx): it needs no clipboard permission and works where
  // navigator.clipboard is missing. The button above is the same thing for the
  // mouse, and goes through the async API because no event is in flight.
  useEffect(() => {
    if (!sel.length) return;
    const onCopy = (e: ClipboardEvent) => {
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return;
      if (window.getSelection()?.toString().trim()) return; // a real text selection copies itself
      const t = selectedText();
      if (!t) return;
      e.clipboardData?.setData("text/plain", t);
      e.preventDefault();
      announce(`Copied ${sel.length} code name${sel.length === 1 ? "" : "s"}`);
    };
    document.addEventListener("copy", onCopy);
    return () => document.removeEventListener("copy", onCopy);
  }, [sel, selectedText]);
  // the keyboard path for eviction: dragging out is pointer-only, this is not.
  // Only offered in the Reconcile view — capsules are not drawn anywhere else,
  // so eviction would have no visible effect.
  const inMerge = sel.filter((c) => clusters.some((x) => x.codes.includes(c)));
  const evictSelected = () => {
    if (!inMerge.length) return;
    // ONE undo entry for the gesture (store rule), and a staggered landing
    // spot per code: dropping them all on one point left only the top chip
    // hittable. Landing spots are computed from the state BEFORE any
    // eviction — the first eviction can thin a two-member capsule away, and
    // its other member still deserves the position it was promised.
    const st0 = useStore.getState();
    const drops = inMerge.map((code, k) => {
      const ci = st0.codeClusters.findIndex((x) => x.codes.includes(code));
      // the capsule is addressed by the cluster's id, like everywhere else
      const cid = ci >= 0 ? st0.codeClusters[ci].cid : undefined;
      const halo = ci >= 0 ? getNodes().find((x) => x.id === `halo:${cid ?? `i${ci}`}`) : undefined;
      const pos = halo
        ? { x: halo.position.x + (halo.width ?? 0) + 28, y: halo.position.y + k * 40 }
        : { x: 0, y: k * 40 };
      return { code, pos };
    });
    useStore.getState().pushUndo();
    // fresh state each pass: membership indices shift as capsules thin away
    for (const d of drops) useStore.getState().reconcileDrop(d.code, d.pos, null, false);
    earcon.evict();
    announce(inMerge.length === 1 ? "Removed 1 code from its merge group" : `Removed ${inMerge.length} codes from their merge groups`);
  };
  return (
    // bottom-center, unconditionally: every corner is somebody's parking spot
    // (minimap, zoom controls, the toolbar), and a HUD that hops corners as
    // the minimap moves was its own visual artifact. The centre of the bottom
    // edge belongs to nothing else, so the actions are always in one place.
    <Panel position="bottom-center" className="mapSelPanel"
      style={{ visibility: sel.length > 0 ? "visible" : "hidden" }}>
      <span className="mapSelCount">{sel.length} selected</span>
      {inMerge.length > 0 && canEvict && (
        <button className="btn" onClick={evictSelected}
          title="Take these codes out of the suggested merge">
          Remove from merge
        </button>
      )}
      <button className="btn" onClick={copySelected}
        title="Copy, one name per line (Ctrl+C)">Copy names</button>
      <button className="btn" onClick={() => openInCodebook(sel)}>Open in Codebook</button>
    </Panel>
  );
}

// Islands are real React Flow nodes and chips are their CHILDREN (RF
// sub-flows): dragging an island by its caption is native RF node dragging,
// so the whole family moves live and smoothly — no custom drag code. The node
// body is click-through (box-select sweeps across it); only the caption is
// live, and it is the drag handle. Semantic zoom: the caption counter-scales
// against the viewport so it holds a readable on-screen size zoomed out (far
// away the map reads as GROUP NAMES), clamping at a base deliberately above
// the code text size — titles outrank chips.
// The map does not ride the app's text-size ramp: it has its own zoom, and a
// setting meant for reading surfaces was scaling half the canvas (chips,
// captions) while the controls stayed put. One fixed size; zoom is the scale.
const MAP_FS = 13;

const zoomSel = (s: { transform: [number, number, number] }) => s.transform[2];
// Moving a group by hand is pointer-only otherwise, and precision dragging is
// exactly what magnification makes expensive. Same window-event idiom the card
// toggle uses, so the node needs no callback threaded through React Flow.
const moveIsland = (id: string, dx: number, dy: number) =>
  window.dispatchEvent(new CustomEvent("qually:moveisland", { detail: { id, dx, dy } }));
const ARROW: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};
/** arrow keys nudge the group; Shift takes a bigger step */
const islandArrowKeys = (id: string) => (e: React.KeyboardEvent) => {
  const d = ARROW[e.key];
  if (!d) return;
  e.preventDefault();
  e.stopPropagation();          // RF pans the canvas on arrows otherwise
  const step = e.shiftKey ? 100 : 20;
  moveIsland(id, d[0] * step, d[1] * step);
};
const IslandNode = memo(function IslandNode({ id, data }: NodeProps<IslandNodeT>) {
  const zoom = useFlowStore(zoomSel);
  const fs = MAP_FS;
  const base = fs * 1.3;
  const fontSize = Math.min(base * 7, Math.max(base, base / zoom));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.name);
  // rename affordances close back to a focused span — on a canvas of hundreds
  // of tabbable chips, losing focus to <body> is losing your place
  const spanRef = useRef<HTMLSpanElement>(null);
  // keyboard closers land back on the span (a canvas of hundreds of tabbable
  // chips is a bad place to lose your spot); a BLUR must not — the click that
  // caused it is going somewhere else on purpose
  const refocus = () => requestAnimationFrame(() => spanRef.current?.focus());
  // an areas-view pile is the researcher's own shelf, not a derived bucket —
  // it renames and dissolves like a theme island, writing to codeAreas
  const isArea = !!data.pile && data.ai !== undefined && data.ai >= 0;
  const bare = data.gkey ?? data.name; // the name without the "· count" suffix
  const rename = () => {
    setEditing(false);
    const st = useStore.getState();
    const name = draft.trim();
    if (isArea) {
      if (!name || st.codeAreas[data.ai!]?.name === name) return;
      if (st.codeAreas.some((g, i) => i !== data.ai && g.name === name)) {
        announce("An area with that name already exists.", { assertive: true }); return;
      }
      st.setCodeAreas(st.codeAreas.map((g, i) => (i === data.ai ? { ...g, name } : g)), st.codeAreasFp);
      return;
    }
    if (!name || st.codeGroups[data.gi]?.name === name) return; // no change, no history entry
    st.setCodeGroups(st.codeGroups.map((g, i) => (i === data.gi ? { ...g, name } : g)));
  };
  const dissolve = () => {
    const st = useStore.getState();
    if (isArea) {
      // the shelf goes; its codes fall back to Unassigned
      st.setCodeAreas(st.codeAreas.filter((_, i) => i !== data.ai), st.codeAreasFp);
      return;
    }
    st.setCodeGroups(st.codeGroups.filter((_, i) => i !== data.gi));
  };
  return (
    <div className={"mapIsland" + (data.gi === -1 ? " loose" : "")}>
      <div className="mapIslandLabel" style={{ fontSize }}>
        {(data.pile && !isArea) || data.gi === -1 ? (
          // a derived pile has no name to edit, but it still moves — so the
          // caption is focusable for the arrow keys and says so
          <span className={"mapIslandName" + (data.gi === -1 ? " loose" : "")}
            tabIndex={0} role="button" ref={spanRef}
            aria-label={`${data.name}. Arrow keys move this group, Shift for a bigger step`}
            title="Drag or use the arrow keys to move"
            onKeyDown={islandArrowKeys(id)}>{data.name}</span>
        ) : editing ? (
          <input className="mapIslandEdit nodrag" value={draft} autoFocus
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={rename}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return; // an IME's confirm-Enter is not a rename
              if (e.key === "Enter") { rename(); refocus(); }
              if (e.key === "Escape") { e.stopPropagation(); setDraft(data.name); setEditing(false); refocus(); }
            }} />
        ) : (
          <>
            <span className="mapIslandName" title="Drag or use the arrow keys to move. Double-click or Enter to rename."
              tabIndex={0} role="button" ref={spanRef}
              aria-label={`${data.name}. Enter renames; arrow keys move this group`}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === "F2" || e.key === " ") { e.preventDefault(); setDraft(bare); setEditing(true); return; }
                islandArrowKeys(id)(e);
              }}
              onDoubleClick={() => { setDraft(bare); setEditing(true); }}>{data.name}</span>
            <button className="mapIslandX nodrag"
              title={isArea ? "Ungroup. The codes become Unassigned." : "Ungroup. The codes stay."}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={dissolve}>×</button>
          </>
        )}
      </div>
    </div>
  );
});
// The least camera move that brings `el` into clear view (see mapSpot.ts), past
// everything that floats over the canvas, the bar included.
const COVERS = ".mapBar, .mapFind, .mapNotes, .mapPlan, .mapSelPanel, .react-flow__minimap, .react-flow__controls";
const coversOf = (canvas: HTMLElement) => [...canvas.parentElement!.querySelectorAll<HTMLElement>(COVERS)]
  .filter((c) => c.style.visibility !== "hidden").map((c) => c.getBoundingClientRect());
const intoView = (el: Element, canvas: HTMLElement) =>
  moveClear(el.getBoundingClientRect(), canvas.getBoundingClientRect(), coversOf(canvas));
// A halo: the capsule field that IS the merge proposal. Containment is
// membership; the caption above names the merged code and is the halo's drag
// handle and right-click target.
const toggleCard = (ci: number) => window.dispatchEvent(new CustomEvent("qually:togglecard", { detail: ci }));
// the card is a React Flow node; the dialog belongs to the view around it
// It carries the cluster's cid, never its index: the merge answer prunes the
// capsule itself (mergeInto drops a two-member cluster with a dead member),
// and an index captured when the dialog opened would then name whatever
// proposal slid into its place. The survivor rides along so the answer merges
// in the direction the capsule was already showing.
const countRed = (inputs: MergeCodeInput[], red: ReturnType<typeof redactor>) =>
  inputs.reduce((n, c) => n + red.count(c.def) + c.excerpts.reduce((m, e) => m + red.count(e), 0), 0);

const tellApart = (cid: number | undefined, codes: [string, string], survivor: string,
  newName?: string, source?: DecisionSource, model?: string) =>
  window.dispatchEvent(new CustomEvent("qually:tellapart", { detail: { cid, codes, survivor, newName, source, model } }));
const HaloNode = memo(function HaloNode({ data }: NodeProps<HaloNodeT>) {
  const zoom = useFlowStore(zoomSel);
  const fs = MAP_FS;
  const base = fs * 1.3;
  // the caption tracks the zoom (constant on-screen size while zooming out)
  // up to a generous ceiling — far out, the map must read as group names
  const fontSize = Math.min(base * 4.5, Math.max(base, base / zoom));
  // the title IS the merged code's name: double-click to rename (clearing it
  // falls back to the auto-picked survivor's name)
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.name);
  const spanRef = useRef<HTMLSpanElement>(null);
  const refocus = () => requestAnimationFrame(() => spanRef.current?.focus());
  const rename = () => {
    setEditing(false);
    const st = useStore.getState();
    const cur = st.codeClusters[data.ci];
    if (!cur) return;
    const name = draft.trim();
    const next = name && name !== cur.survivor ? name : undefined;
    if (next === cur.newName) return; // no change, no history entry
    st.setCodeClusters(st.codeClusters.map((x, i) => i !== data.ci ? x
      : next ? { ...x, newName: next } : (({ newName: _drop, ...rest }) => rest)(x)));
  };
  return (
    <div className={"mapHalo" + (data.source ? " src-" + data.source : "")}>
      <div className="mapIslandLabel mapHaloLabel" style={{ fontSize }}>
        {editing ? (
          <input className="mapIslandEdit nodrag" value={draft} autoFocus
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={rename}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return; // an IME's confirm-Enter is not a rename
              if (e.key === "Enter") { rename(); refocus(); }
              if (e.key === "Escape") { e.stopPropagation(); setDraft(data.name); setEditing(false); refocus(); }
            }} />
        ) : (
          // NO `nodrag` here: the caption is the halo's documented drag handle,
          // and the name is most of the caption — RF's own drag threshold
          // separates a click from a drag
          <span className="mapIslandName" title="The merged code's name. Double-click or Enter to rename."
            tabIndex={0} role="button" ref={spanRef} aria-label={`Rename ${data.name}`}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === "F2" || e.key === " ") { e.preventDefault(); setDraft(data.name); setEditing(true); } }}
            onDoubleClick={(e) => { e.stopPropagation(); setDraft(data.name); setEditing(true); }}>{data.name}</span>
        )}
        {data.renamed && !editing && <span className="mapOrbitTag">{data.joins ? "joins existing" : "new name"}</span>}
        {/* a hand-edited project file can carry a source this build has never
            heard of; an unknown one says nothing rather than reaching Icon
            with a name that is not in PATHS */}
        {data.source && SOURCE_MARK[data.source] && (
          <span className={"mapHaloSrc " + data.source} title={SOURCE_MARK[data.source].label}
            aria-label={SOURCE_MARK[data.source].label}>
            <Icon name={SOURCE_MARK[data.source].icon} size={Math.round(fontSize * 0.8)} />
          </span>
        )}
        <span className="mapHaloCount">{data.count}</span>
        <button className="mapHaloArrow nodrag" title={data.open ? "Hide details" : "Show details"}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => toggleCard(data.ci)}>{data.open ? "▾" : "▸"}</button>
      </div>
    </div>
  );
});

// The stem card: reasoning, the AI glimpse (when asked for), and the verdict
// — one foldable place for everything ABOUT the group; the halo's chips
// already show membership and counts. The name lives on the caption
// (double-click it to rename the merged concept).
// After a verdict on a card, the card and its capsule are gone: focus the next
// capsule's caption (the one now at this index, else the one before), else the
// nodes in `also` (the merged code), else the view menu. Never the page. The
// caption, not the next card: a card's first control is "Accept merge".
const focusAfterCard = (ci: number, also: string[] = []) => {
  let tries = 0;
  const go = () => {
    const a = document.activeElement;
    // the card's buttons may briefly belong to the next proposal (index-keyed)
    if (a && a !== document.body && a.isConnected && !a.closest('[data-id^="card:"]')) return;
    const cl = useStore.getState().codeClusters;
    const next = cl[ci] ?? cl[ci - 1];
    const ids = [...haloIdOf(next?.cid), ...also];
    const node = ids.map((id) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`)).find(Boolean);
    const hit = node && (node.tabIndex >= 0 ? node : node.querySelector<HTMLElement>("[tabindex='0'], button:not([disabled])"));
    if (!hit && ids.length && tries++ < 12) { requestAnimationFrame(go); return; }
    (hit ?? document.querySelector<HTMLElement>('[aria-label="Choose a map view"]'))?.focus();
  };
  requestAnimationFrame(go);
};
const NoteGen = ({ says, label }: { says: string; label: string }) => (
  <div className="mapNoteGen">{says}
    <div className="ai-run"><progress className="ai-bar" aria-label={label} /></div></div>
);
const CardNode = memo(function CardNode({ data }: NodeProps<CardNodeT>) {
  const cluster = useStore((st) => st.codeClusters[data.ci]);
  // A proposed name a code OUTSIDE the group has taken since the plan landed:
  // accepting folds the group into that code (applyCluster, on purpose for a
  // typed name), so the button must say so rather than promise an N-code merge
  const holder = useStore((st) => {
    const n = st.codeClusters[data.ci]?.newName;
    const members = st.codeClusters[data.ci]?.codes ?? [];
    return n ? Object.keys(st.codebook).find((k) => norm(k) === norm(n) && !members.includes(k)) : undefined;
  });
  if (!cluster) return null;
  const c = cluster;
  const st = () => useStore.getState();
  const canAccept = c.codes.length >= 2;
  const name = c.newName ?? c.survivor;
  const skip = () => {
    st().dismissCluster(data.ci); earcon.skip(); focusAfterCard(data.ci);
    announce(`Rejected. Merging into “${name}” won't be suggested again.`);
  };
  // the glimpse described a membership; if the group changed since, say so
  // rather than silently presenting an outdated description
  const stale = !!c.desc && !!c.descCodes &&
    [...c.codes].sort().join("\n") !== [...c.descCodes].sort().join("\n");
  const againstStale = !!c.against && !!c.againstCodes &&
    [...c.codes].sort().join("\n") !== [...c.againstCodes].sort().join("\n");
  return (
    <div className="mapCardNode nodrag nowheel">
      <div className="mapCardRat">{c.rationale}</div>
      {c.source === "ai" && <Provenance model={c.model} at={c.at} />}
      {/* offline counter-evidence: two codes deliberately laid on the same
          moments are usually two lenses, not one idea typed twice */}
      {data.co !== undefined && data.co >= 2 && (
        <div className="mapCardCo">
          Used on the same lines {data.co} times. They may mean different things.
        </div>
      )}
      {(data.gen === "against" || c.against || c.againstWeak) && (
        // the case against sits with the case for, not in a dialog you dismiss
        // before deciding — and a shrug is drawn as a shrug, not as an objection
        <div className={"mapCardAgainst" + (c.againstWeak && data.gen !== "against" ? " weak" : "")}>
          <span className="mapNoteWho">
            {c.againstWeak && data.gen !== "against" ? "No real case against" : "The case against"}
            {againstStale && <span className="mapGlimpseStale" title="The group changed since this was written. Ask again.">may be outdated</span>}
          </span>
          {/* an AI's words, labelled as such like the glimpse below */}
          {data.gen === "against" ? <NoteGen says="Writing…" label="Arguing against this merge" />
            : <><Provenance model={c.againstModel} at={c.againstAt} /><div>{c.against}</div></>}
        </div>
      )}
      {(data.gen === "describe" || c.desc) && (
        <div className="mapCardGlimpse">
          <span className="mapNoteWho">AI description{stale && <span className="mapGlimpseStale" title="The group changed since this was written. Ask again.">may be outdated</span>}</span>
          {data.gen === "describe"
            ? <NoteGen says="Writing…" label="Describing this group" />
            : <><Provenance model={c.descModel} at={c.descAt} /><div>{c.desc}</div></>}
        </div>
      )}
      <div className="mapCardActions">
        <button className="btn primary" disabled={!canAccept}
          onClick={() => { st().applyCluster(data.ci); earcon.accept(); focusAfterCard(data.ci, [holder ?? name]); announce(`Merged ${c.codes.length} codes into “${holder ?? name}”. Ctrl+Z undoes it.`); }}
          aria-label={holder ? `Accept merge: ${c.codes.length} codes into the existing “${holder}”`
            : `Accept merge: ${c.codes.length} codes into “${name}”`}
          title={!canAccept ? "A merge needs at least 2 codes"
            : holder ? `“${holder}” already exists. All ${c.codes.length} codes merge into it. You can undo this.`
            : `Merges ${c.codes.length} codes into “${c.newName ?? c.survivor}”. You can undo this.`}>
          {holder ? `Accept merge into existing “${holder}”` : "Accept merge"}
        </button>
        {c.codes.length === 2 && (
          // only for a pair: the question is "what separates THESE two", and
          // three codes at once is a different, worse question
          <button className="btn" onClick={() => tellApart(c.cid, c.codes as [string, string], c.survivor, c.newName, c.source, c.model)}
            title="Read both and say how they differ">
            Tell them apart…
          </button>
        )}
        <button className="btn" onClick={skip} aria-label={`Reject: merge ${c.codes.length} codes into “${name}”`}
          title="Reject. The codes stay as they are, and this won't be suggested again.">Reject</button>
      </div>
    </div>
  );
});

// The similar-results node: same tethered-to-its-subject rule as the card.
// It talks to the view through events, so the node stays memo-cheap and the
// state lives in one place.
const simEvent = (name: string, detail?: unknown) =>
  window.dispatchEvent(new CustomEvent(`qually:sim${name}`, { detail }));
const SimilarNode = memo(function SimilarNode({ data }: NodeProps<SimilarNodeT>) {
  // The panel is a thing ON the map, not a control floating above it: it
  // takes the zoom like a chip does, shrinking as you pull back and growing
  // as you come in. It counter-scaled once, to hold one readable size — but a
  // panel that stays 330px while the codebook shrinks to a smudge stops being
  // part of the picture, and reading it is what zooming in is FOR.
  const codebook = useStore((s) => s.codebook);
  const groups = useStore((s) => s.codeGroups);
  const clusters = useStore((s) => s.codeClusters);
  const homeOf = (code: string) => {
    const cl = clusters.find((c) => c.codes.includes(code));
    if (cl) return `merge: ${cl.newName ?? cl.survivor}`;
    return groups.find((g) => g.codes.includes(code))?.name ?? null;
  };
  const n = data.ticked.size;
  return (
    <div className="mapSimNode nodrag nowheel" data-ai={data.ai}>
      <div className="mapSimHead">
        <b>Similar to “{data.source}”</b>
        <button className="mapNoteX" aria-label="Close" onClick={() => simEvent("close")}>×</button>
        <span>{data.rows.length} of {liveCodes(codebook).length - 1} codes · {n} ticked</span>
      </div>
      {data.rows.length === 0 && (
        <div className="mapSimEmpty">
          {data.ai === "done"
            ? "No similar codes found."
            : "No similar names. AI can look for similar meanings."}
        </div>
      )}
      <div className="mapSimList nicescroll">
        {data.rows.map((m) => {
          const home = homeOf(m.name);
          return (
            <label key={m.name} className="mapSimRow">
              <input type="checkbox" checked={data.ticked.has(m.name)}
                onChange={() => simEvent("toggle", m.name)} />
              <span className="mapSimName">
                <b>{m.name}</b>
                {home && (
                  <span className="mapSimHome"
                    title={home.startsWith("merge: ")
                      ? `Already in the suggested merge “${home.slice(7)}”. Picking it here moves it.`
                      : `Already in the theme “${home}”. Grouping moves it; merging doesn't.`}>
                    {home.startsWith("merge: ") ? "in a merge" : "in a group"}
                  </span>
                )}
                <i>{m.why}</i>
              </span>
              <span className="mapSimBar" aria-hidden="true">
                <i style={{ width: `${Math.round(Math.min(1, m.score) * 100)}%` }} />
              </span>
            </label>
          );
        })}
      </div>
      {data.companions.length > 0 && (
        // the other axis: not "spelled the same" but "used together" — these
        // are theme material, which is why there is no checkbox here: folding
        // a companion into a merge is exactly the mistake this list prevents
        <div className="mapSimCo">
          <div className="mapSimCoHead">Often used together <span>· group them, don't merge</span></div>
          {data.companions.slice(0, 6).map((c) => (
            <div key={c.name} className="mapSimCoRow">
              <b>{c.name}</b>
              <span>{c.count}× · {c.pids} transcript{c.pids === 1 ? "" : "s"}</span>
            </div>
          ))}
        </div>
      )}
      {/* two lines: the act, then what it costs in smaller type — one long
          wrapping line read as a paragraph, not a button */}
      {data.ai !== "done" && (
        <button className="btn mapSimAi" disabled={data.ai === "busy"} onClick={() => simEvent("ai")}>
          <span className="mapSimAiAct">
            <Icon name="sparkle" size={16} />
            {data.ai === "busy" ? "Reading the codebook…" : "Find similar codes"}
          </span>
          {data.ai !== "busy" && (
            <span className="mapSimAiCost">about ${data.costEst.toFixed(4)}</span>
          )}
        </button>
      )}
      {data.ai === "done" && data.cost != null && (
        <div className="mapSimNote">AI search done, ${data.cost.toFixed(4)}</div>
      )}
      {/* ONE filing action, the one this view can show. Offering merge and
          group side by side made the same panel mean different things in
          different views — and in a view with neither, both were nonsense. */}
      {n > 0 && data.take && (
        <div className="mapSimNote mapSimChoice">{data.take.what}</div>
      )}
      <div className="mapCardActions">
        {data.take && (
          <button className="btn primary" disabled={!n} onClick={() => simEvent("take", data.take!.mode)}
            title={data.take.what}>
            {data.take.label}{n ? ` (${n + 1})` : ""}
          </button>
        )}
        {/* the same count as the filing button: both act on the source code
            plus everything ticked */}
        <button className="btn" disabled={!n} onClick={() => simEvent("select")}
          title="Select these on the map and close">Select{n ? ` (${n + 1})` : ""}</button>
      </div>
    </div>
  );
});
const DefCardNode = memo(function DefCardNode({ data }: NodeProps<DefCardNodeT>) {
  return (
    <div className="mapDefCard nodrag nowheel" style={{ "--chip-c": data.color } as React.CSSProperties}>
      {data.def}
    </div>
  );
});

const nodeTypes = { chip: ChipNode, island: IslandNode, halo: HaloNode, card: CardNode, similar: SimilarNode, defcard: DefCardNode };

// A capsule is a proposal, and where it came from changes how much of your
// attention it has earned. Icon first (colour is never the only carrier here,
// and the map is already full of colour), the same three icons the rest of the
// app uses: a sparkle for the model, two sheets for the offline wording pass,
// a hand-drawn pencil for one you made yourself.
const SOURCE_MARK: Record<DecisionSource, { icon: string; label: string }> = {
  ai: { icon: "sparkle", label: "Suggested by the AI" },
  wording: { icon: "copy", label: "Found by similar names; nothing was sent" },
  you: { icon: "pencil", label: "You proposed this merge" },
};

// React Flow commits its marquee through React on EVERY pointer event with no
// rAF gate (verified in the installed v12.11.3 source with codex): a high-rate
// mouse lands several unsynchronized commits per display frame, and the
// rectangle judders while fps reads steady. RF keeps doing all the selection
// logic; its own marquee is display:none, and this paints the latest rectangle
// imperatively, at most once per animation frame.
function RafSelectionMarquee() {
  const flowStore = useFlowStoreApi();
  const elementRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const initial = flowStore.getState();
    let latest = initial.userSelectionActive ? initial.userSelectionRect : null;
    let frame = 0;
    const paint = () => {
      frame = 0;
      const element = elementRef.current;
      if (!element) return;
      const rect = latest;
      if (!rect) { element.style.display = "none"; return; }
      // all four edges through ONE pipeline (layout): a composited transform
      // for position updates ahead of the layouted width/height, and on an
      // upward drag — where position changes every frame — the box tears
      element.style.left = `${rect.x}px`;
      element.style.top = `${rect.y}px`;
      element.style.width = `${rect.width}px`;
      element.style.height = `${rect.height}px`;
      element.style.display = "block";
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };
    const unsubscribe = flowStore.subscribe((state, previous) => {
      if (state.userSelectionActive === previous.userSelectionActive &&
          state.userSelectionRect === previous.userSelectionRect) return;
      latest = state.userSelectionActive ? state.userSelectionRect : null;
      schedule();
    });
    schedule();
    return () => { unsubscribe(); if (frame) cancelAnimationFrame(frame); };
  }, [flowStore]);
  return <div ref={elementRef} className="mapRafMarquee" aria-hidden="true" />;
}

// A selected chip's 2px border is world ink: at 0.1 zoom it paints at 0.2px
// and the selection — the one thing a low-vision researcher must be able to
// find on a 178-code canvas — simply vanishes. This spends a constant ~6px of
// SCREEN ink on a ring, priced in world units here and read by the .sel rules
// in map.css as one CSS length on the flow container. One subscription total:
// the chips never watch the zoom themselves, so only the few selected
// elements restyle when it changes — nothing new rides the drag path.
function SelectionRingScale() {
  const zoom = useFlowStore(zoomSel);
  const px = MAP_RING_PX[useStore((s) => s.ui.mapRing)];
  const flowStore = useFlowStoreApi();
  useEffect(() => {
    // priced in world units so it PAINTS at `px` screen pixels whatever the
    // camera is doing. The ceiling only matters if the zoom range ever
    // deepens: it keeps a far-out camera from burying the tiny map under ring
    // paint, and rides the chosen weight so it never crops the setting.
    flowStore.getState().domNode?.style.setProperty(
      "--map-ring", `${Math.min(px * 10, px / zoom).toFixed(2)}px`);
  }, [zoom, px, flowStore]);
  return null;
}

// Popups are placed at the pointer, which near an edge puts half of them
// off-screen. Measure after they render, and again when they grow (an opened
// preview pushed Send off the window), and nudge them back in — cheaper and
// more honest than guessing each panel's size in advance.
function useKeepOnScreen<T extends HTMLElement>(deps: unknown[]) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      el.style.transform = ""; // measure where CSS actually put it
      const r = el.getBoundingClientRect();
      const pad = 8;
      const dx = Math.min(0, window.innerWidth - pad - r.right) - Math.min(0, r.left - pad);
      const dy = Math.min(0, window.innerHeight - pad - r.bottom) - Math.min(0, r.top - pad);
      if (dx || dy) el.style.transform = `translate(${dx}px, ${dy}px)`;
    };
    place();
    const grown = new ResizeObserver(place);
    grown.observe(el);
    return () => grown.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return ref;
}

// The find marks, reconciled AFTER React Flow paints. They are DOM classes on
// RF's node wrappers (a match changes nothing about what a node IS, and node
// data would churn the whole flow per keystroke) — but RF rewrites those
// wrappers' classNames on select and drag, and a layout rebuild (rfSetNodes)
// or view switch swaps the DOM set, and both silently wiped classes set from
// a plain effect (which also ran BEFORE the rebuild committed, marking DOM
// about to be thrown away). Subscribing to the flow store re-runs this after
// every commit RF makes, so the marks are re-asserted over whatever it just
// painted; class toggles that change nothing are no-ops, so the steady state
// costs one read pass. Mounted only while find is open; unmounting sweeps.
function FindMarks({ canvas, hits, cur }: {
  canvas: { current: HTMLDivElement | null }; hits: string[]; cur?: string;
}) {
  // Subscribed to the node ids PLUS their selected/dragging bits, joined —
  // not the nodes array. A drag rewrites that array every frame, and a full
  // DOM pass per frame is the one thing this component must not cost; but
  // React Flow rewrites a wrapper's className when selection or dragging
  // flips, wiping the imperative marks with the id string unchanged — so
  // those two bits are exactly the extra edges that must retrigger it.
  // (Same string-identity trick SelectionHud uses above.)
  useFlowStore((s: { nodes: Node[] }) =>
    s.nodes.map((n) => n.id + (n.selected ? "+s" : "") + (n.dragging ? "+d" : "")).join("\n"));
  useEffect(() => {           // deliberately undepped: reconcile after EVERY render
    const el = canvas.current;
    if (!el) return;
    const want = new Map(hits.map((id) => [id, id === cur]));
    for (const n of el.querySelectorAll<HTMLElement>(".react-flow__node")) {
      const w = want.get(n.dataset.id ?? "");
      n.classList.toggle("findMatch", w === false);
      n.classList.toggle("findHit", w === true);
    }
  });
  useEffect(() => {
    const el = canvas.current;
    return () => {
      for (const n of el?.querySelectorAll(".findMatch, .findHit") ?? [])
        n.classList.remove("findMatch", "findHit");
    };
  }, [canvas]);
  return null;
}

function MapInner() {
  const codebook = useStore((s) => s.codebook);
  const segments = useStore((s) => s.segments);
  const stretches = useStore((s) => s.stretches);
  // the comparison axes the compare view divides by — mix and match; a code
  // files under the JOINED values of every ticked dimension it has evidence in
  const [compareOn, setCompareOnState] = useState(remembered.compareDims);
  // EVIDENCE only: an unreviewed proposal must not put a new axis on the map,
  // nor split a code's excerpts under a boundary nobody has agreed to
  // (coverageOf holds the same line internally — see stretches.ts)
  const allDims = useMemo(() => stretchDims(evidence(stretches)), [stretches]);
  const activeDims = useMemo(() => {
    // the ticked ones may all be gone (their stretches deleted or renamed):
    // back to every axis, not a divide by nothing that piles it all in one
    const on = allDims.filter((d) => compareOn?.includes(d));
    return on.length ? on : allDims;
  }, [compareOn, allDims]);
  const toggleCompareDim = (d: string) => {
    const cur = new Set(activeDims);
    cur.has(d) ? cur.delete(d) : cur.add(d);
    if (!cur.size) return; // at least one axis stays on
    const next = allDims.filter((x) => cur.has(x));
    remembered.compareDims = next; setCompareOnState(next);
    // the regrouped piles land elsewhere; bring them on screen, with margin
    // enough that the top caption clears the floating pill
    requestAnimationFrame(() => requestAnimationFrame(() => fitView({ duration: 200, ...FIT })));
  };
  const [compareMenu, setCompareMenu] = useState<{ left: number; y: number } | null>(null);
  const transcripts = useStore((s) => s.transcripts);
  const lang = useStore((s) => s.ui.lang);
  const ai = useStore((s) => s.ai);
  const sidebarFontSize = useStore((s) => s.ui.sidebarFontSize);
  const dark = useStore((s) => s.ui.dark);
  const mapMinimap = useStore((s) => s.ui.mapMinimap);
  const mapRing = useStore((s) => s.ui.mapRing);
  const codeGroups = useStore((s) => s.codeGroups);
  const setCodeGroups = useStore((s) => s.setCodeGroups);
  const setUi = useStore((s) => s.setUi);
  const mapPositions = useStore((s) => s.mapPositions);
  const mapIslandPos = useStore((s) => s.mapIslandPos);
  const { setNodes: rfSetNodes, getNodes, getNodesBounds, getInternalNode, fitView, getZoom, getViewport, setViewport } = useReactFlow();
  // menu state carries the selection it acts on, captured at open — the menu
  // needs no live subscription
  const [menu, setMenu] = useState<{ x: number; y: number; sel: string[];
    island?: { gi: number; name: string }; halo?: { ci: number; name: string } } | null>(null);
  // the modal, optionally pre-scoped to one island (island context menu)
  const [aiOpen, setAiOpen] = useState<
    false | { scope: number | "all" | { focus: string[] }; selected?: string[] }>(false);
  // what its run landed, so "Review on the map" can take you there: a fresh
  // capsule can land anywhere, often outside the visible area. With no capsule,
  // the codes the plan's rows are about — the plan shows only in Consolidate,
  // and opened from a theme the map stayed on Themes with nothing to review
  const landed = useRef<string[]>([]);
  const [themeAiOpen, setThemeAiOpen] = useState(false);
  const [confirmRelayout, setConfirmRelayout] = useState<{ left: number; y: number } | null>(null);
  const [layoutMenu, setLayoutMenu] = useState<{ left: number; y: number } | null>(null);
  // the map's own settings: they live HERE rather than in the Settings modal
  // because both are judged by eye against the codes on screen, and a modal
  // covers the thing you are judging
  const [mapSetMenu, setMapSetMenu] = useState<{ left: number; y: number } | null>(null);
  const mapSetRef = useKeepOnScreen<HTMLDivElement>([mapSetMenu]);
  const layoutRef = useKeepOnScreen<HTMLDivElement>([layoutMenu]);
  // the chrome menus are reachable by keyboard, so they owe the keyboard the
  // usual contract: focus moves in on open and back to the button on close
  const mapSetBtn = useRef<HTMLButtonElement>(null);
  const layoutBtn = useRef<HTMLButtonElement>(null);
  const compareBtn = useRef<HTMLButtonElement>(null);
  const compareRef = useRef<HTMLDivElement>(null);
  useMenuToggleFocus(!!mapSetMenu, mapSetRef, mapSetBtn);
  useMenuToggleFocus(!!layoutMenu, layoutRef, layoutBtn);
  useMenuToggleFocus(!!compareMenu, compareRef, compareBtn);
  const mapSetArrows = useMenuArrows(mapSetRef);
  const layoutArrows = useMenuArrows(layoutRef);
  const compareArrows = useMenuArrows(compareRef);
  const relayoutRef = useKeepOnScreen<HTMLDivElement>([confirmRelayout]);
  // the gestures used to sit in the bar as a paragraph; they are reference,
  // not something to read every session, so they live behind a button
  const [helpOpen, setHelpOpen] = useState(false);
  const menuRef = useKeepOnScreen<HTMLDivElement>([menu]);
  const menuArrows = useMenuArrows(menuRef);
  // no trigger button: these open by right-click (or the keyboard's context-menu
  // key) on a canvas node, and focus returns to whatever held it — without the
  // focus-in the arrows above could never reach the menu at all
  useMenuToggleFocus(!!menu, menuRef);
  // "find similar codes": a ranked panel at the cursor. Local matches appear
  // instantly; the AI pass is a second, paid step inside the same panel.
  const [similar, setSimilar] = useState<null | {
    source: string; rows: SimilarRow[]; companions: Companion[];
    ticked: Set<string>; ai: "idle" | "busy" | "done"; cost?: number;
  }>(null);
  const similarSource = similar?.source ?? "";
  // One request snapshot feeds the map's quote and, if approved, the modal's
  // preview, accounting and dispatch. The focus excerpts were once assembled
  // only after the quote, which made the consent price describe a smaller call.
  const similarRequest = useMemo(() => {
    if (!similarSource) return null;
    const book = liveCodes(codebook).filter((name) => name !== similarSource)
      .map((name) => ({ name, def: codebook[name]?.def ?? "" }));
    const focus: MergeCodeInput = {
      name: similarSource, def: codebook[similarSource]?.def ?? "", excerpts: [],
    };
    for (const seg of segments) {
      if (seg.status !== "accepted" || seg.code !== similarSource || !transcripts[seg.pid]) continue;
      if (focus.excerpts.length >= 4) break;
      const ex = segExcerpt(seg, linesOf(transcripts, lang, seg.pid)).excerpt;
      if (ex) focus.excerpts.push(ex);
    }
    return { source: similarSource, focus, book };
  }, [similarSource, codebook, segments, transcripts, lang]);
  const [similarGate, setSimilarGate] = useState<typeof similarRequest>(null);
  // the quote for the optional AI pass, using the request the gate will show
  const simTokens = useMemo(() => {
    if (!similarRequest) return { inTok: 0, cost: 0 };
    const red = redactor(ai.redactTerms);
    const inTok = estimateSimilarTokens(similarRequest.focus, similarRequest.book, red);
    return { inTok, cost: costOf(modelOf(ai.model), inTok, estimateTokens(" ".repeat(240))) };
  }, [similarRequest, ai]);
  // the areas view is project data: it survives a reload and travels in the file
  const topicGroups = useStore((s) => s.codeAreas);
  const topicFp = useStore((s) => s.codeAreasFp);
  // the codebook's IDENTITY, not the map's display order: `codes` is sorted by
  // excerpt count, so accepting one excerpt would reorder it and cry stale
  const codebookFp = useMemo(() => Object.keys(codebook).sort().join("\n"), [codebook]);
  const topicsStale = topicFp !== codebookFp;
  const [topicAiOpen, setTopicAiOpen] = useState(false);
  // keyed by the capsule's cid, not its index: settling one capsule shifts
  // every later index, and an open card or a loading pulse moved with it
  const [openCards, setOpenCards] = useState<Set<number>>(remembered.openCards);
  // the card just unfolded, to pan to; `note`: or the one an AI answer just landed on
  const cardOpened = useRef<{ ci: number; note?: boolean } | null>(null);
  useEffect(() => { remembered.openCards = openCards; }, [openCards]);
  const [genNote, setGenNote] = useState<{ cid: number; ask: "describe" | "against" } | null>(null);
  // one cost gate, two questions: describing the group and arguing against it
  // send the same payload and differ only in what they ask of it
  const [confirmAi, setConfirmAi] = useState<
    { cid?: number; codes: string[]; x: number; y: number; ask: "describe" | "against" } | null>(null);
  const aiConfirmRef = useKeepOnScreen<HTMLDivElement>([confirmAi]);
  // "where do these belong": the same one-line consent the group description
  // uses. The full modal was the wrong weight for a question you ask often.
  const [confirmFocus, setConfirmFocus] = useState<{ codes: string[]; x: number; y: number } | null>(null);
  const [confirmArea, setConfirmArea] = useState<{ codes: string[]; x: number; y: number } | null>(null);
  // the by-definition view's way into the Definitions assist, preselected
  const [describeFor, setDescribeFor] = useState<string[] | null>(null);
  const areaConfirmRef = useKeepOnScreen<HTMLDivElement>([confirmArea]);
  const focusConfirmRef = useKeepOnScreen<HTMLDivElement>([confirmFocus]);
  // The four shortcuts run one at a time through the runner every gate uses
  // (Stop, the project hold, the AI log, Try again), and how a run ended stays
  // on the map in the strip at the top until dismissed, not only announced.
  const mapRun = useAiRun();
  const [mapJob, setMapJob] = useState<MapJob | null>(null);
  const jobRef = useRef<MapJob | null>(null);
  jobRef.current = mapJob;
  const startMapJob = useCallback((job: MapJob) => {
    setMapJob(job);
    // Send leaves focus on the map node; the strip with Stop has to be named
    announce(`${job.progress} Stop is below the toolbar.`);
    mapRun.start(job.spec);
  }, [mapRun.start]); // eslint-disable-line react-hooks/exhaustive-deps -- start is stable
  const patchJob = useCallback((p: Partial<MapJob>) => setMapJob((j) => j && { ...j, ...p }), []);
  const endMapJob = () => { mapRun.reset(); setMapJob(null); focusMapSoon(); };
  // Try again only while the inputs are the ones approved. The fingerprint is
  // built from the codebook's excerpts: once per change, not per render (pan)
  const mapRedact = useStore((s) => s.ai.redactTerms);
  const mapClusters = useStore((s) => s.codeClusters);
  const canRetry = useMemo(() => !!mapJob && mapRun.state.phase === "ended" && !!mapRun.retryable(mapJob.spec),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the inputs the fingerprints read
    [mapJob, mapRun.state, segments, codebook, mapClusters, mapRedact]);
  // the runner stops its run when the map unmounts, as closing a gate would:
  // leaving the map must not do that silently
  const mapBusy = useRef(false);
  mapBusy.current = mapRun.busy;
  useEffect(() => () => {
    if (mapBusy.current && jobRef.current) announce(`“${jobRef.current.name}” stopped because you left the map.`, { assertive: true });
  }, []);
  // card fold/unfold arrives from the node components as an event
  useEffect(() => {
    const onToggle = (e: Event) => setOpenCards((old) => {
      const ci = (e as CustomEvent<number>).detail;
      const cid = useStore.getState().codeClusters[ci]?.cid;
      if (cid === undefined) return old;
      const n = new Set(old);
      if (n.has(cid)) n.delete(cid); else { n.add(cid); cardOpened.current = { ci }; }
      return n;
    });
    window.addEventListener("qually:togglecard", onToggle);
    return () => window.removeEventListener("qually:togglecard", onToggle);
  }, []);
  // "tell them apart" opens over the map, from a capsule's own card
  type ApartAsk = { cid?: number; codes: [string, string]; survivor: string; newName?: string;
    source?: DecisionSource; model?: string };
  const [apart, setApart] = useState<ApartAsk | null>(null);
  useEffect(() => {
    const onApart = (e: Event) => setApart((e as CustomEvent<ApartAsk>).detail);
    window.addEventListener("qually:tellapart", onApart);
    return () => window.removeEventListener("qually:tellapart", onApart);
  }, []);
  // the similar node talks back through events, so it stays a cheap memo'd
  // component and every decision lives here
  useEffect(() => {
    const onToggleRow = (e: Event) => {
      const name = (e as CustomEvent<string>).detail;
      setSimilar((s) => {
        if (!s) return s;
        const t = new Set(s.ticked);
        t.has(name) ? t.delete(name) : t.add(name);
        return { ...s, ticked: t };
      });
    };
    const onClose = () => setSimilar(null);
    const onAi = () => openSimilarAiRef.current?.();
    const onTake = (e: Event) => takeSimilarRef.current?.((e as CustomEvent<"merge" | "group" | "area">).detail);
    const onSelect = () => selectSimilarRef.current?.();
    window.addEventListener("qually:simtoggle", onToggleRow);
    window.addEventListener("qually:simclose", onClose);
    window.addEventListener("qually:simai", onAi);
    window.addEventListener("qually:simtake", onTake);
    window.addEventListener("qually:simselect", onSelect);
    return () => {
      window.removeEventListener("qually:simtoggle", onToggleRow);
      window.removeEventListener("qually:simclose", onClose);
      window.removeEventListener("qually:simai", onAi);
      window.removeEventListener("qually:simtake", onTake);
      window.removeEventListener("qually:simselect", onSelect);
    };
  }, []);
  // the handlers close over changing state, so the listeners reach them
  // through refs rather than re-subscribing on every keystroke
  const openSimilarAiRef = useRef<() => void>(null);
  const takeSimilarRef = useRef<(m: "merge" | "group" | "area") => void>(null);
  const selectSimilarRef = useRef<() => void>(null);
  // the pending revision plan is PROJECT data — it survives reloads and travels
  // in the file, so the review can continue in a later session
  const plan = useStore((st) => st.codePlan);
  const clusters = useStore((st) => st.codeClusters);
  // a settled capsule's card is forgotten with it (cids are never reused)
  useEffect(() => {
    setOpenCards((old) => {
      const kept = [...old].filter((cid) => clusters.some((c) => c.cid === cid));
      return kept.length === old.size ? old : new Set(kept);
    });
  }, [clusters]);
  // The view: Reconcile while ANYTHING is pending, Themes on an empty plan —
  // unless the researcher picked one this session. The override stays NULL
  // until they do, which is what keeps the default following the work rather
  // than freezing on whatever the map opened with.
  const [viewOverride, setViewOverride] = useState(remembered.view);
  // Bumps when session pile positions are RESET or CLEANED UP — `remembered`
  // lives outside React, so the layout memo needs a dep that changes to
  // rebuild from it. A pointer drag deliberately does NOT bump: see the note
  // at its branch in onNodeDragStop.
  const [bucketRev, setBucketRev] = useState(0);
  useEffect(() => { remembered.view = viewOverride; }, [viewOverride]);
  const view: MapView =
    viewOverride ?? (clusters.length + plan.length > 0 ? "reconcile" : "themes");
  const spec = VIEWS[view];
  // the layout slot this view owns; null means nothing here moves
  const slot = spec.layout;
  // arrow-key group moves land here and take whichever route the view owns:
  // the store's layout slot, or the session's pile positions. Same two paths the
  // pointer drop uses, so a keyboard move is not a second kind of move.
  useEffect(() => {
    const onMove = (e: Event) => {
      const { id, dx, dy } = (e as CustomEvent<{ id: string; dx: number; dy: number }>).detail;
      const n = getNodes().find((x) => x.id === id);
      if (!n) return;
      const pos = { x: n.position.x + dx, y: n.position.y + dy };
      rfSetNodes((ns) => ns.map((x) => (x.id === id ? { ...x, position: pos } : x)));
      // applyMapDrop, as the pointer's drop: this went through Clean up's own
      // applyMapLayout, which said "Adjusted 1 position so nothing overlaps at
      // this zoom" for every key press, of a move that may well cause an overlap
      if (slot) useStore.getState().applyMapDrop({ stage: slot, islands: { [id]: pos } });
      else remembered.bucketPos[view] = { ...(remembered.bucketPos[view] ?? {}), [id]: pos };
      announce("Moved a group");
    };
    window.addEventListener("qually:moveisland", onMove);
    return () => window.removeEventListener("qually:moveisland", onMove);
  }, [getNodes, rfSetNodes, slot, view]);
  const setPlan = useCallback((updater: CodeAction[] | ((p: CodeAction[]) => CodeAction[])) => {
    const st = useStore.getState();
    st.setCodePlan(typeof updater === "function" ? updater(st.codePlan) : updater);
  }, []);

  const stats = useMemo(() => codeStats(segments, transcripts), [segments, transcripts]);
  // which codes share lines — keyed on segments alone: the layout memo below
  // rebuilds on every card fold and drag-drop, and re-sweeping all segments
  // each time was the most expensive thing in it
  const cooc = useMemo(() => cooccurrence(segments), [segments]);
  // biggest first: the codes doing the most work anchor the top of the map
  // codes you set aside are off the map too — the map IS the working codebook
  const codes = useMemo(() =>
    liveCodes(codebook).sort((a, b) =>
      (stats[b]?.segs ?? 0) - (stats[a]?.segs ?? 0) || a.localeCompare(b)),
    [codebook, stats]);

  // Two stages, one canvas. Themes: islands (groups) as before. Reconcile:
  // constellations — each pending cluster is a circular parent node with the
  // survivor at the center and members on the orbit; codes in no cluster pack
  // as a flat field below. Parents precede children (RF sub-flow rule).
  const layout = useMemo(() => {
    const fs = MAP_FS;
    const ch = chipH(fs);
    const family = getComputedStyle(document.body).fontFamily; // read once per rebuild
    // the badge is part of the chip, so it is part of the chip's width — read
    // here, before the packing, from the same plan the node renders from, and
    // gated on the same VIEW the stylesheet gates the glyph on (map.css hides
    // it outside reconcile). Widening for a glyph that is not drawn leaves a
    // hole between the name and the counts, and display:none takes the flex gap
    // with it, so nothing fills the space that was measured for it.
    const marked = view === "reconcile"
      ? new Set(plan.filter((a) => a.action !== "merge").map((a) => a.code))
      : new Set<string>();
    const widths = new Map(codes.map((c) =>
      [c, chipW(fs, c, stats[c]?.segs ?? 0, stats[c]?.pids ?? 0, marked.has(c))]));
    const pack = (list: string[], targetW: number, dimsOf?: (c: string) => { w: number; h: number }) => {
      let x = 0, y = 0, maxW = 0, rowH = 0;
      const pos: Record<string, { x: number; y: number }> = Object.create(null);
      for (const c of list) {
        const { w, h } = dimsOf ? dimsOf(c) : { w: widths.get(c)!, h: ch };
        // rows are as tall as their tallest member — definitions vary in length
        if (x > 0 && x + w > targetW) { x = 0; y += rowH + GY; rowH = 0; }
        pos[c] = { x, y };
        x += w + GX;
        rowH = Math.max(rowH, h);
        maxW = Math.max(maxW, x - GX);
      }
      return { pos, w: maxW, h: list.length ? y + rowH : 0 };
    };
    const near = (list: string[]) => {
      const area = list.reduce((a, c) => a + (widths.get(c)! + GX) * (ch + GY), 0);
      return Math.max(460, Math.sqrt(area) * 1.5);
    };
    // on the MAP, not merely in the codebook: a code you set aside has no chip,
    // so a cluster or island still listing it would pack against a width that
    // does not exist and lay the whole row out on NaN
    const inBook = (c: string) => Object.hasOwn(codebook, c) && !codebook[c].parked;
    // "Find similar" hangs off the chip you asked about, so it pans and zooms
    // with the map. It is placed LAST, after positions are known, and never
    // participates in packing — asking a question must not move the map.
    const withSimilar = (ns: MapNode[]): MapNode[] => {
      if (!similar) return ns;
      const host = ns.find((n) => n.type === "chip" && n.id === similar.source);
      if (!host) return ns;
      const abs = { x: host.position.x, y: host.position.y };
      // a child of an island carries a parent-relative position; walk up once
      if (host.parentId) {
        const parent = ns.find((n) => n.id === host.parentId);
        if (parent) { abs.x += parent.position.x; abs.y += parent.position.y; }
      }
      const node: SimilarNodeT = {
        id: "similar", type: "similar",
        // a world-unit gap below the chip: panel and stem scale together, so
        // the 14px stem drawn by .mapSimNode::before bridges it at any zoom
        position: { x: abs.x, y: abs.y + (host.height ?? ch) + 14 },
        width: Math.max(330, fs * 24),
        draggable: false, selectable: false, focusable: false,
        zIndex: 20,
        data: { ...similar, inTok: simTokens.inTok, costEst: simTokens.cost, take: spec.take },
      };
      return [...ns, node];
    };
    const actOf = new Map(plan.map((a) => [a.code, a]));
    // A chip INSIDE a container is packed, always: its coordinates carry no
    // meaning there, so a hand position is neither read nor kept. A FREE chip
    // is the opposite — its position is the only thing carrying intent, so the
    // stored one wins over the packer's.
    const hand = slot ? mapPositions[slot] : {};
    const chipNode = (c: string, position: { x: number; y: number }, parentId?: string, cover?: string): ChipNodeT => ({
      id: c,
      type: "chip" as const,
      position: !parentId && Object.hasOwn(hand, c) ? hand[c] : position,
      ...(parentId ? { parentId } : {}),
      width: widths.get(c)!, height: ch,
      selected: remembered.selected.has(c),
      draggable: slot !== null,
      // React Flow's default is an unnamed role=group: a tab stop that said
      // nothing about which code it was
      ariaRole: "button", ariaLabel: c,
      data: { code: c, color: codebook[c]?.color || "#999", segs: stats[c]?.segs ?? 0, pids: stats[c]?.pids ?? 0, act: actOf.get(c),
        ...(cover ? { cover } : {}) },
    });
    // Codes in no container: the ones you placed by hand stay exactly there and
    // are NOT packed; the rest fall to the catch-all pile. That is what makes
    // "drop out and it stays put" and "drop onto Unassigned and it tidies in"
    // two visibly different things instead of one ambiguous state.
    const splitLoose = (list: string[]) => ({
      free: list.filter((c) => Object.hasOwn(hand, c)),
      packed: list.filter((c) => !Object.hasOwn(hand, c)),
    });

    // Piles of codes rendered as islands — shared by the derived bucket views
    // and the AI areas. `islandId` gives each pile a stable identity: row order
    // shifts as piles empty and refill, so positions must not hang off it.
    const pileNodes = (
      // `key` separates a pile's IDENTITY from its drawn name, for the groupings
      // whose labels a participant could collide with (a speaker named "Mixed")
      piles: { name: string; key?: string; list: string[]; ai?: number;
        /** the by-definition view: each chip in this pile grows a definition
            branch under it, so its cell is as tall as its definition */
        def?: (c: string) => string;
        /** compare view: the code's evidence split, for the chip tooltip */
        cover?: (c: string) => string }[],
      opts: {
        islandId: (p: { name: string; key?: string; ai?: number }) => string; movable: boolean; freeChips?: string[];
        /** positions for piles moved by hand when the view has no store slot
            (the grouping views park them in the session) */
        stored?: Record<string, { x: number; y: number }>;
      },
    ) => {
      // a defined chip's cell: as wide as chip or branch, as tall as both
      const DEF_W = 300, DEF_STEM = 12;
      // Measured by the DOM itself, not re-derived: every estimate of the
      // card's wrap (chars, then canvas greedy-wrap) disagreed with CSS by a
      // line whenever fonts, spacing, or shaping differed — and the row below
      // sat on the card's last line. So render each definition off-screen in
      // the REAL .mapDefCard class at the real width and read offsetHeight:
      // the reserved cell is the drawn card, by construction. One hidden
      // holder, one layout flush for all of them.
      const defHs = new Map<string, number>();
      {
        const withDefs = piles.filter((g) => g.def);
        if (withDefs.length) {
          const holder = document.createElement("div");
          holder.style.cssText = `position:absolute;left:-99999px;top:0;width:${DEF_W}px;font-size:${fs}px;`;
          const order: string[] = [];
          for (const g of withDefs) for (const c of g.list) {
            const d = document.createElement("div");
            d.className = "mapDefCard";
            d.textContent = g.def!(c);
            holder.appendChild(d);
            order.push(c);
          }
          document.body.appendChild(holder);
          [...holder.children].forEach((el, i) => defHs.set(order[i], (el as HTMLElement).offsetHeight));
          holder.remove();
        }
      }
      const defH = (c: string) => defHs.get(c) ?? Math.round(chipH(fs) * 1.6);
      const defDims = () => (c: string) => ({
        w: Math.max(widths.get(c)!, DEF_W),
        h: ch + DEF_STEM + defH(c),
      });
      const blocks = piles.map((g, gi) => ({
        name: g.name, key: g.key, gi, list: g.list, ai: g.ai, def: g.def, cover: g.cover,
        ...(g.def
          ? pack(g.list, Math.max(700, Math.ceil(Math.sqrt(g.list.length)) * (DEF_W + GX)), defDims())
          : pack(g.list, near(g.list))),
        // the caption reads "name · count" and carries no buttons
        cap: captionBox(fs, 1, 7, `${g.name} · ${g.list.length}`, 1, family),
      }));
      const rowW = Math.max(900, Math.sqrt(blocks.reduce((a, b) => a + (Math.max(b.w + 2 * PAD, b.cap.w) + ISLAND_GAP) * (b.h + 2 * PAD + ISLAND_GAP), 0)) * 1.4,
        ...blocks.map((b) => b.cap.w));
      const islands: IslandNodeT[] = [];
      const children: (ChipNodeT | DefCardNodeT)[] = [];
      const stored = opts.stored ?? (opts.movable && slot ? mapIslandPos[slot] : {});
      let ix = 0, iy = blocks[0]?.cap.h ?? 0, rowH = 0;
      for (const b of blocks) {
        const key = opts.islandId(b);
        const bw = b.w + 2 * PAD, bh = b.h + 2 * PAD;
        // the caption overhangs a narrow island: reserve ITS width for spacing
        const stepW = Math.max(bw, b.cap.w);
        if (ix > 0 && ix + stepW > rowW) { ix = 0; iy += rowH + ISLAND_GAP + b.cap.h; rowH = 0; }
        islands.push({
          id: key, type: "island" as const,
          position: stored[key] ?? { x: ix, y: iy }, width: bw, height: bh,
          // selectable AND draggable by its whole body: a group is a thing you
          // can grab, not a caption with a decoration under it. Its selected
          // state stays derived from its members (see syncGroupSelection), so
          // a marquee that clips two of five chips never carries the group off.
          draggable: opts.movable, selectable: opts.movable, focusable: false,
          data: { name: `${b.name} · ${b.list.length}`, gi: b.gi, pile: true, list: b.list, gkey: b.name,
            ...(b.ai !== undefined ? { ai: b.ai } : {}) },
        });
        for (const c of b.list) {
          if (b.def) {
            // the branch: not selectable, not draggable — a reading surface
            // tethered under its chip, wearing the chip's colour. Pushed
            // BEFORE the chip: siblings share a z (react-flow levels children
            // to parent+1), so paint order is array order — and the card's
            // stem pokes up through the gap to the chip, where drawn after it
            // crossed the chip's selection ring
            children.push({
              id: `def:${c}`, type: "defcard" as const, parentId: key,
              position: { x: PAD + b.pos[c].x, y: PAD + b.pos[c].y + ch + DEF_STEM },
              width: DEF_W, height: defH(c),
              selectable: false, draggable: false, focusable: false,
              data: { def: b.def(c), color: codebook[c]?.color || "#999" },
            } as DefCardNodeT);
          }
          children.push(chipNode(c, { x: PAD + b.pos[c].x, y: PAD + b.pos[c].y }, key, b.cover?.(c)));
        }
        ix += stepW + ISLAND_GAP;
        rowH = Math.max(rowH, bh);
      }
      // hand-placed unfiled codes float beside the piles at their own spots
      const free = (opts.freeChips ?? []).map((c) => chipNode(c, { x: 0, y: 0 }));
      return [...islands, ...children, ...free] as MapNode[];
    };

    // DERIVED views: piles come from counts, so there is no membership to edit
    // and nothing here moves — not the chips, not the piles.
    if (view === "pids" || view === "segs") {
      const val = (c: string) => (view === "pids" ? stats[c]?.pids ?? 0 : stats[c]?.segs ?? 0);
      const buckets: [string, (n: number) => boolean][] = view === "pids"
        ? [["1 transcript", (n) => n <= 1], ["2–4 transcripts", (n) => n <= 4], ["5+ transcripts", () => true]]
        : [["1 excerpt", (n) => n <= 1], ["2–5 excerpts", (n) => n <= 5], ["6–15 excerpts", (n) => n <= 15], ["16+ excerpts", () => true]];
      const piles = buckets.map(([name]) => ({ name, list: [] as string[] }));
      for (const c of codes) piles[buckets.findIndex(([, fits]) => fits(val(c)))].list.push(c);
      return { nodes: withSimilar(pileNodes(piles.filter((g) => g.list.length > 0), {
        islandId: (p) => `bucket:${p.name}`, movable: true,
        stored: remembered.bucketPos[view] ?? {},
      })) };
    }

    // BY DEFINITION: the map as a worklist for Draft definitions
    if (view === "defs") {
      const defOf = (c: string) => (codebook[c]?.def ?? "").trim();
      const has = (c: string) => defOf(c).length > 0;
      // defined codes carry their definition on the chip — the view's point is
      // reading the book, not just counting the gap
      const piles = [
        { name: "Defined", list: codes.filter(has), def: defOf },
        { name: "Undefined", list: codes.filter((c) => !has(c)) },
      ];
      return { nodes: withSimilar(pileNodes(piles.filter((g) => g.list.length > 0), {
        islandId: (p) => `bucket:${p.name}`, movable: true,
        stored: remembered.bucketPos[view] ?? {},
      })) };
    }

    // BY SPEAKER: whose voice a code lives in. The rule lives in
    // speakerBuckets.ts so the majority boundary is testable without a canvas.
    // BY COMPARISON: where a code's evidence comes from, across one declared
    // dimension's stretches. A code files under the value carrying MOST of its
    // accepted segments (the tooltip shows the full split); evidence outside
    // every stretch is "unmarked". No stretches yet → everything unmarked, and
    // the pile's name says how to change that.
    if (view === "compare") {
      // one coverage per ticked dimension; a code's pile is the JOINED argmax
      // values ("baseline · phase 1"), skipping dims it has no marked evidence
      // in — so a code with only a condition still files under its condition
      const covs = activeDims.map((d) => ({ d, cov: coverageOf(segments, stretches, d) }));
      // argmax over LABELLED values only: a code with 10 unmarked segments and
      // 3 baseline ones has condition evidence, and must not file identically
      // to a code with none — unmarked bulk never outvotes a label (the
      // tooltip still shows the full split, unmarked included)
      const argmax = (m: Map<string, number> | undefined) => {
        if (!m) return "";
        let best = "", n = -1;
        for (const [v, k] of m) { if (!v) continue; if (k > n || (k === n && v < best)) { best = v; n = k; } }
        return best;
      };
      const partsOf = (c: string) => covs.map(({ cov }) => argmax(cov.get(c))).filter(Boolean);
      const tipOf = (c: string) => {
        const bits = covs.map(({ d, cov }) => {
          const m = cov.get(c);
          if (!m) return null;
          return `${d}: ` + [...m.entries()].sort((a, b) => b[1] - a[1])
            .map(([v, k]) => `${v || "unmarked"} ${k}`).join(" · ");
        }).filter(Boolean);
        return bits.length ? bits.join("\n") : "no accepted evidence";
      };
      const byLabel = new Map<string, string[]>();
      for (const c of codes) {
        const label = partsOf(c).join(" · ");
        const arr = byLabel.get(label) ?? [];
        arr.push(c);
        byLabel.set(label, arr);
      }
      const piles = [...byLabel.entries()]
        .sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)))
        .map(([v, list]) => ({
          name: v || (stretches.length ? "No section" : "No section. To add one, select lines in a transcript and right-click."),
          key: `${activeDims.join("+")}:${v || "\u0000unmarked"}`, list, cover: tipOf,
        }));
      return { nodes: withSimilar(pileNodes(piles, {
        islandId: (p) => `bucket:${p.key ?? p.name}`, movable: true,
        stored: remembered.bucketPos[view] ?? {},
      })) };
    }

    if (view === "speaker") {
      const piles = speakerBuckets(codes, segments, transcripts);
      return { nodes: withSimilar(pileNodes(
        piles.map((p) => ({ name: p.label, key: p.key, list: p.codes })), {
          islandId: (p) => `bucket:${p.key ?? p.name}`, movable: true,
          stored: remembered.bucketPos[view] ?? {},
        })) };
    }

    // AI AREAS: real project data, so a drop files the code. `ai` is the index
    // of the pile in the stored areas (-1 = the Unassigned parking lot), which
    // survives the filtering of empty ones — row order does not.
    if (view === "areas") {
      const grouped = new Set(topicGroups.flatMap((g) => g.codes));
      const piles = topicGroups
        .map((g, ai) => ({ name: g.name, list: g.codes.filter(inBook), ai }))
        .filter((g) => g.list.length > 0);
      // codes the areas have never seen — added, or renamed since the run —
      // collect here rather than vanishing: file them by hand, or re-run
      const { free, packed } = splitLoose(codes.filter((c) => !grouped.has(c)));
      if (packed.length) piles.push({ name: "Unassigned", list: packed, ai: -1 });
      return { nodes: withSimilar(pileNodes(piles, {
        // the derived catch-all gets a RESERVED id: a stored area the
        // researcher happens to name "Unassigned" must not collide with it —
        // two nodes sharing an id file drops against the wrong `ai`
        islandId: (p) => (p.ai === -1 ? "area:\u0000unassigned" : `area:${p.name}`),
        movable: true, freeChips: free,
      })) };
    }

    if (view === "reconcile") {
      const live = clusters
        .map((c, ci) => ({ ...c, ci, codes: c.codes.filter(inBook) }))
        .filter((c) => c.codes.length >= 2);
      const clustered = new Set(live.flatMap((c) => c.codes));
      const singles = codes.filter((c) => !clustered.has(c));

      const haloNodes: HaloNodeT[] = [];
      const chipNodes: ChipNodeT[] = [];
      const extraNodes: CardNodeT[] = [];
      // capsule blocks: square-ish packed members + halo padding
      const blocks = live.map((c) => {
        const totalW = c.codes.reduce((a, x) => a + widths.get(x)! + GX, 0);
        const packed = pack(c.codes, Math.max(widths.get(c.codes[0])! + GX, Math.sqrt(totalW * (ch + GY)) * 1.15));
        // reserve room for the unfolded card below (reasoning + glimpse +
        // actions), so neighbors never sit under it
        const cardW = Math.max(280, Math.min(420, (packed.w + 2 * HALO_PAD) - 24));
        const open = c.cid !== undefined && openCards.has(c.cid);
        const gen = c.cid !== undefined && genNote?.cid === c.cid && genNote.ask === "describe";
        const showGlimpse = gen || !!c.desc;
        const lines = (text: string, width: number) =>
          text ? Math.ceil(text.length * (fs * 0.52) / width) : 0;
        // the glimpse sits in its own inset block (margins + padding + rule)
        // under an "AI glimpse" header, so it neither shares the rationale's
        // width nor comes free — and while it generates, the pulse line stands
        // in for text that isn't there yet
        // Card height is measured but NOT reserved: unfolding a card used to
        // grow its row, which re-wrapped the packing and slid every halo after
        // it to a new place — you opened one thing and the map moved under
        // you. The card now floats over whatever is beneath it (it is a
        // transient detail, and it is the thing you are looking at), so
        // opening and folding never disturb a single position.
        const ratLines = open ? Math.max(1, lines(c.rationale ?? "", cardW - 24)) : 0;
        const glimpseLines = open && showGlimpse
          ? Math.max(1, lines(gen ? "" : c.desc ?? "", cardW - 41)) : 0;
        void ratLines; void glimpseLines;
        const cardH = 0;
        // the halo caption carries the name plus tag, count and fold arrow —
        // and CSS clips it at max(200%, 30ch), so reserving its full measured
        // width would just waste space on a long merged name
        const capFull = captionBox(fs, 1, 4.5, c.newName ?? c.survivor, c.newName ? 9 : 4, family);
        const blockW = packed.w + 2 * HALO_PAD;
        const cap = { ...capFull, w: Math.min(capFull.w, Math.max(2 * blockW, 30 * 0.5 * captionFs(fs, 1, 4.5))) };
        return { c, packed, w: packed.w + 2 * HALO_PAD, h: packed.h + 2 * HALO_PAD, cardH, cap };
      });
      const rowW = Math.max(1000, Math.sqrt(blocks.reduce((a, b) => a + (Math.max(b.w, b.cap.w) + HALO_GAP) * (b.h + b.cardH + b.cap.h + HALO_GAP), 0)) * 1.5);
      let x = 0, y = 40 + (blocks[0]?.cap.h ?? 0), rowH = 0;
      for (const b of blocks) {
        // the halo caption is centered on the capsule and can overhang both
        // sides — space by whichever is wider
        const stepW = Math.max(b.w, b.cap.w);
        if (x > 0 && x + stepW > rowW) { x = 0; y += rowH + HALO_GAP + b.cap.h; rowH = 0; }
        // keyed by the cluster's own id, never its index: accepting the third
        // proposal must not hand the fourth capsule the third's parking spot
        const key = `halo:${b.c.cid ?? `i${b.c.ci}`}`;
        haloNodes.push({
          id: key, type: "halo" as const,
          // the halo caption is CENTERED on the capsule (unlike an island's,
          // which is left-aligned), so a name wider than its capsule bleeds
          // backwards too — offset the capsule by half the overhang and both
          // gaps come out at exactly HALO_GAP
          position: mapIslandPos.reconcile[key] ?? { x: x + Math.max(0, (b.cap.w - b.w) / 2), y },
          width: b.w, height: b.h,
          // NOT pointer-selectable: a group counts as selected when every one
          // of its codes is (see the derivation effect), so brushing a capsule
          // with the marquee picks the codes you touched, not the whole group
          draggable: true, selectable: true, focusable: false,
          data: {
            name: b.c.newName ?? b.c.survivor, renamed: !!b.c.newName,
            // norm(), not exact equality: acceptance resolves the target with
            // norm(), so a case/whitespace variant of an outside code IS a
            // silent three-way merge and must show "joins existing"
            joins: !!b.c.newName && Object.keys(codebook).some((k) =>
              norm(k) === norm(b.c.newName!) && !b.c.codes.some((m) => norm(m) === norm(k))),
            ci: b.c.ci, count: b.c.codes.length, open: b.c.cid !== undefined && openCards.has(b.c.cid),
            // a proposal from before provenance was recorded says nothing
            // rather than claiming to be yours
            source: b.c.source,
          },
        });
        for (const m of b.c.codes)
          chipNodes.push(chipNode(m, { x: HALO_PAD + b.packed.pos[m].x, y: HALO_PAD + b.packed.pos[m].y }, key));
        // the unfolded card hangs below its halo on a stem — reasoning, the
        // AI glimpse (or its loading pulse), and the verdict, all foldable
        if (b.c.cid !== undefined && openCards.has(b.c.cid)) {
          extraNodes.push({
            id: `card:${b.c.ci}`, type: "card" as const,
            position: { x: 12, y: b.h + 22 }, parentId: key,
            draggable: false, selectable: false, focusable: false,
            zIndex: 15, // it floats over the field below instead of pushing it
            // floor matches .mapCardNode's min-width:400px, so RF's box for
            // the node is the box the card actually paints
            width: Math.max(400, Math.min(420, b.w - 24)),
            data: { ci: b.c.ci, gen: b.c.cid !== undefined && genNote?.cid === b.c.cid ? genNote.ask : undefined,
              ...(b.c.codes.length === 2
                ? { co: pairOf(cooc, b.c.codes[0], b.c.codes[1])?.count } : {}) },
          });
        }
        x += stepW + HALO_GAP;
        rowH = Math.max(rowH, b.h + b.cardH);
      }
      // the untouched field below the halos
      const flat = pack(singles, near(singles));
      const offY = blocks.length ? y + rowH + HALO_GAP : 0;
      for (const c of singles)
        chipNodes.push(chipNode(c, { x: flat.pos[c].x, y: offY + flat.pos[c].y }));
      return { nodes: withSimilar([...haloNodes, ...chipNodes, ...extraNodes] as MapNode[]) };
    }

    // THEMES
    const groups = codeGroups
      .map((g, gi) => ({ ...g, gi, codes: g.codes.filter(inBook) }))
      .filter((g) => g.codes.length > 0);
    const grouped = new Set(groups.flatMap((g) => g.codes));
    // same parking-lot rule as the areas view: hand-placed ungrouped codes keep
    // their spot, the rest gather in the catch-all island
    const { free: looseFree, packed: loosePacked } = splitLoose(codes.filter((c) => !grouped.has(c)));

    if (groups.length === 0) {
      const flat = pack(codes, near(codes));
      return { nodes: withSimilar(codes.map((c) => chipNode(c, flat.pos[c])) as MapNode[]) };
    }
    const blocks = [...groups.map((g) => ({ name: g.name, gi: g.gi, list: g.codes })),
      ...(loosePacked.length ? [{ name: "Ungrouped", gi: -1, list: loosePacked }] : [])]
      .map((b) => ({ ...b, ...pack(b.list, near(b.list)),
        // name plus the dissolve button; editable captions can also grow
        cap: captionBox(fs, 1, 7, b.name, 2, family) }));
    const totalW = blocks.reduce((a, b) => a + Math.max(b.w + 2 * PAD, b.cap.w) + ISLAND_GAP, 0);
    const rowW = Math.max(900, Math.sqrt(totalW * (blocks[0] ? blocks[0].h + 160 : 1)) * 1.6, ...blocks.map((b) => Math.max(b.w + 2 * PAD, b.cap.w)));
    const islands: IslandNodeT[] = [];
    const children: ChipNodeT[] = [];
    let ix = 0, iy = blocks[0]?.cap.h ?? 0, rowH = 0;
    for (const b of blocks) {
      const key = b.gi === -1 ? LOOSE : `island:${b.gi}`;
      const bw = b.w + 2 * PAD, bh = b.h + 2 * PAD;
      const stepW = Math.max(bw, b.cap.w);
      if (ix > 0 && ix + stepW > rowW) { ix = 0; iy += rowH + ISLAND_GAP + b.cap.h; rowH = 0; }
      islands.push({
        id: key,
        type: "island" as const,
        position: mapIslandPos.themes[key] ?? { x: ix, y: iy },
        width: bw, height: bh,
        draggable: true, selectable: true, focusable: false,
        data: { name: b.name, gi: b.gi },
      });
      for (const c of b.list) children.push(chipNode(c, { x: PAD + b.pos[c].x, y: PAD + b.pos[c].y }, key));
      ix += stepW + ISLAND_GAP;
      rowH = Math.max(rowH, bh);
    }
    for (const c of looseFree) children.push(chipNode(c, { x: 0, y: 0 }));
    // parents strictly before children (RF sub-flow requirement)
    return { nodes: withSimilar([...islands, ...children] as MapNode[]) };
    // `spec.take` left out deliberately: this memo re-packs every chip and halo
    // on the map, and the effect at the bottom of this file excludes
    // similar.ticked for the same reason — ticking one checkbox must not
    // re-layout a 178-code map. NOT audited beyond that; see FUTURE.md.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codes, codebook, stats, cooc, codeGroups, plan, clusters, view, slot, mapPositions, mapIslandPos, openCards, genNote, segments, transcripts, topicGroups, similar, simTokens, bucketRev, stretches, activeDims]);
  const build = useCallback(() => layout.nodes, [layout]);

  const canvasRef = useRef<HTMLDivElement>(null);
  // The map's inline AI asks (describe a group, argue against a merge, where do
  // these belong, name an area) confirm in a small popover that unmounts the
  // moment you answer it, and their answers land seconds later — both used to
  // leave the keyboard on <body>. This puts it back on what the ask was ABOUT:
  // the `first` selector when it matches (the note a run lands in), else the
  // first of `ids` that has a node (the capsule asked about, the chips that
  // were selected), else the selection, else the canvas. Only when focus is
  // lost, so an answer landing never pulls someone who has moved on. A few
  // frames of retry, because a view switch renders the nodes late.
  // where focusMapSoon last put the keyboard: a failed run may take focus
  // from there (Send left it there), never from a control the researcher moved to
  const mapLanded = useRef<Element | null>(null);
  const focusMapSoon = useCallback((ids: string[] = [], first?: string) => {
    let tries = 0;
    // a chip is focusable itself; a capsule or area only through its caption
    const into = (n: HTMLElement | null | undefined) =>
      n && (n.tabIndex >= 0 ? n : n.querySelector<HTMLElement>("[tabindex='0'], button:not([disabled])"));
    const go = () => {
      const a = document.activeElement;
      if (a && a !== document.body && a.isConnected) return;
      const canvas = canvasRef.current;
      const hit = (first ? canvas?.querySelector<HTMLElement>(first) : null)
        ?? ids.map((id) => into(canvas?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`)))
          .find(Boolean);
      if (!hit && ids.length && tries++ < 12) { requestAnimationFrame(go); return; }
      const to = hit ?? into(canvas?.querySelector<HTMLElement>(".react-flow__node.selected")) ?? canvas;
      to?.focus();
      mapLanded.current = to ?? null;
    };
    requestAnimationFrame(go);
  }, []);
  // The similar-codes panel takes the pressed button with it, whichever one
  // closed it: back to the code it was opened from (a no-op when the focus is
  // somewhere already, as when Find opens over it).
  const simFrom = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!similar && simFrom.current) {
      // React Flow drops the panel a frame late: let go of its button now
      const a = document.activeElement;
      if (a instanceof HTMLElement && a.closest(".react-flow__node-similar")) a.blur();
      focusMapSoon([simFrom.current]);
    }
    simFrom.current = similar?.source;
  }, [similar, focusMapSoon]);
  // ── Find on the map ────────────────────────────────────────────────────
  // The map is the one view where "where is that code?" has no answer without
  // panning around hunting for it. Same contract as the transcript's search
  // (Ctrl+F, Enter steps, Esc closes), and the same reason Figma's works: it
  // MOVES you — every hit is a camera trip, not a row in a list you then have
  // to find by eye.
  const [find, setFind] = useState<{ q: string; i: number } | null>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => {
    const q = find?.q.trim().toLowerCase();
    if (!q) return [] as string[];
    // reading order — top row first, left to right. Chips inside a container
    // carry positions relative to it, so absolute coordinates are accumulated
    // in one pass (parents are emitted strictly before their children).
    const abs = new Map<string, { x: number; y: number }>();
    const found: { id: string; x: number; y: number }[] = [];
    for (const n of layout.nodes) {
      const p = n.parentId ? abs.get(n.parentId) : undefined;
      const at = { x: (p?.x ?? 0) + n.position.x, y: (p?.y ?? 0) + n.position.y };
      abs.set(n.id, at);
      if (labelOf(n).toLowerCase().includes(q)) found.push({ id: n.id, ...at });
    }
    // banded by row before x: two chips a pixel apart in height are on the
    // same row to the eye, and raw y-sorting would zigzag between them
    found.sort((a, b) => Math.round(a.y / 24) - Math.round(b.y / 24) || a.x - b.x);
    return found.map((f) => f.id);
  }, [layout, find?.q]);
  // the hit list changes under a live query (typing, or a merge landing) —
  // never leave the cursor past its end
  const at = hits.length ? Math.min(find?.i ?? 0, hits.length - 1) : 0;
  const stepFind = (d: number) =>
    setFind((f) => (f && hits.length ? { ...f, i: (at + d + hits.length) % hits.length } : f));
  // Fly to the current hit — and only when the DESTINATION changes (new query
  // text, or a step). `hits` gets a fresh identity every time `layout`
  // recomputes (a card opening, a chip dropped, an AI result landing), and a
  // flight on mere identity yanked the camera back to the hit mid-gesture.
  // The trip is deferred one frame: a rebuild landing in the same flush (the
  // rfSetNodes effect below) has then committed, so fitView is never aimed at
  // a node id React Flow does not hold yet — that trip was a silent no-op.
  // (The marks themselves are FindMarks' job, rendered with the strip below.)
  const flown = useRef("");
  // the zoom the researcher chose (see the flight below); a flight of OURS
  // ending must not be mistaken for them choosing a new one. A timestamp, not
  // a boolean: rapid steps overlap flights, and d3 fires no end event for the
  // interrupted one — a flag would come out of step and stay wrong, where a
  // stale deadline heals itself the moment the last flight lands.
  const findWantZoom = useRef<number | null>(null);
  const findFlightUntil = useRef(0);
  useEffect(() => {
    const cur = hits[at];
    const trip = cur ? (find?.q.trim() ?? "") + "\u0000" + cur : ""; // NUL: never in a code name
    if (trip === flown.current) return;
    flown.current = trip;
    if (!cur) return;
    requestAnimationFrame(() => {
      if (flown.current !== trip) return; // superseded while the frame waited
      // The researcher's zoom is theirs: they set it because that is the size
      // they can read at, and a trip that zooms out and back in on every step
      // (fitView's smooth flight) made stepping matches feel like turbulence.
      // So: ONE motion, straight to the hit, at their zoom — unless the hit
      // does not fit at that zoom (a wide island), in which case zoom out
      // exactly enough to hold it, and the next fitting hit is back at theirs.
      const inner = getInternalNode(cur);
      const el = canvasRef.current;
      if (!inner || !el) return;
      const { x, y } = inner.internals.positionAbsolute;
      const w = inner.measured?.width ?? inner.width ?? 0;
      const h = inner.measured?.height ?? inner.height ?? 0;
      const vw = el.clientWidth, vh = el.clientHeight;
      // THEIR zoom, not the current one: a previous hop that had to zoom out
      // for a wide island must not become the new normal — the next hit that
      // fits at the zoom the researcher chose goes back to it. The ref is
      // cleared whenever they zoom by hand (onMoveEnd), so "their zoom" is
      // always the last one they actually set.
      const z0 = findWantZoom.current ?? getZoom();
      findWantZoom.current = z0;
      const zFit = Math.min((vw * 0.85) / Math.max(w, 1), (vh * 0.85) / Math.max(h, 1));
      const z = Math.max(0.1, Math.min(z0, zFit)); // never zoom IN uninvited
      // reduced motion: the CSS kill-switch cannot reach a d3 transition, so
      // the trip itself asks — an instant cut says the same thing motionless
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      findFlightUntil.current = performance.now() + (still ? 0 : 320) + 120;
      void setViewport(
        { x: vw / 2 - (x + w / 2) * z, y: vh / 2 - (y + h / 2) * z, zoom: z },
        { duration: still ? 0 : 320, interpolate: "linear" });
    });
  }, [hits, at, find?.q, getInternalNode, setViewport, getZoom]);
  const closeFind = useCallback(() => {
    findWantZoom.current = null;
    setFind(null); // FindMarks unmounts with the strip and sweeps its marks
    canvasRef.current?.focus();
  }, []);
  // Ctrl+F, from anywhere on the map. App's handler owns it on a transcript
  // and steps aside here (it checks the active tab), so this is the only
  // listener that answers — and it must, or the browser's own find opens over
  // a canvas whose text it cannot see.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || (e.key !== "f" && e.key !== "F")) return;
      // A dialog on top owns the keyboard, and a find strip opening BEHIND one
      // breaks its focus trap — the researcher would be typing into something
      // they cannot see. The modal is theirs to close first. (.mapFind is in
      // that list too, so this is also what makes a second Ctrl+F a no-op
      // rather than a re-select of a field that is already focused.)
      if (document.querySelector(".about-backdrop, .modal-backdrop, [role=dialog], .palette-backdrop")) return;
      e.preventDefault();
      setHelpOpen(false); setLayoutMenu(null); setMapSetMenu(null); setCompareMenu(null);
      // and the canvas popovers: their Escape listener runs in the capture
      // phase, so leaving one open would make the first Escape close IT and
      // the find strip need a second one
      setMenu(null); setConfirmAi(null); setConfirmRelayout(null); setConfirmFocus(null); setConfirmArea(null);
      setSimilar(null);
      setFind((f) => f ?? { q: "", i: 0 });
      findRef.current?.select();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  useEffect(() => { if (find) findRef.current?.focus(); }, [find !== null]);  // eslint-disable-line react-hooks/exhaustive-deps

  // built once per mount; RF owns the array from here (uncontrolled). When the
  // codebook changes under the map (a merge, a rename, new codes), rebuild —
  // dragged chips keep their place via remembered.positions.
  const [initialNodes] = useState(build);
  // which view's nodes React Flow actually holds RIGHT NOW. getNodes() after a
  // view switch returns the PREVIOUS layout until this effect lands, and a
  // stale-but-non-empty node set sailed straight through every settle loop —
  // wrong pile counts announced, cameras framing a layout that no longer exists
  const committedView = useRef(view);
  useEffect(() => { rfSetNodes(build()); committedView.current = view; }, [build, rfSetNodes, view]);

  // plan strip verdicts (renames and rejects only — merges are halos). One
  // earcon per GESTURE: "Accept all" silences the per-item marks and plays a
  // single confirmation, else N simultaneous envelopes stack into clipping.
  // `undoable` false: the caller pushed ONE entry for the batch (acceptAll)
  // Returns the name that was already taken when a rename had to be skipped.
  const applyAction = (a: CodeAction, sound = true, undoable = true): string | undefined => {
    const st = useStore.getState();
    const taken = renameTaken(Object.keys(st.codebook), a);
    if (taken) {
      // off the plan by its own code only: dropping `taken` too would take the
      // existing code's own proposals with it. Logged like a skip (skipAction),
      // and its own undo step like one: without it, Ctrl+Z after the skip also
      // took back whatever gesture came before.
      if (undoable) st.pushUndo();
      useStore.setState({ codePlan: dropAction(st.codePlan, a.code) });
      st.logDecision({
        kind: "dismiss", codes: [a.code], source: a.source ?? "you",
        ...(a.model ? { model: a.model } : {}),
        why: `A suggested rename to “${a.newName}”, skipped: “${taken}” already exists`,
      });
      if (sound) { skipped([taken]); earcon.skip(); }
      return taken;
    }
    // the change FIRST — renameCode/rejectCode push the gesture's ONE undo
    // entry, with the plan row still in the snapshot, so Ctrl+Z brings the
    // rename back AND puts its row back on the plan. Then the row leaves
    // silently (setState, not setCodePlan — no second undo entry). A rename
    // rewrote the remaining entries to the new name, so drop both spellings;
    // dropAction keys by code, which survives the object churn.
    // already done by hand (A → X typed while the row waited, which rewrote it
    // to X → X): renameCode changes nothing and pushes nothing, so the row's
    // leaving needs its own step or Ctrl+Z takes the gesture before it
    if (undoable && a.action === "rename" && a.newName!.trim() === a.code) st.pushUndo();
    if (a.action === "rename") st.renameCode(a.code, a.newName!, a.rationale, a.source, a.model, undoable);
    else if (a.action === "remove") st.rejectCode(a.code, a.rationale, a.source, a.model, undoable);
    useStore.setState({
      codePlan: dropAction(dropAction(useStore.getState().codePlan, a.code), a.newName ?? a.code),
    });
    if (sound) (a.action === "remove" ? earcon.reject : earcon.accept)();
    return undefined;
  };
  // shown AND spoken: the row leaves the plan, and a silent vanish reads as done
  // (the run strip at the top belongs to AI runs, so this has its own note)
  const [skipNote, setSkipNote] = useState<string | null>(null);
  const skipped = (names: string[], speak = true) => {
    const text = names.map((n) => `Rename skipped: “${n}” already exists`).join(". ");
    setSkipNote(text);
    if (speak) announce(text);
    return text;
  };
  // D8: "Accept all" takes the renames only — a row that rejects a code's
  // accepted excerpts is always decided one at a time, so the old confirm
  // that asked about those rows (bug 8: it never re-checked) is gone
  const acceptAllRef = useRef<HTMLButtonElement>(null);
  const acceptAll = (rows: CodeAction[]) => {
    if (!rows.length) return;
    // ONE history entry for the gesture, taken with every row still on the plan
    useStore.getState().pushUndo();
    const taken = rows.flatMap((a) => applyAction(a, false, false) ?? []);
    earcon.accept();
    const left = useStore.getState().codePlan.length;
    const done = rows.length - taken.length;
    // one announcement: a second, queued politely, would cancel the first
    announce(`${done} rename${done === 1 ? "" : "s"} applied`
      + (taken.length ? `. ${skipped(taken, false)}` : "")
      + (left ? `. ${left} left to decide one by one` : ""));
    keepPlanFocus();
  };
  // a verdict unmounts its row (or the whole plan, with the last one): keep
  // the keyboard in the plan. One row's verdict goes to the row now in its
  // place (the same action when it has one), never to the bulk button, where a
  // second Enter would apply every rename; when the plan closes, the map's
  // view menu. Rows are keyed by index, so the neighbour is found after render.
  const keepPlanFocus = (from?: HTMLElement) => {
    const row = from?.closest(".mapPlanRow");
    const i = row ? [...document.querySelectorAll(".mapPlanRow")].indexOf(row) : -1;
    const label = from?.textContent;
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const rows = [...document.querySelectorAll<HTMLElement>(".mapPlanRow")];
      const near = i >= 0 ? rows[i] ?? rows[i - 1] : undefined;
      const btns = [...(near?.querySelectorAll<HTMLElement>("button") ?? [])];
      (btns.find((b) => b.textContent === label) ?? btns[0]
        ?? acceptAllRef.current ?? document.querySelector<HTMLElement>(".mapPlanRow button, .mapPlanHead button")
        ?? document.querySelector<HTMLElement>('[aria-label="Choose a map view"]'))?.focus();
    });
  };
  const skipAction = (a: CodeAction) => {
    setPlan((ps) => dropAction(ps, a.code));
    // the noes are part of the record too (see dismissCluster)
    useStore.getState().logDecision({
      kind: "dismiss", codes: [a.code], source: a.source ?? "you",
      ...(a.model ? { model: a.model } : {}),
      why: a.rationale || `A suggested ${a.action}, rejected`,
      ...(a.action !== "merge" ? { action: a.action, ...(a.newName ? { newName: a.newName } : {}) } : {}),
    });
    earcon.skip();
  };

  // "describe this group": one-line confirm, default model, result lands on
  // the note node; the note's pulse IS the progress indicator
  const glimpseInputs = useCallback((ci: number): MergeCodeInput[] => {
    const st = useStore.getState();
    const member = new Set(st.codeClusters[ci]?.codes ?? []);
    const byCode = new Map<string, string[]>();
    for (const seg of st.segments) {
      if (seg.status !== "accepted" || !member.has(seg.code) || !st.transcripts[seg.pid]) continue;
      const arr = byCode.get(seg.code) ?? [];
      if (arr.length >= 4) continue;
      const ex = segExcerpt(seg, linesOf(st.transcripts, st.ui.lang, seg.pid)).excerpt;
      if (ex) { arr.push(ex); byCode.set(seg.code, arr); }
    }
    return [...member].map((name) => ({
      name, def: st.codebook[name]?.def ?? "", excerpts: byCode.get(name) ?? [],
    }));
  }, []);
  // the capsule under an open describe/argue gate went, or changed, while it
  // was open: what was on screen is no longer what Send would send
  const gateGone = !!confirmAi && gateIndex(clusters, confirmAi) < 0;
  useEffect(() => {
    if (!gateGone) return;
    setConfirmAi(null);
    announce("The group changed, so nothing was sent. Try again from its menu.", { assertive: true });
    focusMapSoon();
  }, [gateGone, focusMapSoon]);
  // A card's note: the same payload, two questions (what the group means, the
  // case against merging it). It lands on the card by the capsule's id, outside
  // undo (setClusterNote), and only if the capsule still stands: a description
  // of a proposal settled mid-flight has nowhere honest to land.
  const startCardNote = useCallback((ci: number, ask: "describe" | "against", model: string) => {
    const st = useStore.getState();
    const cid = st.codeClusters[ci]?.cid;
    if (cid === undefined) return;
    const against = ask === "against";
    const red = redactor(st.ai.redactTerms);
    const inputs = glimpseInputs(ci);
    // the membership that was SENT: a code dropped into the capsule mid-flight
    // was never described, and must read stale
    const sent = inputs.map((x) => x.name);
    const ciNow = () => useStore.getState().codeClusters.findIndex((c) => c.cid === cid);
    const spec: RunSpec = {
      requests: 1,
      fingerprint: () => { const i = ciNow(); return i < 0 ? "" : JSON.stringify([model, glimpseInputs(i), useStore.getState().ai.redactTerms]); },
      // the note streams into the card: open it so the pulse shows
      onAttempt: () => { if (ciNow() >= 0) { setOpenCards((old) => new Set(old).add(cid)); setGenNote({ cid, ask }); } },
      call: () => ({ model, task: against ? "against" : "glimpse", pid: "(codebook)",
        lines: inputs.length, redactions: countRed(inputs, red) }),
      send: async (_i, { signal }) => {
        const key = runKey();
        if (!key) throw Object.assign(new AiError("Add your OpenAI key in Settings → AI first."), { notSent: true });
        const at = new Date().toISOString();
        const r = against
          ? await argueAgainst({ key, model, codes: inputs, redaction: red, signal })
          : await glimpseCluster({ key, model, codes: inputs, redaction: red, signal });
        if (signal.aborted) return { got: {}, usage: r.usage };
        const s2 = useStore.getState();
        if (!s2.codeClusters.some((c) => c.cid === cid)) {
          patchJob({ done: "You decided this merge before the answer arrived, so the answer was dropped." });
          return { got: { skipped: 1 }, usage: r.usage };
        }
        if ("against" in r) {
          s2.setClusterNote(cid, { against: r.against, againstWeak: r.weak, againstCodes: sent, againstModel: model, againstAt: at });
          patchJob({ done: r.weak ? "The AI found no real case against this merge." : "Added to the merge card.",
            focus: haloIdOf(cid), card: cid });
        } else {
          s2.setClusterNote(cid, { desc: r.glimpse, descCodes: sent, descModel: model, descAt: at });
          patchJob({ done: "Added to the group's card.", focus: haloIdOf(cid), card: cid });
        }
        return { got: { landed: 1 }, usage: r.usage };
      },
    };
    startMapJob({ name: against ? "Argue against this merge" : "Describe this group",
      progress: against ? "Arguing against this merge…" : "Describing this group…", spec });
  }, [glimpseInputs, startMapJob, patchJob]);

  // where each code currently lives, so a match can say "in <group>" and stay
  // unticked until the researcher deliberately takes it
  const homeOf = useCallback((code: string): string | null => {
    const st = useStore.getState();
    const cl = st.codeClusters.find((c) => c.codes.includes(code));
    if (cl) return `merge: ${cl.newName ?? cl.survivor}`;
    const g = st.codeGroups.find((x) => x.codes.includes(code));
    return g ? g.name : null;
  }, []);
  const openSimilar = useCallback((source: string) => {
    const st = useStore.getState();
    const book = liveCodes(st.codebook).map((name) => ({ name, def: st.codebook[name]?.def ?? "" }));
    const rows = findSimilar(source, book).map((m) => ({ ...m }));
    // companions come back norm'd; the panel speaks display names
    const display = new Map(book.map((x) => [norm(x.name), x.name]));
    const companions = companionsOf(cooccurrence(st.segments), source)
      .flatMap((c) => { const d = display.get(c.name); return d ? [{ ...c, name: d }] : []; });
    setSimilar({
      source, rows, companions, ai: "idle",
      // codes already filed stay unticked: taking one is a deliberate act
      ticked: new Set(rows.filter((m) => !homeOf(m.name)).map((m) => m.name)),
    });
    announce(rows.length
      ? `${rows.length} code${rows.length === 1 ? "" : "s"} with a name similar to ${source}`
      : `No similar names for ${source}. AI can look for similar meanings.`);
  }, [homeOf]);
  // The paid second look is protected by the same full disclosure gate as the
  // other AI assists. Its result still lands in the tethered map panel, where
  // the researcher decides what (if anything) to do with it.
  const openSimilarAi = useCallback(() => {
    if (similarRequest) setSimilarGate(similarRequest);
  }, [similarRequest]);
  const landSimilarAi = useCallback((source: string, matches: SemanticMatch[], cost: number) => {
    setSimilar((s) => {
      if (!s || s.source !== source) return s;
      // the AI's list leads; a local-only match keeps its place below
      const seen = new Set(matches.map((m) => m.name));
      const merged = [
        ...matches.map((m) => ({ name: m.name, score: m.band === "very" ? 0.95 : 0.6, why: m.why, band: m.band })),
        ...s.rows.filter((r) => !seen.has(r.name)),
      ];
      const ticked = new Set(s.ticked);
      for (const m of matches) if (m.band === "very" && !homeOf(m.name)) ticked.add(m.name);
      return { ...s, rows: merged, ticked, ai: "done", cost };
    });
  }, [homeOf]);
  // acting on the ticked rows: the source code always rides along, and any
  // code taken from another group or merge leaves it (one entry, undoable)
  const takeSimilar = useCallback((mode: "merge" | "group" | "area") => {
    const cur = similar;
    if (!cur) return;
    const st = useStore.getState();
    // The panel is a snapshot: a code can be renamed, merged, deleted or set
    // aside while it is open — from the map's own menu, a keystroke away — and
    // acting on a name that is no longer in the book writes a cluster or a group
    // around something that does not exist. Checked against the book as it is
    // NOW, not as it was when the search ran.
    const live = new Set(liveCodes(st.codebook));
    const picked = [...cur.ticked].filter((c) => live.has(c));
    if (!picked.length || !live.has(cur.source)) return;
    const members = [cur.source, ...picked];
    if (mode === "merge") {
      const clusters = st.codeClusters
        .map((c) => ({ ...c, codes: c.codes.filter((x) => !members.includes(x)) }))
        .filter((c) => c.codes.length >= 2);
      const next = [...clusters, {
        survivor: bestSurvivor(st, members), codes: members,
        rationale: `Found by searching for codes similar to “${cur.source}”.`,
        // the offline pass matched on wording; the AI pass that can extend the
        // list is what makes a row say "AI proposal" instead
        source: (cur.ai === "done" ? "ai" : "wording") as DecisionSource,
      }];
      st.setCodeClusters(next);
      earcon.join();
      announce(`Proposed merging ${members.length} codes into one. It is on the map.`);
      // take the researcher to the proposal, or nothing appears to have happened
      showNodes(haloIdsFor(useStore.getState().codeClusters, [next[next.length - 1]]), "reconcile", null);
    } else if (mode === "area") {
      // Areas are usually an AI pass, but a hand-made one is the same shape —
      // and the fingerprint stays as it was: this does not make the AI's areas
      // any more or less current than they already were.
      const areas = st.codeAreas
        .map((g) => ({ ...g, codes: g.codes.filter((x) => !members.includes(x)) }))
        .filter((g) => g.codes.length > 0);
      // unique like makeArea: two areas sharing a name would share a node id
      let label = cur.source;
      let n = 2;
      while (areas.some((g) => g.name === label)) label = `${cur.source} ${n++}`;
      st.setCodeAreas([...areas, { name: label, codes: members }], st.codeAreasFp);
      earcon.join();
      announce(`Area “${label}” added with ${members.length} codes. It is on the map.`);
      showNodes([`area:${label}`], "areas", null);
    } else {
      const groups = st.codeGroups
        .map((g) => ({ ...g, codes: g.codes.filter((x) => !members.includes(x)) }))
        .filter((g) => g.codes.length > 0);
      st.setCodeGroups([...groups, { name: cur.source, codes: members }]);
      earcon.join();
      announce(`Grouped ${members.length} codes as “${cur.source}”. It is on the map.`);
      // islands live in the Themes stage: land there, or the group is made and
      // the map looks unchanged
      showNodes([`island:${useStore.getState().codeGroups.length - 1}`], "themes", null);
    }
    setSimilar(null);
    // showNodes is re-made per render; listing it would re-run this on every
    // render. Not judged further — see FUTURE.md.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [similar]);

  // the focus run, inline: gather evidence, send, land the plan, and SAY what
  // came back — the old modal reported its result on a screen you had already
  // dismissed, so an empty answer looked like nothing happened
  const focusInputs = useCallback((codes: string[]) => {
    const st = useStore.getState();
    const focusSet = new Set(codes.filter((c) => Object.hasOwn(st.codebook, c)));
    const byCode = new Map<string, string[]>();
    for (const seg of st.segments) {
      if (seg.status !== "accepted" || !st.transcripts[seg.pid]) continue;
      const cap = focusSet.has(seg.code) ? 8 : 2;
      const arr = byCode.get(seg.code) ?? [];
      if (arr.length >= cap) continue;
      const ex = segExcerpt(seg, linesOf(st.transcripts, st.ui.lang, seg.pid)).excerpt;
      if (ex) { arr.push(ex); byCode.set(seg.code, arr); }
    }
    const mk = (name: string) => ({ name, def: st.codebook[name]?.def ?? "", excerpts: byCode.get(name) ?? [] });
    return {
      focus: [...focusSet].map(mk),
      context: liveCodes(st.codebook).filter((c) => !focusSet.has(c)).map(mk),
    };
  }, []);
  // The offline pass over the WHOLE book: free, keyless, and every proposal it
  // makes carries the words it matched on. Offered before the AI button
  // because it clears the half of the work that needs no judgement, and
  // because a researcher without a key gets nothing else book-wide.
  const runSweep = useCallback(() => {
    const st = useStore.getState();
    const book = liveCodes(st.codebook).map((name) => ({ name, def: st.codebook[name]?.def ?? "" }));
    const fams = sweepWording(book, {
      // codes already inside a pending capsule are left alone, and a pair you
      // turned down before is not put back in front of you
      skip: new Set(st.codeClusters.flatMap((c) => c.codes)),
      refused: refusedPairs(st.ledger),
    });
    if (!fams.length) {
      earcon.nothing();
      announce(st.codeClusters.length
        ? "No new matches."
        : "No codes have similar names.", { assertive: true });
      return;
    }
    const fresh = fams.map((f) => ({
      survivor: bestSurvivor(st, f.codes),
      codes: f.codes,
      rationale: familyReason(f),
      source: "wording" as DecisionSource,
    }));
    st.setCodeClusters([...st.codeClusters, ...fresh]);
    earcon.accept();
    const one = fams.length === 1;
    announce(`${fams.length} possible merge${one ? "" : "s"} by name. Accept or reject ${one ? "it" : "each one"}.`, { assertive: true });
    setViewOverride("reconcile");
    // take the researcher to what just appeared, or the map looks unchanged
    requestAnimationFrame(() =>
      showNodes(haloIdsFor(useStore.getState().codeClusters, fresh), "reconcile", null));
    // mount-only on purpose: this subscribes once and reads the store live.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A hand-made area: same shape as the AI's, same rule as the similar panel's
  // "file as an area" — other areas give the codes up, the fingerprint stays
  // (this makes the AI's areas no more or less current than they were).
  const makeArea = useCallback((sel: string[], name?: string, about?: string) => {
    const st = useStore.getState();
    const others = st.codeAreas
      .map((g) => ({ ...g, codes: g.codes.filter((c) => !sel.includes(c)) }))
      .filter((g) => g.codes.length > 0);
    let label = (name ?? "").trim() || "New area";
    let n = 2;
    while (others.some((g) => g.name === label)) label = `${(name ?? "").trim() || "New area"} ${n++}`;
    // the FIRST area on a blank wall stamps the current codebook: nothing
    // existed to be stale, and "" would read as stale forever. Later hand
    // edits keep the stored fp — they make the AI's areas no more or less
    // current than they were.
    const fp = st.codeAreas.length === 0
      ? Object.keys(st.codebook).sort().join("\n") : st.codeAreasFp;
    st.setCodeAreas([...others, { name: label, codes: sel, ...(about ? { rationale: about } : {}) }], fp);
    earcon.join();
    announce(`Filed ${sel.length} code${sel.length === 1 ? "" : "s"} in “${label}”${name ? "" : ". Double-click the caption to name it"}`);
    showNodes([`area:${label}`], "areas", null);
    return label;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- showNodes is declared below (stable enough; same idiom as runSweep)
  }, []);
  const startNameArea = useCallback((sel: string[], model: string) => {
    const st = useStore.getState();
    const codes = focusInputs(sel).focus;
    if (!codes.length) return;
    const red = redactor(st.ai.redactTerms);
    const spec: RunSpec = {
      requests: 1,
      fingerprint: () => JSON.stringify([model, focusInputs(sel).focus, useStore.getState().ai.redactTerms]),
      call: () => ({ model, task: "areas", pid: `(name area: ${codes.length} codes)`,
        lines: codes.length, redactions: countRed(codes, red) }),
      send: async (_i, { signal }) => {
        const key = runKey();
        if (!key) throw Object.assign(new AiError("Add your OpenAI key in Settings → AI first."), { notSent: true });
        const r = await nameArea({ key, model, codes, redaction: red, signal });
        if (signal.aborted) return { got: {}, usage: r.usage };
        // codes deleted or merged away while it read them are not filed
        const live = sel.filter((c) => Object.hasOwn(useStore.getState().codebook, c));
        if (!live.length) {
          patchJob({ done: "No area was made: those codes were removed first." });
          return { got: { skipped: 1 }, usage: r.usage };
        }
        // makeArea announces what it filed; the strip says it again on screen
        const label = makeArea(live, r.name, r.about);
        patchJob({ done: `Area “${label}” added. Ctrl+Z undoes it.`, quiet: true,
          // the new area's caption, where its name can be read and changed
          focus: [`area:${label}`, ...live] });
        return { got: { landed: 1 }, usage: r.usage };
      },
    };
    startMapJob({ name: "Name this area", progress: "Naming this area…", spec });
  }, [focusInputs, makeArea, startMapJob, patchJob]);

  const startFocus = useCallback((codes: string[], model: string) => {
    const st = useStore.getState();
    const { focus, context } = focusInputs(codes);
    if (!focus.length || !context.length) { announce("Nothing to compare these against.", { assertive: true }); return; }
    const red = redactor(st.ai.redactTerms);
    const inputs = [...focus, ...context];
    const spec: RunSpec = {
      requests: 1,
      fingerprint: () => JSON.stringify([model, focusInputs(codes), useStore.getState().ai.redactTerms]),
      call: () => ({ model, task: "reconcile", pid: wherePid(focus.length),
        lines: inputs.length, redactions: countRed(inputs, red) }),
      send: async (_i, { signal }) => {
        const key = runKey();
        if (!key) throw Object.assign(new AiError("Add your OpenAI key in Settings → AI first."), { notSent: true });
        const r = await reconcileFocus({ key, model, focus, context, redaction: red, signal });
        if (signal.aborted) return { got: {}, usage: r.usage };
        const s2 = useStore.getState();
        const merged = mergeFocusResults(s2.codeClusters, s2.codePlan, r.plan, new Set(r.reviewed),
          Object.keys(s2.codebook), refusedPairs(s2.ledger), new Set(focus.map((f) => f.name)));
        // what survived the check against the codebook as it is now; the rest
        // was about a code renamed or deleted while the request ran
        const rawC = merged.fresh.clusters.length, rawA = merged.fresh.actions.length;
        const gone = r.plan.clusters.length + r.plan.actions.length - rawC - rawA;
        // pending proposals touching these codes give way to the answer, even an
        // empty one ("fine where they are"), as they always did. The counts are
        // what the store kept: a pair you rejected is not "on the map now", nor
        // is a proposal about a code renamed or deleted while the request ran
        const hadCids = new Set(s2.codeClusters.map((c) => c.cid));
        const drop = rawC + rawA > 0 || merged.replaced > 0
          ? s2.applyReconcilePlan(merged.clusters, merged.actions, false, "ai", model) : { clusters: 0, actions: 0 };
        const nC = Math.max(0, rawC - drop.clusters - ("staleClusters" in drop ? drop.staleClusters ?? 0 : 0));
        const nA = Math.max(0, rawA - drop.actions - ("stale" in drop ? drop.stale ?? 0 : 0));
        const refusedN = drop.clusters + drop.actions;
        // the answer is often "these are fine": say so rather than leaving the
        // map looking unchanged and unexplained
        const skipped = nC + nA + refusedN === 0 && !gone && !r.plan.unusable && !r.reviewed.length;
        const verdict = nC + nA === 0 && refusedN
          ? "Nothing new. You had already rejected what the AI suggested."
          : nC + nA === 0 && gone
          ? "Nothing added: those codes changed while it ran."
          : nC + nA === 0 && r.plan.unusable
          ? "Nothing added: the AI's answer didn't match your codebook."
          : skipped
          ? `The AI skipped ${focus.length === 1 ? "this code" : "these codes"}. Try again.`
          : nC + nA === 0
          ? `No changes suggested for ${focus.length === 1 ? "this code" : r.unreviewed.length ? "the codes it reviewed" : "these codes"}.`
          : `${nC} merge${nC === 1 ? "" : "s"} and ${nA} other change${nA === 1 ? "" : "s"} to review on the map.`;
        const cleared = merged.replaced > 0
          ? ` ${merged.replaced} earlier suggestion${merged.replaced === 1 ? "" : "s"} about ${focus.length === 1 ? "it" : "them"} ${merged.replaced === 1 ? "was" : "were"} cleared.` : "";
        const missed = r.unreviewed.length && !skipped ? ` The AI skipped ${r.unreviewed.length} code${r.unreviewed.length === 1 ? "" : "s"}.` : "";
        // which nodes the run produced, so "Show" has somewhere to go: the
        // halos for fresh clusters, else the chips the actions touched
        // by new id, not by the answer's membership: D3 may have trimmed a
        // member, and the capsule that landed is the trimmed one
        const haloIds = useStore.getState().codeClusters.filter((c) => !hadCids.has(c.cid)).map((c) => `halo:${c.cid}`);
        const show = haloIds.length ? haloIds : merged.fresh.actions.map((a) => a.code);
        patchJob({
          done: verdict + cleared + (refusedN && nC + nA ? ` ${refusedN} left out: you had already rejected ${refusedN === 1 ? "it" : "them"}.` : "") + missed, focus: codes,
          ...(show.length ? {
            show,
            showLabel: haloIds.length
              ? `Show ${haloIds.length === 1 ? "the group" : `the ${haloIds.length} groups`}`
              : `Show ${show.length === 1 ? "the code" : "the codes"}`,
          } : {}),
        });
        if (nC) setViewOverride("reconcile");
        return { got: { landed: nC + nA, unusable: r.unreviewed.length + gone + (r.plan.unusable ?? 0)
          + ("stale" in drop ? drop.stale ?? 0 : 0) + ("staleClusters" in drop ? drop.staleClusters ?? 0 : 0) }, usage: r.usage };
      },
    };
    startMapJob({ name: "Where does this belong", progress: `Asking where ${focus.length === 1 ? "this code belongs" : `these ${focus.length} codes belong`}…`, spec });
  }, [focusInputs, startMapJob, patchJob]);

  // How a shortcut ended: said once, and the keyboard put somewhere real. The
  // strip keeps saying it on screen until dismissed.
  const mapEnd = mapRun.state.phase === "ended" ? mapRun.state.end : null;
  const cardGone = mapEnd?.kind === "done" && mapJob?.card !== undefined && !clusters.some((c) => c.cid === mapJob.card);
  const jobShown = !!mapJob && mapRun.state.phase !== "idle" && !cardGone;
  useEffect(() => {
    const job = jobRef.current;
    if (!mapEnd || !job) return;
    // the answer made its card taller: bring the card back into clear view (the
    // effect below, which now also runs as the note stops being written)
    if (mapEnd.kind === "done" && job.card !== undefined) {
      const ci = useStore.getState().codeClusters.findIndex((c) => c.cid === job.card);
      if (ci >= 0) cardOpened.current = { ci, note: true };
    }
    setGenNote(null);
    if (mapEnd.kind === "done") {
      if (job.done && !job.quiet) announce(job.done);
      focusMapSoon(job.focus ?? [], job.show ? ".mapFocusNote:not(.mapSkipNote) button" : undefined);
      return;
    }
    announce(mapEnd.kind === "stopped" ? `${job.name} stopped. Nothing changed.`
      : `${job.name} failed: ${mapEnd.error}`, { assertive: mapEnd.kind === "failed" });
    // to the strip's first button (Try again, else Dismiss) from where Send
    // left the keyboard on the map, or from nowhere; never from a control the
    // researcher has moved to since (Accept merge on another node, a caption
    // being renamed): an Enter meant for it would resend a paid request
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && a !== document.body && a.isConnected && a !== mapLanded.current) return;
      document.querySelector<HTMLElement>(".mapFocusNote:not(.mapSkipNote) button")?.focus();
    });
  }, [mapEnd, focusMapSoon]);

  // Take me to what the run produced. Halos only exist in the Reconcile view,
  // islands only in Themes, so switch there first and then wait for React Flow
  // to render the nodes before framing them.
  // `say`: what to announce once the camera has landed. The three take-paths
  // already say what they DID ("Filed 3 codes in a new area…"), and a second
  // message a beat later just overwrites the first in the live region — so
  // they pass null and keep their own sentence.
  // one settle loop at a time: switchView and showNodes both wait on the next
  // layout, and a superseded loop left running would announce (and frame) the
  // wrong thing when its gate finally opened
  const settleFrame = useRef(0);
  const handMoving = useRef(false); // a pan or zoom of theirs is under way: nothing moves the map under a held pointer
  const handMoves = useRef(0); // pans and zooms the researcher made themselves (onMoveStart)
  const showNodes = useCallback((ids: string[], wanted: MapView = "reconcile",
    say: string | null = "auto") => {
    if (!ids.length) return;
    setViewOverride(wanted);
    cancelAnimationFrame(settleFrame.current);
    let tries = 0;
    const tick = () => {
      // getNodes() must be showing the wanted VIEW, not merely something:
      // the previous layout is non-empty too (see committedView)
      const live = committedView.current === wanted ? getNodes().filter((n) => ids.includes(n.id)) : [];
      if (!live.length) {
        if (tries++ < 12) settleFrame.current = requestAnimationFrame(tick);
        return;
      }
      const hand = handMoves.current;
      const asked = performance.now();
      void fitView({ nodes: live.map((n) => ({ id: n.id })), padding: 0.35, duration: 420, maxZoom: 1.1, ...besidePlan(canvasRef.current, getNodesBounds(live)) }).then(() => {
        // A fit the researcher cut short with their own pan or zoom never ends:
        // React Flow keeps its promise for the next fit, whichever that is, and
        // this ran after it. Fit view, seconds later, then slid towards the card.
        // The zoom buttons cut a fit short too, and carry no event to count:
        // a 420 ms fit that ends a second late was not this one.
        if (handMoves.current !== hand || performance.now() - asked > 1000) return;
        // The fit centres the boxes. The note this was pressed from, the plan and
        // the selection toolbar raised below all float over the canvas, and a
        // group's name sits above its box: the name landed under the note, or a
        // card's Reject under the toolbar. Where all of it has room in clear view,
        // pan there; where it has not, a card at least, as when one is opened.
        const canvas = canvasRef.current;
        if (!canvas || committedView.current !== wanted) return;
        const els = live.map((n) => canvas.querySelector(`.react-flow__node[data-id="${CSS.escape(n.id)}"]`)).filter((e) => !!e);
        const rs = els.flatMap((e) => [e, ...e.querySelectorAll(".mapIslandLabel")]).map((e) => e.getBoundingClientRect());
        if (!rs.length) return;
        const all = { left: Math.min(...rs.map((r) => r.left)), top: Math.min(...rs.map((r) => r.top)),
          right: Math.max(...rs.map((r) => r.right)), bottom: Math.max(...rs.map((r) => r.bottom)) };
        const box = canvas.getBoundingClientRect(), covers = coversOf(canvas);
        let d = moveClear(all, box, covers);
        if (!isClear({ left: all.left + d.dx, top: all.top + d.dy, right: all.right + d.dx, bottom: all.bottom + d.dy }, box, covers)) {
          const card = els.find((e) => e.getAttribute("data-id")!.startsWith("card:"));
          if (!card) return;
          d = intoView(card, canvas);
        }
        if (!d.dx && !d.dy) return;
        const vp = getViewport();
        void setViewport({ x: vp.x + d.dx, y: vp.y + d.dy, zoom: vp.zoom }, { duration: 240 });
      });
      // the chips inside also carry the selection, so the answer is legible
      // the moment the camera lands
      const pick = new Set(live.flatMap((n) =>
        n.type === "halo" ? getNodes().filter((x) => x.parentId === n.id).map((x) => x.id) : [n.id]));
      rfSetNodes((ns) => ns.map((n) => ({ ...n, selected: n.type === "chip" && pick.has(n.id) })));
      if (say === "auto") announce(`Showing ${live.length === 1 ? "the suggestion" : `${live.length} suggestions`}`);
      else if (say) announce(say);
    };
    settleFrame.current = requestAnimationFrame(tick);
  }, [getNodes, getNodesBounds, fitView, rfSetNodes, getViewport, setViewport]);

  // Switching view: keep the ZOOM. Every switch used to fitView, which on 178
  // codes lands near 20% where nothing is readable — the losing-your-place bug.
  // The camera only moves when the new layout left you looking at empty canvas,
  // and then it pans (same zoom) to the content rather than zooming out to it.
  const switchView = useCallback((next: MapView) => {
    // picked, even when it is already the default's view: from here on it stays,
    // instead of following the pending work away from what the menu says
    setViewOverride(next);
    if (next === view) return;
    cancelAnimationFrame(settleFrame.current);
    let tries = 0;
    const settle = () => {
      const el = canvasRef.current;
      const ns = committedView.current === next ? getNodes().filter((n) => !n.parentId) : [];
      if (!el || !ns.length) { if (tries++ < 12) settleFrame.current = requestAnimationFrame(settle); return; }
      const vp = getViewport();
      const view0 = {
        x: -vp.x / vp.zoom, y: -vp.y / vp.zoom,
        w: el.clientWidth / vp.zoom, h: el.clientHeight / vp.zoom,
      };
      const seen = ns.some((n) => n.position.x < view0.x + view0.w && n.position.x + (n.width ?? 0) > view0.x
        && n.position.y < view0.y + view0.h && n.position.y + (n.height ?? 0) > view0.y);
      let moved = false;
      if (!seen) {
        // pan to the middle of what this view drew, at the SAME zoom
        const minX = Math.min(...ns.map((n) => n.position.x));
        const maxX = Math.max(...ns.map((n) => n.position.x + (n.width ?? 0)));
        const minY = Math.min(...ns.map((n) => n.position.y));
        const maxY = Math.max(...ns.map((n) => n.position.y + (n.height ?? 0)));
        void setViewport({
          zoom: vp.zoom,
          x: el.clientWidth / 2 - ((minX + maxX) / 2) * vp.zoom,
          y: el.clientHeight / 2 - ((minY + maxY) / 2) * vp.zoom,
        }, { duration: 240 });
        moved = true;
      }
      const spec2 = VIEWS[next];
      const containers = ns.filter((n) => n.type === "halo" || n.type === "island").length;
      announce(`${spec2.label}. ${containers
        ? `${containers} ${next === "reconcile" ? "suggested merge" : next === "themes" ? "theme" : "group"}${containers === 1 ? "" : "s"}, `
        : ""}${codes.length} codes. ${spec2.drag}.${moved ? " Moved the view to where they are." : ""}`);
      // focus lands somewhere predictable — never on whichever chip happened to
      // be under the pointer
      el.focus({ preventScroll: true });
    };
    settleFrame.current = requestAnimationFrame(settle);
    // topicGroups.length is not read in here, but it is what should re-settle
    // the viewport when grouping changes the layout. Removing it may be right
    // and may drop a needed re-settle; not judged — see FUTURE.md.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, topicGroups.length, getNodes, getViewport, setViewport, codes.length]);
  // the Map tab's menu picked a view while the map is on screen
  useEffect(() => {
    const onPick = (e: Event) => switchView((e as CustomEvent<MapView>).detail);
    window.addEventListener("qually:mapview", onPick);
    return () => window.removeEventListener("qually:mapview", onPick);
  }, [switchView]);

  // The similar panel is glued to the map, so nothing guarantees the screen
  // shows it: opened under a chip in the lower half of the canvas, its action
  // buttons land below the window — reachable only by panning, which is
  // exactly the work a magnified view makes expensive. Pan the CAMERA (never
  // the layout) the least distance that brings the panel fully into view, at
  // open and again when the AI pass reshapes it. Ticking rows does not
  // re-trigger this, so the camera never fights the user mid-conversation.
  useEffect(() => {
    if (!similar) return;
    let frame = 0, tries = 0;
    const settle = () => {
      const canvas = canvasRef.current;
      // the panel as it now is: one frame on it can still be the one before the AI
      // pass, shorter, and measuring that left its buttons below the window
      const el = canvas?.querySelector(`.mapSimNode[data-ai="${similar.ai}"]`);
      if (!canvas || !el) { if (tries++ < 12) frame = requestAnimationFrame(settle); return; }
      const { dx, dy } = intoView(el, canvas);
      if (!dx && !dy) return;
      const vp = getViewport();
      void setViewport({ x: vp.x + dx, y: vp.y + dy, zoom: vp.zoom }, { duration: 240 });
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [similar?.source, similar?.ai, getViewport, setViewport]);
  // An unfolded card hangs below its halo, so the same applies to it: its
  // verdict buttons are at its foot. Once, as it opens, and once more when an
  // AI note has landed on it: the answer adds lines, and the buttons under them
  // went below the minimap and the selection toolbar.
  useEffect(() => {
    const opened = cardOpened.current;
    cardOpened.current = null;
    if (!opened) return;
    const { ci, note } = opened;
    let frame = 0, tries = 0;
    const settle = () => {
      const canvas = canvasRef.current;
      const el = canvas?.querySelector(`.react-flow__node[data-id="card:${ci}"]`);
      // Not drawn yet, or still showing "Writing…" where the answer goes: React
      // Flow redraws the card a render or two after the note stops being written,
      // and this frame can come first. The card measured then is the short one,
      // in clear view already, so nothing moved (about one answer in four).
      if ((!canvas || !el || el.querySelector(".mapNoteGen")) && tries++ < 12) { frame = requestAnimationFrame(settle); return; }
      if (!canvas || !el) return;
      // An answer lands seconds after it was asked for. A researcher who has
      // panned away since, with neither the group nor its card on screen, is
      // reading something else: the map stays where they put it (the rule
      // focusMapSoon keeps for the keyboard).
      if (note && handMoving.current) return;
      if (note) {
        const box = canvas.getBoundingClientRect();
        const cid = useStore.getState().codeClusters[ci]?.cid;
        const seen = [el, ...haloIdOf(cid).map((id) => canvas.querySelector(`.react-flow__node[data-id="${id}"]`))].some((e) => {
          const r = e?.getBoundingClientRect();
          return !!r && r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom;
        });
        if (!seen) return;
      }
      const { dx, dy } = intoView(el, canvas);
      if (!dx && !dy) return;
      const vp = getViewport();
      void setViewport({ x: vp.x + dx, y: vp.y + dy, zoom: vp.zoom }, { duration: 240 });
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [openCards, genNote, getViewport, setViewport]);

  // Adjust to zoom: measure what is on screen — every top-level thing plus the
  // caption floating above it, at THIS zoom — then nudge only the boxes that
  // actually collide, by the least that clears them. Nothing inside a group
  // moves, the camera does not move, and it lands as one undoable layout edit.
  const cleanUpLayout = useCallback(() => {
    const zoom = getZoom();
    const nodes = getNodes().filter((n) => !n.parentId && n.type !== "card" && n.type !== "similar");
    if (nodes.length < 2) { announce("Nothing needed moving at this zoom"); return; }
    const boxes = nodes.map((n) => {
      const el = document.querySelector(`.react-flow__node[data-id="${CSS.escape(n.id)}"] .mapIslandLabel`);
      const w = n.width ?? 0, h = n.height ?? 0;
      if (!el) return { id: n.id, x: n.position.x, y: n.position.y, w, h };
      const r = el.getBoundingClientRect();
      const capW = r.width / zoom, capH = r.height / zoom;
      // an island's caption is left-aligned, a halo's is centred on its capsule
      const left = n.type === "halo" ? n.position.x - Math.max(0, (capW - w) / 2) : n.position.x;
      return { id: n.id, x: left, y: n.position.y - capH, w: Math.max(w, capW), h: h + capH };
    });
    // Two rounds, because only GROUPS actually collide when you zoom out:
    // their captions counter-scale and grow past their capsules, while a chip's
    // text rides inside it and a packed field of chips never overlaps itself.
    // So settle the groups against each other first, then move only the codes
    // a caption has landed on — instead of shaking the whole field.
    const pad = 10 / zoom; // a constant ~10px of breathing space on screen
    const groupIds = new Set(nodes.filter((n) => n.type !== "chip").map((n) => n.id));
    const chipIds = new Set(nodes.filter((n) => n.type === "chip").map((n) => n.id));
    const settled = relaxBoxes(boxes, { pad, horizontalBias: 3, anchored: chipIds });
    const relaxed = relaxBoxes(settled, { pad, horizontalBias: 3, anchored: groupIds });
    const chips: Record<string, { x: number; y: number }> = Object.create(null);
    const islands: Record<string, { x: number; y: number }> = {};
    let moved = 0;
    nodes.forEach((n, i) => {
      const dx = relaxed[i].x - boxes[i].x, dy = relaxed[i].y - boxes[i].y;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) moved++;
      // EVERY top-level thing gets an explicit position, including the ones
      // that did not move: leave some to the packer and it will happily pack
      // them straight back on top of the ones that did.
      const pos = { x: n.position.x + dx, y: n.position.y + dy };
      if (n.type === "chip") chips[n.id] = pos; else islands[n.id] = pos;
    });
    if (!slot) {
      // A Clean up that moved nothing must WRITE nothing. Recording every
      // pile's packed spot would pin them all: the piles are derived, so they
      // are meant to re-pack as the coding grows, and a pinned one is later
      // overlapped by the neighbour that grew into it. (The store path returns
      // early for the same reason.)
      if (!moved) { announce("Nothing needed moving at this zoom"); return; }
      // a grouping view: its only top-level things are the piles, and their
      // hand positions live in the session, not the store
      remembered.bucketPos[view] = { ...(remembered.bucketPos[view] ?? {}), ...islands };
      setBucketRev((r) => r + 1);
      earcon.settle();
      announce(`Moved ${moved === 1 ? "1 group" : `${moved} groups`} apart`);
      return;
    }
    if (moved) earcon.settle();
    useStore.getState().applyMapLayout(chips, islands, moved, slot);
  }, [getZoom, getNodes, slot, view]);

  const selectSimilar = useCallback(() => {
    const cur = similar;
    if (!cur) return;
    const pick = new Set([cur.source, ...cur.ticked]);
    // Seed the session's selection FIRST. Closing the panel rebuilds the
    // layout, and a rebuilt chip takes its selected state from here — the
    // HUD's effect that normally keeps this in step runs a beat later, so
    // without this the rebuild wiped the selection we just made and left the
    // one chip the panel was opened from.
    remembered.selected = new Set(pick);
    rfSetNodes((ns) => ns.map((n) => ({ ...n, selected: n.type === "chip" && pick.has(n.id) })));
    setSimilar(null);
    announce(`${pick.size} codes selected on the map`);
  }, [similar, rfSetNodes]);
  openSimilarAiRef.current = openSimilarAi;
  takeSimilarRef.current = takeSimilar;
  selectSimilarRef.current = selectSimilar;

  const groupSelection = (sel: string[]) => {
    const cleaned = codeGroups.map((g) => ({ ...g, codes: g.codes.filter((c) => !sel.includes(c)) }));
    // the count alone repeated a name once an earlier group was dissolved
    let n = codeGroups.length + 1;
    while (codeGroups.some((g) => g.name === `Group ${n}`)) n++;
    setCodeGroups([...cleaned, { name: `Group ${n}`, codes: sel }]);
    setMenu(null);
  };
  // by-hand merge proposal: a new halo from the selection
  const clusterSelection = (sel: string[]) => {
    const st = useStore.getState();
    // a hand-made group has no deliberate direction yet — say so explicitly
    // (bestSurvivor with no preference) rather than leaning on setCodeClusters
    // to overwrite whatever placeholder we passed
    st.setCodeClusters([...st.codeClusters,
      { survivor: bestSurvivor(st, sel), codes: sel, rationale: "Grouped by hand on the map.", source: "you" }]);
    setMenu(null);
  };
  // the camera persists across tab switches AND reloads
  const [initialViewport] = useState(() => useStore.getState().ui.mapViewport);
  const onMoveEnd = useCallback((_: unknown, vp: Viewport) => {
    // a move WE animated (a find flight) ending is not the researcher picking
    // a zoom; any other move is, and resets what "their zoom" means. (A wheel
    // inside the flight window is misread as ours — the cost is one hop at the
    // old zoom, self-corrected by their next touch; the stuck flag this
    // replaces made a wide hit's zoom-out the permanent baseline.)
    if (performance.now() > findFlightUntil.current) findWantZoom.current = null;
    setUi({ mapViewport: vp });
  }, [setUi]);
  // While you hold a chip, the container it would join is tracked — in
  // Reconcile it also outlines in the accent. rAF-coalesced imperative class
  // toggle, no React work per move.
  const dragFrame = useRef(0);
  const clearWill = () => document.querySelectorAll(".mapHalo.will").forEach((el) => el.classList.remove("will"));
  // The container kind this view drops into, or null where a drag files
  // nothing (the grouping views move whole piles, never chips).
  const dropTarget: "halo" | "island" | null =
    view === "reconcile" ? "halo" : view === "themes" || view === "areas" ? "island" : null;
  const containerAt = useMemo(() => dropTarget === null ? null : (cx: number, cy: number) =>
    getNodes().find((h) => h.type === dropTarget
      // the catch-all is a PARKING LOT, not a container: a drop there LEAVES
      // the group. Counting it as a container made the crossing sound promise
      // "this will join" over the one pile that means the opposite.
      && !((h.data as Partial<IslandData & HaloData>)?.gi === -1
        || (h.data as Partial<IslandData & HaloData>)?.ai === -1)
      && cx >= h.position.x && cx <= h.position.x + (h.width ?? 0)
      && cy >= h.position.y && cy <= h.position.y + (h.height ?? 0)) ?? null, [getNodes, dropTarget]);
  // the container under the held chip, tracked across the drag: the .will
  // outline AND the crossing sounds key off transitions of this one value
  const dragOver = useRef<string | null>(null);
  const onNodeDragStart = useCallback((_: unknown, n: Node) => {
    if (!containerAt || n.type !== "chip") return;
    const abs = getInternalNode(n.id)?.internals.positionAbsolute ?? n.position;
    // seed with where the chip already sits, so lifting a member inside its
    // own container doesn't chirp "entered"
    dragOver.current = containerAt(abs.x + (n.width ?? 0) / 2, abs.y + (n.height ?? 0) / 2)?.id ?? null;
  }, [getInternalNode, containerAt]);
  const onNodeDrag = useCallback((_: unknown, n: Node) => {
    // every view WITH containers previews the crossing: the same gesture means
    // join/leave in Reconcile, Themes and Areas alike, and the sound is what
    // says which side of an edge you are on without looking
    if (!containerAt || n.type !== "chip" || dragFrame.current) return;
    dragFrame.current = requestAnimationFrame(() => {
      dragFrame.current = 0;
      const abs = getInternalNode(n.id)?.internals.positionAbsolute ?? n.position;
      const hit = containerAt(abs.x + (n.width ?? 0) / 2, abs.y + (n.height ?? 0) / 2);
      clearWill();
      // only capsules carry the .will outline; islands show membership by
      // containment, which the dragged chip already demonstrates
      // dropTarget, NOT remembered.view: the override is null whenever the
      // view is DERIVED, which is the map's usual Reconcile state — so this
      // read left the outline dark exactly where the crossing sounds fire.
      if (hit && dropTarget === "halo")
        document.querySelector(`.react-flow__node[data-id="${hit.id}"] .mapHalo`)?.classList.add("will");
      const over = hit?.id ?? null;
      if (over !== dragOver.current) {
        // crossing a field boundary mid-drag: a quiet preview of what release
        // would do (the louder join/evict marks confirm the actual drop)
        (over ? earcon.hoverIn : earcon.hoverOut)();
        dragOver.current = over;
      }
    });
  }, [getInternalNode, containerAt, dropTarget]);

  // ONE drop rule, every view that has containers:
  //   into a container  → joins, APPENDED at the end (its hand position is
  //                       forgotten, so the packer puts it after the others)
  //   onto the catch-all→ leaves, and forgets its position so it tidies in
  //   open canvas       → leaves, and stays exactly where you let go
  // A derived view arrives here too, with its PILES: only chips are pinned
  // there, and their branch below is guarded by the layout slot.
  const onNodeDragStop = useCallback((_: unknown, n: Node, dragged: Node[]) => {
    // the last onNodeDrag's frame is still pending: let it run and it repaints
    // a stale .will outline and chirps a crossing on top of the drop's own mark
    if (dragFrame.current) { cancelAnimationFrame(dragFrame.current); dragFrame.current = 0; }
    dragOver.current = null;
    // React Flow reports a multi-selection drag ONCE, with the whole set in the
    // third argument. File every node in it, or the ones you did not happen to
    // grab snap back to their packed spots on the next rebuild.
    if (!slot) {
      // a grouping view: the PILES rearrange (session memory), chips never move
      const movedPiles = (dragged?.length ? dragged : [n]).filter((x) => x.type === "island");
      if (!movedPiles.length) return;
      const store = (remembered.bucketPos[view] ??= {});
      // No bucketRev bump here, unlike the identical mutation in cleanUpLayout:
      // React Flow is uncontrolled, so the pile ALREADY renders where it was
      // dropped, and the next rebuild reads these positions fresh. Bumping
      // would only repaint what is already correct.
      for (const x of movedPiles) store[x.id] = x.position;
      // the only committed move gesture in these views: mark it like every
      // other commit, or dragging by feel gets no confirmation
      earcon.settle();
      announce(`Moved ${movedPiles.length === 1 ? "a group" : `${movedPiles.length} groups`}`);
      return;
    }
    const moved = dragged?.length ? dragged : [n];
    // A group is selected only when all of its codes are, so a group drag
    // carries its members in the set too. React Flow already moves children
    // with their parent, so filing them again would bake in a doubled offset —
    // and they never left their container anyway.
    const movedIds = new Set(moved.map((x) => x.id));
    const carried = moved.filter((x) => !(x.parentId && movedIds.has(x.parentId)));

    const chips: Record<string, { x: number; y: number }> = Object.create(null);
    const islands: Record<string, { x: number; y: number }> = {};
    const tidy: string[] = [];
    const reconcile: { code: string; ci: number | null }[] = [];
    const themes: { code: string; gi: number }[] = [];
    const areas: { code: string; ai: number }[] = [];
    const absOf = (x: Node) => getInternalNode(x.id)?.internals.positionAbsolute ?? x.position;
    const containers = getNodes().filter((x) => x.type === (view === "reconcile" ? "halo" : "island"));
    let joined = 0, freed = 0, tidied = 0, placed = 0, into = "";
    const st = useStore.getState();
    const membershipOf = (code: string) => (view === "reconcile" ? st.codeClusters
      : view === "themes" ? st.codeGroups : st.codeAreas).findIndex((g) => g.codes.includes(code));

    for (const x of carried) {
      if (x.type === "island" || x.type === "halo") { islands[x.id] = x.position; continue; }
      if (x.type !== "chip") continue;
      const abs = absOf(x);
      const cx = abs.x + (x.width ?? 0) / 2, cy = abs.y + (x.height ?? 0) / 2;
      const hit = containers.find((r) => cx >= r.position.x && cx <= r.position.x + (r.width ?? 0)
        && cy >= r.position.y && cy <= r.position.y + (r.height ?? 0));
      const d = hit?.data as (HaloData & IslandData) | undefined;
      // the catch-all is a PARKING LOT, not a container: landing on it means
      // "take me out and tidy me in with the other unfiled codes"
      const isCatchAll = view !== "reconcile" && !!hit && (d?.gi === -1 || d?.ai === -1);
      const inside = !!hit && !isCatchAll;

      // counted against where the code WAS: a chip set down again inside its own
      // group joined nothing, and one that was in no group left nothing
      const was = membershipOf(x.id);
      if (inside) {
        tidy.push(x.id);
        if (was !== (view === "areas" ? d!.ai : view === "themes" ? d!.gi : d!.ci)) { joined++; into = d?.gkey ?? d?.name ?? into; }
      }
      else if (isCatchAll) { tidy.push(x.id); if (was >= 0 || Object.hasOwn(st.mapPositions[slot], x.id)) tidied++; }
      else { chips[x.id] = abs; if (was >= 0) freed++; else placed++; }

      if (view === "reconcile") reconcile.push({ code: x.id, ci: inside ? d!.ci : null });
      else if (view === "themes") themes.push({ code: x.id, gi: inside ? d!.gi : -1 });
      else areas.push({ code: x.id, ai: inside ? d!.ai ?? -1 : -1 });
    }
    if (view === "reconcile") clearWill();

    st.applyMapDrop({ stage: slot, chips, islands, tidy, reconcile, themes, areas });

    // Say what actually happened — every drop, single or not. A count ("moved 3
    // things") is not a consequence, and a lone drag used to make no sound at
    // all beyond an earcon.
    if (!reconcile.length && !themes.length && !areas.length) {
      if (Object.keys(islands).length) {
        announce(`Moved ${Object.keys(islands).length === 1 ? "a group" : `${Object.keys(islands).length} groups`}`);
      }
      return;
    }
    const noun = (k: number) => `${k} code${k === 1 ? "" : "s"}`;
    const what = view === "reconcile" ? "the merge" : view === "themes" ? "the theme" : "the area";
    if (joined) earcon.join(); else if (freed || tidied) earcon.evict(); else if (placed) earcon.settle();
    const parts: string[] = [];
    if (joined) parts.push(`${noun(joined)} joined ${into ? `“${into}”` : what}`);
    if (tidied) parts.push(`${noun(tidied)} moved to ${view === "themes" ? "Ungrouped" : "Unassigned"}`);
    if (freed) parts.push(`${noun(freed)} left ${what} and stayed where you dropped ${freed === 1 ? "it" : "them"}`);
    if (placed) parts.push(`Moved ${noun(placed)}`);
    if (parts.length) announce(parts.join("; "));
  }, [getNodes, getInternalNode, view, slot]);
  // a drag can end by unmount too; never leave a frame pointed at dead nodes
  useEffect(() => () => { if (dragFrame.current) cancelAnimationFrame(dragFrame.current); }, []);
  // Clicking a group takes its codes with it — the one gesture that says
  // "this group" and nothing else. Doing it here rather than in the selection
  // sync keeps a marquee that merely grazes a capsule from adopting anything.
  const onNodeClick = useCallback((_: unknown, n: Node) => {
    if (n.type !== "island" && n.type !== "halo") return;
    rfSetNodes((ns) => {
      const mine = new Set(ns.filter((x) => x.parentId === n.id && x.type === "chip").map((x) => x.id));
      if (!mine.size) return ns;
      if ([...mine].every((id) => ns.find((x) => x.id === id)?.selected)) return ns;
      return ns.map((x) => (mine.has(x.id) && !x.selected ? { ...x, selected: true } : x));
    });
  }, [rfSetNodes]);
  const onNodeDoubleClick = useCallback((_: unknown, n: Node) => {
    if (n.type === "chip") openInCodebook([n.id]);
    if (n.type === "halo") toggleCard((n.data as HaloData).ci);
  }, []);
  const selectionAt = useCallback((): string[] =>
    getNodes().filter((n) => n.selected && n.type === "chip").map((n) => n.id), [getNodes]);
  const onNodeContextMenu = useCallback((e: React.MouseEvent, n: Node) => {
    // the definition branch is a reading surface: its id is no code, so the
    // chip menu would act on garbage — and right-click there means "Copy"
    if (n.type === "defcard") return;
    // Only chips are codes. Any other node fell through to the chip branch with
    // its node id taken for a code name: Shift+F10 on a merge card's button
    // offered "Open card:0 in Codebook". The card speaks for its group, so it
    // opens the halo's menu; the rest have none of their own.
    if (n.type !== "chip" && n.type !== "island" && n.type !== "halo" && n.type !== "card") return;
    e.preventDefault();
    if (n.type === "island") {
      const d = n.data as IslandData;
      // a bucket or area pile's gi indexes THAT grouping, not codeGroups —
      // acting through codeGroups[gi] would open an unrelated saved theme. Its
      // member list becomes a plain selection menu instead.
      if (d.pile) {
        const list = (d.list ?? []).filter((c) => Object.hasOwn(codebook, c));
        if (list.length) setMenu({ x: e.clientX, y: e.clientY, sel: list });
        return;
      }
      setMenu({ x: e.clientX, y: e.clientY, sel: [], island: { gi: d.gi, name: d.name } });
      return;
    }
    if (n.type === "halo" || n.type === "card") {
      const h = n.type === "card" ? getNodes().find((x) => x.id === n.parentId) : n;
      if (h?.type !== "halo") return;
      const d = h.data as HaloData;
      setMenu({ x: e.clientX, y: e.clientY, sel: [], halo: { ci: d.ci, name: d.name } });
      return;
    }
    let sel = selectionAt();
    if (!sel.includes(n.id)) {
      sel = [n.id];
      rfSetNodes((ns) => ns.map((x) => ({ ...x, selected: x.type === "chip" && x.id === n.id })));
    }
    setMenu({ x: e.clientX, y: e.clientY, sel });
  }, [selectionAt, rfSetNodes, codebook, getNodes]);
  const onPaneContextMenu = useCallback((e: React.MouseEvent | MouseEvent) => e.preventDefault(), []);
  // the shared code menu, opened FROM the map menu — see the row that sets it
  const [codeActions, setCodeActions] = useState<{ code: string; x: number; y: number } | null>(null);
  const [selecting, setSelecting] = useState(false);
  // the Revision plan floats: drag it by its header anywhere on the canvas.
  // The drag paints imperatively (the marquee lesson: no React work per move);
  // state commits once on release, clamped so the header stays reachable.
  const [planPos, setPlanPos] = useState(remembered.planPos);
  useEffect(() => { remembered.planPos = planPos; }, [planPos]);
  const [planMin, setPlanMin] = useState(remembered.planMin);
  useEffect(() => { remembered.planMin = planMin; }, [planMin]);
  const planDragAbort = useRef<AbortController | null>(null);
  useEffect(() => () => planDragAbort.current?.abort(), []);
  const dragPlan = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    e.preventDefault();
    const panel = (e.currentTarget as HTMLElement).closest(".mapPlan") as HTMLElement | null;
    const canvas = panel?.closest(".mapCanvas") as HTMLElement | null;
    if (!panel || !canvas) return;
    const pid = e.pointerId;
    const head = e.currentTarget as HTMLElement;
    const sx = e.clientX - planPos.x, sy = e.clientY - planPos.y;
    let last = planPos;
    let frame = 0;
    // a previous drag still live (missed release) must fully wind down first
    planDragAbort.current?.abort();
    const ac = new AbortController();
    planDragAbort.current = ac;
    const paint = () => { frame = 0; panel.style.transform = `translate(${last.x}px, ${last.y}px)`; };
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      ac.abort();
      if (frame) cancelAnimationFrame(frame);
      const c = canvas.getBoundingClientRect();
      setPlanPos({
        x: Math.max(-8, Math.min(last.x, c.width - 120)),
        y: Math.max(-8, Math.min(last.y, c.height - 60)),
      });
    };
    // capture the pointer so a release outside the window still reaches us;
    // lostpointercapture is the catch-all end signal either way
    try { head.setPointerCapture(pid); } catch { /* capture is best-effort */ }
    head.addEventListener("lostpointercapture", finish, { signal: ac.signal });
    window.addEventListener("pointermove", (ev) => {
      if (ev.pointerId !== pid) return;
      last = { x: ev.clientX - sx, y: ev.clientY - sy };
      if (!frame) frame = requestAnimationFrame(paint);
    }, { signal: ac.signal });
    window.addEventListener("pointerup", (ev) => { if (ev.pointerId === pid) finish(); }, { signal: ac.signal });
    window.addEventListener("pointercancel", (ev) => { if (ev.pointerId === pid) finish(); }, { signal: ac.signal });
  }, [planPos]);
  const onSelectionStart = useCallback(() => setSelecting(true), []);
  const onSelectionEnd = useCallback(() => setSelecting(false), []);
  // A group is selected when EVERY one of its codes is — brushing a capsule
  // with the marquee gives you the codes you touched, and taking the whole
  // group is a deliberate act (sweep all of it, or Ctrl-click the last one).
  // React Flow's selectionMode is global, so this rule is derived here rather
  // than configured: it also means the rule holds for Ctrl-click, not just
  // the marquee.
  // A container and its codes are ONE selection, in both directions:
  //   every code picked   → the container is picked too, so React Flow drags
  //                         the whole capsule and nothing is filed as having
  //                         left it (see onNodeDragStop's `carried`)
  //   the container picked→ its codes come with it, which is what clicking a
  //                         group's body or caption is asking for
  //   some codes picked   → the container is NOT picked; a marquee that clips
  //                         two of five chips must still take only those two
  // Chips win, always. Taking a group's codes BECAUSE you picked the group is
  // not decided here but in onNodeClick, where the gesture is unambiguous — a
  // marquee also lands a container with none of its codes the moment its rect
  // grazes the capsule's padding, and inferring "you meant the whole group"
  // from that would balloon a sweep past an edge into five codes you never
  // touched. So: a container the marquee caught chip-less is let go of, and
  // only a click adopts.
  const syncGroupSelection = useCallback(() => {
    rfSetNodes((ns) => {
      const members = new Map<string, string[]>();
      for (const n of ns) if (n.type === "chip" && n.parentId) {
        const list = members.get(n.parentId) ?? [];
        list.push(n.id);
        members.set(n.parentId, list);
      }
      const picked = new Set(ns.filter((n) => n.type === "chip" && n.selected).map((n) => n.id));
      let changed = false;
      const next = ns.map((n) => {
        if (n.type === "chip") return n;
        const mine = members.get(n.id);
        const whole = !!mine?.length && mine.every((c) => picked.has(c));
        if (!!n.selected === whole) return n;
        changed = true;
        return { ...n, selected: whole };
      });
      return changed ? next : ns; // never write for a no-op: this runs on every selection change
    });
  }, [rfSetNodes]);
  const nodeColor = useCallback((n: Node) => n.type === "chip" ? (n as ChipNodeT).data.color : "transparent", []);

  const mergeSel = (menuSel: string[], into: string) => {
    // one click, one undo step: a Ctrl+Z that brought back only the last of
    // five merged codes read as an undo that had failed
    const st = useStore.getState();
    st.pushUndo();
    menuSel.filter((c) => c !== into).forEach((c) => st.mergeCode(c, into, "Merged by hand on the map", "you", undefined, false));
    setMenu(null);
  };

  // menu dismissal: any outside press or Escape
  useEffect(() => {
    if (!menu && !confirmAi && !confirmRelayout && !helpOpen && !similar && !confirmFocus && !confirmArea && !layoutMenu && !mapSetMenu && !compareMenu) return;
    const close = () => { setMenu(null); setConfirmAi(null); setConfirmRelayout(null); setHelpOpen(false); setConfirmFocus(null); setConfirmArea(null); setLayoutMenu(null); setMapSetMenu(null); setCompareMenu(null); };
    const down = (e: MouseEvent) => {
      const t = e.target as Element;
      if (t.closest(".mapMenu")) return;
      // a dialog over the map (Settings, opened by a confirm's "Add your
      // OpenAI key") is not the map: the confirm must still be there after
      if (t.closest(".about-backdrop")) return;
      // the bar's toggles manage their own menus in onClick (a mousedown-close
      // here would fire a moment before the click reopens) — but pressing one
      // must still dismiss the canvas popovers, or a bar menu opens over a
      // still-open node menu or confirm
      if (t.closest(".mapHelpBtn") || t.closest(".mapBar button[aria-haspopup]")) {
        setMenu(null); setConfirmAi(null); setConfirmRelayout(null);
        setConfirmFocus(null); setConfirmArea(null);
        return;
      }
      close();
      // the similar results are a NODE on the canvas, not a menu: panning and
      // clicking around the map must not dismiss them. Escape and its own ×
      // close it, like the halo's card.
    };
    const key = (e: KeyboardEvent) => {
      // A consent modal owns Escape while it is in front; closing the map panel
      // underneath it would also throw away the result the approved run lands in.
      if ((e.target as Element | null)?.closest?.(".about-backdrop")) return;
      // a menu or confirm unmounting under the keyboard drops focus to <body>
      if (e.key === "Escape") { e.stopPropagation(); close(); setSimilar(null); focusMapSoon(); }
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key, true); };
  }, [menu, confirmAi, confirmRelayout, helpOpen, similar, confirmFocus, confirmArea, layoutMenu, mapSetMenu, compareMenu, focusMapSoon]);

  return (
    // data-focus-owner: a gate opened from a map menu ("Define these codes with
    // AI…") closes back to the selected node, or the canvas (see useDialogFocus)
    <div id="codemap" className={"view-" + view} style={{ fontSize: MAP_FS }}
      data-focus-owner=".react-flow__node-chip.selected, .mapCanvas">
      {/* One floating pill: chrome first (help, settings, layout — the same in
          every view), then THIS view's actions, icon+name so they read without
          a hover. Which view this is lives on the Map tab's menu now. */}
      <div className="mapBar" role="toolbar" aria-label="Map controls">
        {/* Which view you are in, said out loud. The Map tab's menu is still the
            way to CHANGE it, but the answer to "what am I looking at" belongs
            on the thing itself — every action to the right reads differently
            depending on it. */}
        <span className="mapMode" title={spec.hint + ". Change view from the Map tab."}>
          {spec.label}
        </span>
        <span className="mapBarDivider" role="separator" aria-orientation="vertical" />
        <button className="btn iconbtn mapHelpBtn" aria-expanded={helpOpen}
          aria-label={helpOpen ? "Hide how to use the map" : "How to use the map"}
          onClick={() => {
            // find shares this exact spot under the bar (left:12 / top:56) —
            // the two are exclusive both ways (Ctrl+F closes help likewise)
            setLayoutMenu(null); setMapSetMenu(null); setCompareMenu(null); setFind(null); setHelpOpen((v) => !v);
          }}
          title="How to use the map">
          <Icon name="help" size={16} />
        </button>
        <button className="btn iconbtn" aria-expanded={!!find}
          aria-label={find ? "Close find on the map" : "Find a code on the map"}
          onClick={() => {
            setHelpOpen(false); setLayoutMenu(null); setMapSetMenu(null); setCompareMenu(null);
            find ? closeFind() : setFind({ q: "", i: 0 });
          }}
          title="Find a code on the map (Ctrl+F)">
          <Icon name="search" size={16} />
        </button>
        <button className="btn iconbtn" aria-haspopup="menu" aria-expanded={!!mapSetMenu}
          ref={mapSetBtn} aria-label="Map settings"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setLayoutMenu(null); setHelpOpen(false); setCompareMenu(null);
            setMapSetMenu(mapSetMenu ? null : { left: r.left, y: r.bottom + 8 });
          }}
          title="Map settings: selection ring, minimap">
          <Icon name="settings" size={16} />
        </button>
        <button className="btn iconlabel" aria-haspopup="menu" aria-expanded={!!layoutMenu}
          ref={layoutBtn} onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setMapSetMenu(null); setHelpOpen(false); setCompareMenu(null);
            setLayoutMenu(layoutMenu ? null : { left: r.left, y: r.bottom + 8 });
          }}
          title="Reset or tidy this view">
          <Icon name="refresh" size={16} /> <span className="blabel">Layout</span>
          <Icon name={layoutMenu ? "chevron-up" : "chevron-down"} size={13} />
        </button>
        {/* the current view's own actions; the derived views have none */}
        {(view === "reconcile" || view === "themes" || view === "segs" || view === "areas"
          || (view === "compare" && allDims.length > 0)) && (
          <span className="mapBarDivider" role="separator" aria-orientation="vertical" />
        )}
        {view === "reconcile" && (
          <button className="btn iconlabel" onClick={runSweep}
            title="Finds codes with similar names. Free, and nothing is sent.">
            {/* two sheets, not a magnifier: this is about finding the code you
                wrote twice, and the search icon reads as "filter the map" */}
            <Icon name="copy" size={16} /> <span className="blabel">Match names</span>
          </button>
        )}
        {view === "reconcile" && (
          <button className="btn iconlabel"
            onClick={() => {
              // the selection IS the scope when there is one: you picked those
              // codes for a reason, and the modal still offers the whole book
              const sel = [...remembered.selected].filter((c) => Object.hasOwn(codebook, c));
              setAiOpen({ scope: sel.length ? { focus: sel } : "all", selected: sel });
            }}
            title="Suggests merges, renames and removals. Asks before sending.">
            <Icon name="sparkle" size={16} /> <span className="blabel">Consolidate with AI</span>
          </button>
        )}
        {view === "themes" && (
          <button className="btn iconlabel" onClick={() => setThemeAiOpen(true)}
            title="Groups your codes into themes. Applied at once; you can undo it. Asks before sending.">
            <Icon name="sparkle" size={16} /> <span className="blabel">Group into themes</span>
          </button>
        )}
        {/* the count view is where you SEE the codes with few excerpts; this is the way into
            reading it, with the size you are looking at carried across */}
        {view === "segs" && (
          <button className="btn iconlabel" onClick={() => openTailQueue(1)}
            title="Check rarely used codes in Assist">
            <Icon name="list" size={16} /> <span className="blabel">Review codes with few excerpts</span>
          </button>
        )}
        {view === "compare" && allDims.length > 0 && (
          <button className="btn iconlabel" aria-haspopup="menu" aria-expanded={!!compareMenu}
            ref={compareBtn} onClick={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setLayoutMenu(null); setMapSetMenu(null); setHelpOpen(false);
              setCompareMenu(compareMenu ? null : { left: r.left, y: r.bottom + 8 });
            }}
            title="Choose which section types to group by">
            <Icon name="eye" size={16} /> <span className="blabel">Group by {activeDims.join(" · ")}</span>
            <Icon name={compareMenu ? "chevron-up" : "chevron-down"} size={13} />
          </button>
        )}
        {view === "areas" && (
          // stale is a colour on the button, explained by its tooltip
          <button className={"btn iconlabel" + (topicsStale && topicGroups.length > 0 ? " stale" : "")}
            onClick={() => setTopicAiOpen(true)}
            title={topicGroups.length === 0
              ? "Sorts all codes into broad areas. Applied at once; you can undo it. Asks before sending."
              : topicsStale
                ? "Your codebook changed since the last sort"
                : "Sorts all codes into areas again. Asks before sending."}>
            <Icon name="sparkle" size={16} />
            <span className="blabel">{topicGroups.length === 0 ? "Sort into areas"
              : topicsStale ? "Sort again (codebook changed)" : "Sort again"}</span>
          </button>
        )}
      </div>
      <div className="mapCanvas" ref={canvasRef} tabIndex={-1}
        aria-label={`${spec.label} view. ${spec.drag}.`}
        // React Flow's own Escape drops only the code that holds the focus, so the
        // rest stayed picked and went along with the next merge or group
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          rfSetNodes((ns) => ns.map((n) => (n.selected ? { ...n, selected: false } : n)));
          focusMapSoon();
        }}
        // React Flow moves a focused, selected node (or the selection box) on
        // the arrows but fires no drag callback, so the move lived only in its
        // internal nodes and the next rebuild put it back. Commit on keyup
        // through the drop path, so a press (or a held key) is one undo step.
        onKeyUp={(e) => {
          if (!ARROW[e.key] || !slot) return;
          const el = e.target as HTMLElement;
          if (!el.matches(".react-flow__node, .react-flow__nodesselection-rect")) return;
          const sel = getNodes().filter((x) => x.selected && x.draggable !== false);
          const id = el.getAttribute("data-id");
          const n = id ? sel.find((x) => x.id === id) : sel[0];
          if (n) onNodeDragStop(null, n, sel);
        }}>
        {codes.length === 0
          ? <div className="empty">No codes yet. Start coding and they appear here.</div>
          : (
          <ReactFlow<MapNode>
            defaultNodes={initialNodes} nodeTypes={nodeTypes}
            colorMode={dark ? "dark" : "light"}
            fitView={!initialViewport} fitViewOptions={FIT}
            defaultViewport={initialViewport ?? undefined}
            onMoveStart={(e) => { if (e) { handMoves.current++; handMoving.current = true; } }} onMoveEnd={(e, vp) => { handMoving.current = false; onMoveEnd(e, vp); }}
            minZoom={0.1} maxZoom={3}
            selectionOnDrag panOnDrag={[1, 2]} selectionMode={SelectionMode.Partial}
            autoPanOnSelection={false}
            onSelectionStart={onSelectionStart} onSelectionEnd={onSelectionEnd}
            elevateNodesOnSelect={false}
            multiSelectionKeyCode={["Control", "Meta"]}
            onNodeDragStart={onNodeDragStart} onNodeDragStop={onNodeDragStop} onNodeDrag={onNodeDrag}
            zoomOnDoubleClick={false} deleteKeyCode={null} nodesConnectable={false}
            onNodeClick={onNodeClick}
            onNodeDoubleClick={onNodeDoubleClick}
            onNodeContextMenu={onNodeContextMenu}
            onPaneContextMenu={onPaneContextMenu}>
            <Controls showInteractive={false} fitViewOptions={FIT}
              onFitView={() => { void fitView({ ...FIT, ...besidePlan(canvasRef.current, getNodesBounds(getNodes())) }); }} />
            {/* the MiniMap re-scans the store on every write; unmounting it for
                the duration of a box-drag costs one render at gesture start/end
                instead of aggregate scans per membership change (codex consult) */}
            {/* key: a corner change REMOUNTS the minimap rather than restyling it in
                place — Firefox painted the in-place move as two steps (side, then
                down), and a node created at its final spot has no way to travel */}
            {!selecting && <MiniMap key={mapMinimap} pannable zoomable position={mapMinimap} nodeColor={nodeColor} />}
            {/* one stack under the bar: the run strip, and the note a skipped
                rename leaves — never two panels competing for the same spot
                (the selection toolbar owns the bottom) */}
            {(jobShown || skipNote) && (
              <Panel position="top-center" className="mapNotes">
            {mapJob && jobShown && (
              <div className="mapFocusNote" role="group" aria-label="AI request on the map">
                {mapRun.busy
                  ? <>
                      <span className="mapNoteGen" title={mapJob.progress}>{mapJob.progress}</span>
                      <RunBar run={mapRun.state} name={mapJob.name} />
                      <button className="btn" onClick={mapRun.stop} aria-label={`Stop: ${mapJob.name}`}>Stop</button>
                    </>
                  : <>
                      {mapEnd?.kind === "failed"
                        ? <span className="mapRunFailed" title={`${mapJob.name} failed: ${mapEnd.error}`}><b>{mapJob.name} failed:</b> {mapEnd.error}</span>
                        : mapEnd?.kind === "stopped"
                          ? <span title={`${mapJob.name} stopped. Nothing changed.`}>{mapJob.name} stopped. Nothing changed.</span>
                          : <span title={mapJob.done}>{mapJob.done}</span>}
                      {mapRun.state.tally.costUsd > 0 && (
                        <span className="mapFocusCost">${mapRun.state.tally.costUsd.toFixed(4)}</span>
                      )}
                      {mapEnd?.kind === "done" && mapJob.show && (
                        <button className="btn primary" onClick={() => showNodes(mapJob.show!)}>
                          {mapJob.showLabel}
                        </button>
                      )}
                      {mapEnd?.kind === "done" && mapJob.card !== undefined && view !== "reconcile" && (
                        <button className="btn primary" onClick={() =>
                          // the card with its group: it hangs below, and its buttons are at its foot
                          showNodes([...haloIdOf(mapJob.card!), `card:${clusters.findIndex((c) => c.cid === mapJob.card)}`],
                            "reconcile", "Showing the card on the map")}>Show the card</button>
                      )}
                      {/* Try again only while the inputs are the ones approved */}
                      {mapEnd?.kind !== "done" && canRetry && (
                        <button className="btn primary" aria-label={`Try again: ${mapJob.name}`} onClick={() => {
                          mapRun.retry(mapJob.spec);
                          // the button goes with the retry: Stop takes its place
                          requestAnimationFrame(() => document.querySelector<HTMLElement>(".mapFocusNote:not(.mapSkipNote) button")?.focus());
                        }}>Try again</button>
                      )}
                      <button className="btn" onClick={endMapJob} aria-label={`Dismiss: ${mapJob.name}`}>Dismiss</button>
                    </>}
              </div>
            )}
            {skipNote && (
              <div className="mapFocusNote mapSkipNote" role="status">
                <span title={skipNote}>{skipNote}</span>
                <button className="btn" onClick={() => { setSkipNote(null); focusMapSoon(); }}
                  aria-label="Dismiss the skipped-rename note">Dismiss</button>
              </div>
            )}
              </Panel>
            )}
            <RafSelectionMarquee />
            <SelectionRingScale />
            <SelectionHud canEvict={view === "reconcile"} onSelectionChanged={syncGroupSelection} />
            {view === "reconcile" && plan.length > 0 && (
              <Panel position="top-left" className="mapPlan"
                style={{ transform: `translate(${planPos.x}px, ${planPos.y}px)` }}>
                <div className="mapPlanHead" onPointerDown={dragPlan}
                  onDoubleClick={() => setPlanPos({ x: 0, y: 0 })}
                  title="Drag to move this panel. Double-click to put it back.">
                  <b>Suggested changes</b> <span className="mapPlanCount">{plan.length}</span>
                  {!planMin && <>
                    {/* D8: bulk covers renames only; a row that rejects a code's
                        excerpts is always taken one at a time */}
                    {plan.some((a) => a.action === "rename") && (
                      <button ref={acceptAllRef} className="btn"
                        title="Applies every rename. Removals stay for you to decide."
                        onClick={() => acceptAll(plan.filter((a) => a.action === "rename"))}>
                        {plan.filter((a) => a.action === "rename").length === 1 ? "Accept the rename"
                          : `Accept all ${plan.filter((a) => a.action === "rename").length} renames`}</button>
                    )}
                    <button className="btn" onClick={() => setPlan([])}
                      title="Clears the renames and removals listed here. Merges stay.">Clear</button>
                  </>}
                  <button className="btn iconbtn mapPlanMin" onClick={() => setPlanMin((m) => !m)}
                    aria-expanded={!planMin}
                    aria-label={planMin ? "Show suggested changes" : "Hide suggested changes"}
                    title={planMin ? "Show suggested changes" : "Hide suggested changes"}>
                    {planMin ? "▸" : "▾"}
                  </button>
                </div>
                {!planMin && <div className="mapPlanList nicescroll">
                  {plan.map((a, i) => (
                    <div key={`${a.code}:${i}`} className="mapPlanRow" title={a.rationale}>
                      <span className={"mapPlanKind " + a.action}>{a.action === "rename" ? "✎" : "⊘"}</span>
                      <span className="mapPlanText">
                        {a.action === "rename" ? <><b>{a.code}</b> → {a.newName}</>
                          : <>remove <b>{a.code}</b> (rejects its excerpts)</>}
                      </span>
                      <button className="btn ok" onClick={(ev) => {
                        keepPlanFocus(ev.currentTarget);
                        // a skip says so itself (applyAction → skipped)
                        if (!applyAction(a)) announce(a.action === "rename" ? `Renamed “${a.code}” to “${a.newName}”` : `Rejected “${a.code}”'s excerpts`);
                      }} title={a.rationale}
                        aria-label={a.action === "rename" ? `Rename “${a.code}” to “${a.newName}”` : `Remove “${a.code}”: rejects its excerpts`}>
                        {a.action === "rename" ? "Rename" : "Remove"}</button>
                      <button className="btn" onClick={(ev) => {
                        keepPlanFocus(ev.currentTarget); skipAction(a); announce("Rejected. Nothing changed.");
                      }}
                        title="Reject. Nothing changes."
                        aria-label={`Reject: ${a.action === "rename" ? `rename “${a.code}” to “${a.newName}”` : `remove “${a.code}”`}`}>Reject</button>
                    </div>
                  ))}
                </div>}
              </Panel>
            )}

          </ReactFlow>
        )}
      </div>
      {similarGate && (
        <SimilarModal focus={similarGate.focus} book={similarGate.book}
          onClose={() => setSimilarGate(null)}
          onMatches={(matches, cost) => landSimilarAi(similarGate.source, matches, cost)} />
      )}
      {topicAiOpen && (
        <GroupModal transient
          onClose={() => setTopicAiOpen(false)}
          onReconcileInstead={() => { setTopicAiOpen(false); switchView("reconcile"); }}
          onGroups={(groups) => {
            useStore.getState().setCodeAreas(groups.map(({ name, codes, runId }) => ({ name, codes, runId })), codebookFp);
            setViewOverride("areas");
            // wait for the AREAS layout to land in React Flow — one frame
            // framed whatever view was on screen before
            let tries = 0;
            const frameIt = () => {
              if (committedView.current !== "areas") { if (tries++ < 12) requestAnimationFrame(frameIt); return; }
              void fitView({ duration: 200, ...FIT });
            };
            requestAnimationFrame(frameIt);
          }} />
      )}
      {themeAiOpen && (
        <GroupModal
          onClose={() => setThemeAiOpen(false)}
          onReconcileInstead={() => { setThemeAiOpen(false); switchView("reconcile"); }}
          onGroups={(groups) => { useStore.getState().applyThemeGroups(groups); }} />
      )}
      {describeFor && <DescribeModal initial={describeFor} onClose={() => setDescribeFor(null)} />}
      {apart && (
        <TellApartModal codes={apart.codes} survivor={apart.survivor} newName={apart.newName}
          source={apart.source} model={apart.model}
          onClose={() => setApart(null)}
          onDecided={() => {
            // either answer settles the proposal, so the capsule goes. Not
            // through dismissCluster: the ledger already carries the decision
            // that was actually made, and a "turned down" row beside it would
            // describe a refusal nobody performed. By id, never by index: the
            // merge answer already pruned the capsule itself (mergeInto), and
            // a stale index would name whatever proposal slid into its place —
            // so only a capsule still standing under its own id is dropped.
            // Silently (setState, not setCodeClusters): the decision that
            // settled it already pushed the gesture's one undo entry, with
            // the capsule still in that snapshot — a second entry made one
            // Ctrl+Z resurrect the capsule while the definitions stood.
            const st = useStore.getState();
            if (apart.cid !== undefined && st.codeClusters.some((c) => c.cid === apart.cid))
              useStore.setState({ codeClusters: st.codeClusters.filter((c) => c.cid !== apart.cid) });
          }} />
      )}
      {aiOpen && (
        <ReconcileModal groups={codeGroups} initialScope={aiOpen.scope} selected={aiOpen.selected}
          onClose={() => {
            setAiOpen(false);
            // less what "Undo this run" on the receipt took back
            const st = useStore.getState();
            const ids = landed.current.filter((id) => st.codeClusters.some((c) => `halo:${c.cid}` === id)
              || st.codePlan.some((a) => a.code === id));
            landed.current = [];
            if (ids.length) showNodes(ids, "reconcile");
          }}
          onPlan={(p: ReconcilePlan, scope, meta) => {
            const st = useStore.getState();
            const model = meta?.model;
            // new by id: a scoped run carries surviving pending capsules through
            const had = new Set(st.codeClusters.map((c) => c.cid));
            const pending = new Set<CodeAction>(st.codePlan);
            let dropped;
            if (scope === "all") {
              dropped = st.applyReconcilePlan(p.clusters, p.actions, true, "ai", model, meta?.runId);
            } else if (typeof scope === "object") {
              // focus run: the modal already merged into the pending state
              // (replace-intersecting incl. fresh context targets)
              dropped = st.applyReconcilePlan(p.clusters, p.actions, false, "ai", model, meta?.runId);
            } else {
              // island-scoped refinement merges into the pending state: pending
              // clusters intersecting the subset are replaced (doc rule)
              const subset = new Set<string>(codeGroups[scope]?.codes ?? []);
              dropped = st.applyReconcilePlan(
                mergeScopedClusters(st.codeClusters, subset, p.clusters),
                [...st.codePlan.filter((a) => !subset.has(a.code)), ...p.actions],
                false, "ai", model, meta?.runId);
            }
            const now = useStore.getState();
            const halos = now.codeClusters.filter((c) => !had.has(c.cid)).map((c) => `halo:${c.cid}`);
            landed.current = halos.length ? halos
              : now.codePlan.filter((a) => !pending.has(a)).map((a) => a.code);
            return dropped;
          }} />
      )}
      {confirmFocus && (() => {
        const st = useStore.getState();
        const { focus, context } = focusInputs(confirmFocus.codes);
        const red = redactor(st.ai.redactTerms);
        const n = focus.length;
        const asked = new Set(confirmFocus.codes);
        const waiting = st.codeClusters.filter((c) => c.codes.some((x) => asked.has(x))).length
          + st.codePlan.filter((a) => asked.has(a.code)).length;
        return (
          <div ref={focusConfirmRef} className="ctxmenu mapMenu mapAiConfirm" role="alertdialog"
            aria-label="Where does this belong (AI)" aria-describedby="focus-confirm-text"
            style={{ left: confirmFocus.x, top: confirmFocus.y, fontSize: sidebarFontSize }}>
            <MapAiGate textId="focus-confirm-text" title="Where does this belong" busy={mapRun.busy}
              sends={<>{n} code{n === 1 ? "" : "s"} with {n === 1 ? "its definition" : "definitions"} and up to 8 excerpts{n === 1 ? "" : " each"}, <b>plus your other {context.length} codes</b> with definitions and up to 2 excerpts each</>}
              inTok={estimateFocusTokens(focus, context, red)} outTok={estimateTokens(" ".repeat(400))}
              redactions={countRed([...focus, ...context], red)}
              payload={() => renderFocusPayload(focus, context, red)}
              names={[...focus, ...context].map((c) => c.name)}
              outcome={"Suggests merges or renames for you to decide."
                + (waiting ? ` Replaces the ${waiting === 1 ? "suggestion" : `${waiting} suggestions`} still waiting for ${n === 1 ? "it" : "them"}.` : "")}
              onSend={(model) => { const c = confirmFocus.codes; setConfirmFocus(null); focusMapSoon(c); startFocus(c, model); }}
              onCancel={() => { focusMapSoon(confirmFocus.codes); setConfirmFocus(null); }} />
          </div>
        );
      })()}
      {confirmArea && (() => {
        const st = useStore.getState();
        const codes = focusInputs(confirmArea.codes).focus;
        const red = redactor(st.ai.redactTerms);
        const n = codes.length;
        return (
          <div ref={areaConfirmRef} className="ctxmenu mapMenu mapAiConfirm" role="alertdialog"
            aria-label="Name this area (AI)" aria-describedby="area-confirm-text"
            style={{ left: confirmArea.x, top: confirmArea.y, fontSize: sidebarFontSize }}>
            <MapAiGate textId="area-confirm-text" title="Name this area" busy={mapRun.busy}
              sends={<>{n} code{n === 1 ? "" : "s"} with {n === 1 ? "its definition" : "definitions"} and up to 8 excerpts{n === 1 ? "" : " each"}</>}
              inTok={estimateNameAreaTokens(codes, red)} outTok={estimateTokens(" ".repeat(80))}
              redactions={countRed(codes, red)}
              payload={() => renderMergePayload(codes, red)}
              names={codes.map((c) => c.name)}
              outcome="Adds an area with an AI-written name. Ctrl+Z undoes it."
              onSend={(model) => { const c = confirmArea.codes; setConfirmArea(null); focusMapSoon(c); startNameArea(c, model); }}
              onCancel={() => { focusMapSoon(confirmArea.codes); setConfirmArea(null); }} />
          </div>
        );
      })()}
      {find && <FindMarks canvas={canvasRef} hits={hits} cur={hits[at]} />}
      {find && (
        // its own strip under the bar, not a field inside it: the bar is a row
        // of controls that never changes width, and a text field that grows
        // with the query would push every action along it.
        <div className="mapFind" role="search"
          // Escape from ANY of it — the steppers are buttons a keyboard user
          // lands on, and Escape there must not fall through to the map's own
          // Escape (clear the selection) instead of closing what is in front.
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault(); e.stopPropagation();
            closeFind();
          }}>
          <input ref={findRef} className="mapFindInput" value={find.q}
            placeholder="Find a code…" aria-label="Find a code on the map"
            onChange={(e) => setFind({ q: e.target.value, i: 0 })}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); }
              else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFind(); }
            }} />
          {/* role=status: the position announces as you type and as you step */}
          <span className="mapFindCount" role="status">
            {find.q.trim() ? `${hits.length ? at + 1 : 0}/${hits.length}` : ""}
          </span>
          <button className="btn iconbtn" onClick={() => stepFind(-1)} disabled={!hits.length}
            aria-label="Previous match" title="Previous (Shift+Enter)">
            <Icon name="chevron-up" size={16} />
          </button>
          <button className="btn iconbtn" onClick={() => stepFind(1)} disabled={!hits.length}
            aria-label="Next match" title="Next (Enter)">
            <Icon name="chevron-down" size={16} />
          </button>
          <button className="btn iconbtn" onClick={closeFind} aria-label="Close find" title="Close (Esc)">
            <Icon name="x" size={16} />
          </button>
        </div>
      )}
      {helpOpen && (
        <div className="mapMenu mapHelp" role="dialog" aria-label="How to use the map"
          style={{ fontSize: sidebarFontSize }}>
          <div className="mapHelpHead"><b>The whole codebook at once</b></div>
          {/* the minimum to operate: gestures that have no on-screen hint, and
              the one concept the map cannot show — merge vs group. Everything
              else is said where it happens (the drag line above, the
              Layout menu's own notes). */}
          <dl className="mapHelpList">
            <dt>Move things</dt><dd>{spec.drag}.</dd>
            <dt>Select</dt><dd>Drag a box, or click a group. Ctrl adds.</dd>
            <dt>Pan</dt><dd>Hold Space, or drag with the right button.</dd>
            <dt>Zoom</dt><dd>Wheel.</dd>
            <dt>Open the menu</dt><dd>Right-click.</dd>
            <dt>Read a code</dt><dd>Double-click it.</dd>
            {view === "reconcile" && <><dt>Merge outline</dt><dd>Solid: AI. Dashed: similar names. Plain: you.</dd></>}
            <dt>Merge or group</dt><dd>A merge makes one code. A group keeps them separate.</dd>
          </dl>
        </div>
      )}
      {compareMenu && (
        <div ref={compareRef} className="ctxmenu mapMenu" role="menu" aria-label="Group by"
          onKeyDown={compareArrows}
          style={{ left: compareMenu.left, top: compareMenu.y, fontSize: sidebarFontSize }}>
          <div className="ctxhead">Group by</div>
          {allDims.map((d) => {
            const on = activeDims.includes(d);
            return (
              <button key={d} role="menuitemcheckbox" aria-checked={on}
                className={"mapCmpDim" + (on ? " on" : "")}
                title={on && activeDims.length === 1 ? "Keep at least one ticked" : undefined}
                onClick={() => toggleCompareDim(d)}>
                <span className="mapCmpTick">{on ? "✓" : ""}</span>{d}
              </button>
            );
          })}
        </div>
      )}
      {mapSetMenu && (
        /* the Settings modal's own furniture — .set-h, .srow, .settings-note —
           so the map's settings read like settings, not like a context menu
           that grew form controls */
        <div ref={mapSetRef} className="ctxmenu mapMenu mapSetMenu" role="dialog" aria-label="Map settings"
          onKeyDown={mapSetArrows}
          style={{ left: mapSetMenu.left, top: mapSetMenu.y, fontSize: sidebarFontSize }}>
          <div className="set-h">Map</div>
          <div className="srow">
            <span id="mapring-h">Selection ring</span>
            <div className="segmented" role="radiogroup" aria-labelledby="mapring-h">
              {RING_SIZES.map((sz) => (
                <button key={sz} className={"seg" + (mapRing === sz ? " on" : "")}
                  role="radio" aria-checked={mapRing === sz}
                  onClick={() => setUi({ mapRing: sz })}
                  title={`${MAP_RING_PX[sz]}px`}>{sz.toUpperCase().replace("SM", "S").replace("MD", "M").replace("LG", "L")}</button>
              ))}
            </div>
          </div>
          <div className="settings-note">
            How thick the outline is around selected codes.
          </div>
          <div className="srow">
            <span id="mapmini-h">Minimap</span>
            <div className="segmented mapCornerPick" role="radiogroup" aria-labelledby="mapmini-h">
              {CORNERS.map(([c, label]) => (
                <button key={c} className={"seg" + (mapMinimap === c ? " on" : "")}
                  role="radio" aria-checked={mapMinimap === c} aria-label={label}
                  data-corner={c} onClick={() => setUi({ mapMinimap: c })}
                  title={`Put the minimap in the ${label.toLowerCase()}`}>
                  <Icon name="box-align-corner" size={18} />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {layoutMenu && (
        <div ref={layoutRef} className="ctxmenu mapMenu mapLayoutMenu" role="menu" aria-label="Layout"
          onKeyDown={layoutArrows}
          style={{ left: layoutMenu.left, top: layoutMenu.y, fontSize: sidebarFontSize }}>
          <button role="menuitem" onClick={() => {
            const at = layoutMenu;
            setLayoutMenu(null);
            setConfirmRelayout(at);   // resetting discards hand placement: confirm it
          }}>
            Reset layout
            <span className="mapMenuNote">Undo your arrangement in this view</span>
          </button>
          <button role="menuitem" onClick={() => { setLayoutMenu(null); cleanUpLayout(); }}>
            Clean up layout
            <span className="mapMenuNote">Move overlapping groups apart</span>
          </button>
        </div>
      )}
      {confirmRelayout && (
        <div ref={relayoutRef} className="ctxmenu mapMenu mapAiConfirm" role="alertdialog" aria-label="Reset this layout?"
          aria-describedby="relayout-confirm-text"
          style={{ left: confirmRelayout.left, top: confirmRelayout.y, fontSize: sidebarFontSize }}>
          {/* the promise has to match the route: a grouping view's pile
              positions live in the session, outside the undo history, so
              "undo brings it back" there would send Ctrl+Z at a real edit */}
          <div className="mapAiConfirmText" id="relayout-confirm-text">
            {slot ? <>
              Reset this layout? Codes and groups you moved go back to their default places.
              You can undo this.
            </> : <>
              Reset this layout? Groups you moved go back to their default places.{" "}
              <b>You can't undo this.</b>
            </>}
          </div>
          <div className="mapCardActions">
            <button className="btn primary" autoFocus
              onClick={() => {
                setConfirmRelayout(null);
                // a grouping view's pile moves live in the session, not the store
                // a grouping view: say it out loud like the store path does —
                // a confirmed action that answers only in sound is no answer
                // with Sounds off, and the already-packed case must answer too
                if (!slot) {
                  if (!remembered.bucketPos[view]) {
                    announce("The layout is already the default");
                    return;
                  }
                  delete remembered.bucketPos[view];
                  setBucketRev((r) => r + 1);
                  earcon.settle();
                  announce("Layout reset");
                  requestAnimationFrame(() => fitView({ duration: 200, ...FIT }));
                  return;
                }
                if (slot && useStore.getState().resetMapLayout(slot)) {
                  earcon.settle();
                  requestAnimationFrame(() => fitView({ duration: 200, ...FIT, ...besidePlan(canvasRef.current, getNodesBounds(getNodes())) }));
                }
              }}>Reset layout</button>
            <button className="btn" onClick={() => setConfirmRelayout(null)}>Cancel</button>
          </div>
        </div>
      )}
      {confirmAi && gateIndex(clusters, confirmAi) >= 0 && (() => {
        const st = useStore.getState();
        const red = redactor(st.ai.redactTerms);
        const inputs = glimpseInputs(gateIndex(clusters, confirmAi));
        const against = confirmAi.ask === "against";
        return (
          <div ref={aiConfirmRef} className="ctxmenu mapMenu mapAiConfirm" role="alertdialog"
            aria-label={confirmAi.ask === "against" ? "Argue against this merge (AI)" : "Describe this group (AI)"}
            aria-describedby="ai-confirm-text"
            style={{ left: confirmAi.x, top: confirmAi.y, fontSize: sidebarFontSize }}>
            <MapAiGate textId="ai-confirm-text" title={against ? "Argue against this merge" : "Describe this group"}
              busy={mapRun.busy}
              sends={<>{inputs.length} codes with definitions and up to 4 excerpts each</>}
              inTok={against ? estimateAgainstTokens(inputs, red) : estimateGlimpseTokens(inputs, red)}
              outTok={estimateTokens(" ".repeat(80))}
              redactions={countRed(inputs, red)}
              payload={() => renderMergePayload(inputs, red)}
              names={inputs.map((c) => c.name)}
              outcome="Adds a note to this card. Your codes don't change."
              onSend={(model) => {
                const ci = gateIndex(useStore.getState().codeClusters, confirmAi);
                setConfirmAi(null);
                focusMapSoon(haloIdOf(confirmAi.cid));
                if (ci >= 0) startCardNote(ci, confirmAi.ask, model);
              }}
              onCancel={() => {
                focusMapSoon(haloIdOf(confirmAi.cid));
                setConfirmAi(null);
              }} />
          </div>
        );
      })()}
      {menu && menu.halo && (
        <div ref={menuRef} className="ctxmenu mapMenu" onKeyDown={menuArrows} style={{ left: menu.x, top: menu.y, fontSize: sidebarFontSize }} role="menu">
          <button role="menuitem" onClick={() => {
            const list = clusters[menu.halo!.ci]?.codes.filter((c) => Object.hasOwn(codebook, c)) ?? [];
            openInCodebook(list); setMenu(null);
          }}>
            Open group in Codebook
          </button>
          {/* the sparkle IS the "this asks the AI" mark, app-wide — saying it
              in words too made every such row read as a category, not an act */}
          {/* the sparkle carries "this asks the AI" for the eye; the icon is
              aria-hidden, so the accessible name has to carry it in words —
              an off-device, paid action must not read like a local one */}
          <button role="menuitem" aria-label="Describe this group with AI"
            onClick={() => { setConfirmAi({ cid: clusters[menu.halo!.ci]?.cid, codes: clusters[menu.halo!.ci]?.codes ?? [], x: menu.x, y: menu.y, ask: "describe" }); setMenu(null); }}>
            <Icon name="sparkle" size={16} /> Describe this group…
          </button>
          {/* the same model, the opposite job: the researcher proposed this
              merge and is asking for the strongest case that they are wrong */}
          <button role="menuitem" aria-label="Ask the AI to argue against this merge"
            onClick={() => { setConfirmAi({ cid: clusters[menu.halo!.ci]?.cid, codes: clusters[menu.halo!.ci]?.codes ?? [], x: menu.x, y: menu.y, ask: "against" }); setMenu(null); }}>
            <Icon name="sparkle" size={16} /> Argue against this merge…
          </button>
        </div>
      )}
      {menu && menu.island && (
        <div ref={menuRef} className="ctxmenu mapMenu" onKeyDown={menuArrows} style={{ left: menu.x, top: menu.y, fontSize: sidebarFontSize }} role="menu">
          <button role="menuitem" onClick={() => {
            const list = menu.island!.gi === -1
              ? codes.filter((c) => !codeGroups.some((g) => g.codes.includes(c)))
              : codeGroups[menu.island!.gi]?.codes.filter((c) => Object.hasOwn(codebook, c)) ?? [];
            openInCodebook(list); setMenu(null);
          }}>
            Open group in Codebook
          </button>
          {menu.island.gi !== -1 && (
            <button role="menuitem" onClick={() => { setAiOpen({ scope: menu.island!.gi }); setMenu(null); }}>
              Consolidate “{menu.island.name}”…
            </button>
          )}
        </div>
      )}
      {codeActions && (
        <CodeMenu code={codeActions.code} x={codeActions.x} y={codeActions.y}
          onClose={() => setCodeActions(null)} />
      )}
      {menu && !menu.island && !menu.halo && menu.sel.length > 0 && (
        <div ref={menuRef} className="ctxmenu mapMenu" onKeyDown={menuArrows} style={{ left: menu.x, top: menu.y, fontSize: sidebarFontSize }} role="menu">
          <button role="menuitem" onClick={() => { openInCodebook(menu.sel); setMenu(null); }}>
            Open {menu.sel.length === 1 ? menu.sel[0] : `${menu.sel.length} codes`} in Codebook
          </button>
          {/* only where its actions (merge, capsule) can land — the derived
              grouping views are read-only piles, so the panel would be a
              list of buttons that do nothing there */}
          {menu.sel.length === 1 && VIEWS[view].layout && (
            <button role="menuitem" onClick={() => { const c = menu.sel[0]; setMenu(null); openSimilar(c); }}>
              Find similar codes…
            </button>
          )}
          {view === "reconcile" && (
            <button role="menuitem"
              aria-label={`Ask the AI where ${menu.sel.length === 1 ? "this code belongs" : "these codes belong"}`}
              onClick={() => {
              setConfirmFocus({ codes: menu.sel, x: menu.x, y: menu.y }); setMenu(null);
            }}>
              <Icon name="sparkle" size={16} /> Where {menu.sel.length === 1 ? "does this code" : "do these codes"} belong…
            </button>
          )}
          {/* each view offers only the structural edit it can show */}
          {view === "defs" && (
            <button role="menuitem"
              onClick={() => { const sel = menu.sel; setMenu(null); setDescribeFor(sel); }}
              title="Drafts definitions from your excerpts. Asks before sending.">
              <Icon name="sparkle" size={16} /> Draft {menu.sel.length === 1 ? "definition" : `${menu.sel.length} definitions`}…
            </button>
          )}
          {view === "areas" && (
            <button role="menuitem" onClick={() => { const sel = menu.sel; setMenu(null); makeArea(sel); }}>
              {menu.sel.length === 1 ? "New area with this code" : `New area from these ${menu.sel.length} codes`}
            </button>
          )}
          {view === "areas" && (
            <button role="menuitem"
              onClick={() => { setConfirmArea({ codes: menu.sel, x: menu.x, y: menu.y }); setMenu(null); }}
              title="The AI only writes the name">
              <Icon name="sparkle" size={16} /> New area with AI name…
            </button>
          )}
          {menu.sel.length > 1 && view === "reconcile" && (
            <button role="menuitem" onClick={() => clusterSelection(menu.sel)}>
              Propose merging these {menu.sel.length} codes
            </button>
          )}
          {menu.sel.length > 1 && view === "themes" && (
            <button role="menuitem" onClick={() => groupSelection(menu.sel)}>
              Group {menu.sel.length} codes together
            </button>
          )}
          {menu.sel.length > 1 && slot !== null && <>
            <div className="mapMenuHead">Merge {menu.sel.length} into…</div>
            {menu.sel.map((c) => (
              <button key={c} role="menuitem" onClick={() => mergeSel(menu.sel, c)}>
                <span className="mapDot" style={{ background: codebook[c]?.color || "#999" }} /> {c}
              </button>
            ))}
          </>}
          {/* Last, under a rule: everything above is about the MAP — where a
              code sits, what it groups with, what it might merge into — and this
              leaves for the code's own menu, the one the sidebar row and a
              transcript's lane bar open. A door out of this menu belongs at the
              end of it, not among the things it does itself.
              One code only: every item behind it acts on a single code. */}
          {menu.sel.length === 1 && <>
            <div className="ctxdiv" />
            <button role="menuitem" onClick={() => {
              const c = menu.sel[0], { x, y } = menu;
              setMenu(null); setCodeActions({ code: c, x, y });
            }}>
              <Icon name="dots" size={16} /> More…
            </button>
          </>}
        </div>
      )}
    </div>
  );
}

export function CodeMapView() {
  return <ReactFlowProvider><MapInner /></ReactFlowProvider>;
}
