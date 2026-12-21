// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Inlined Tabler icon paths (MIT) — kept offline, no CDN (constraint #1).
const PATHS: Record<string, { d: string[]; fill?: boolean }> = {
  "arrow-up": { d: ["M12 5l0 14", "M18 11l-6 -6", "M6 11l6 -6"] },
  "arrow-down": { d: ["M12 5l0 14", "M18 13l-6 6", "M6 13l6 6"] },
  "chevron-up": { d: ["M6 15l6 -6l6 6"] },
  "chevron-down": { d: ["M6 9l6 6l6 -6"] },
  check: { d: ["M5 12l5 5l10 -10"] },
  // the video's dock toggle: the arrow points INTO the sidebar to dock, OUT of it to float
  "dock-in": { d: ["M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z", "M9 4v16", "M15 10l-2 2l2 2"] },
  "dock-out": { d: ["M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z", "M9 4v16", "M14 10l2 2l-2 2"] },
  plus: { d: ["M12 5v14", "M5 12h14"] },
  "chevron-left": { d: ["M15 6l-6 6l6 6"] },
  "chevron-right": { d: ["M9 6l6 6l-6 6"] },
  play: { d: ["M7 4v16l13 -8z"], fill: true },
  pip: { d: ["M11 19h-6a2 2 0 0 1 -2 -2v-10a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v4", "M14 14m0 1a1 1 0 0 1 1 -1h5a1 1 0 0 1 1 1v3a1 1 0 0 1 -1 1h-5a1 1 0 0 1 -1 -1z"] },
  pause: { d: ["M6 5h4v14h-4z", "M14 5h4v14h-4z"], fill: true },
  refresh: { d: ["M20 11a8.1 8.1 0 0 0 -15.5 -2m-.5 -4v4h4", "M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4"] },
  undo: { d: ["M9 14l-4 -4l4 -4", "M5 10h11a4 4 0 1 1 0 8h-1"] },
  redo: { d: ["M15 14l4 -4l-4 -4", "M19 10h-11a4 4 0 1 0 0 8h1"] },
  pencil: { d: ["M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4z", "M13.5 6.5l4 4"] },
  // tabler "brackets" — the substitution toggle: square brackets, the mark itself
  brackets: { d: ["M9 3h-5v18h5", "M15 3h5v18h-5"] },
  // tabler "replace" — two swapped boxes: the find-and-replace toggle
  replace: { d: [
    "M3 4a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1z",
    "M15 16a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1z",
    "M21 11v-3a2 2 0 0 0 -2 -2h-6l3 3m0 -6l-3 3",
    "M3 13v3a2 2 0 0 0 2 2h6l-3 -3m0 6l3 -3",
  ] },
  // tabler "filter" — the search filter: which lines the query may look at
  filter: { d: ["M4 4h16v2.172a2 2 0 0 1 -.586 1.414l-4.414 4.414v7l-6 2v-8.5l-4.48 -4.928a2 2 0 0 1 -.52 -1.345v-2.227z"] },
  text: { d: ["M4 6h16", "M4 12h10", "M4 18h14"] },
  droplet: { d: ["M6.8 11a6 6 0 1 0 10.4 0l-5.2 -9l-5.2 9"] },
  pin: { d: ["M9 4v6l-2 4v2h10v-2l-2 -4v-6", "M12 16v5", "M8 4h8"] },
  merge: { d: ["M7 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0", "M7 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0", "M17 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0", "M7 8v8", "M7 8a4 4 0 0 0 4 4h4"] },
  // Tabler "archive" — set aside, not thrown away
  archive: { d: ["M3 4m0 2a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v1a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z", "M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-9", "M10 13h4"] },
  trash: { d: ["M4 7h16", "M10 11v6", "M14 11v6", "M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2 -2l1 -12", "M9 7v-3a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3"] },
  copy: { d: ["M8 8m0 2a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2z", "M16 8v-2a2 2 0 0 0 -2 -2h-8a2 2 0 0 0 -2 2v8a2 2 0 0 0 2 2h2"] },
  x: { d: ["M18 6l-12 12", "M6 6l12 12"] },
  search: { d: ["M10 10m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0", "M21 21l-6 -6"] },
  list: { d: ["M9 6l11 0", "M9 12l11 0", "M9 18l11 0", "M5 6l0 .01", "M5 12l0 .01", "M5 18l0 .01"] },
  "library-plus": { d: ["M13 19h-6a2 2 0 0 1 -2 -2v-10a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v5", "M9 5v14", "M16 19h6", "M19 16v6"] },
  "file-text": { d: ["M14 3v4a1 1 0 0 0 1 1h4", "M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2z", "M9 9l1 0", "M9 13l6 0", "M9 17l6 0"] },
  folder: { d: ["M5 4h4l3 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2"] },
  upload: { d: ["M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2", "M7 9l5 -5l5 5", "M12 4l0 12"] },
  github: { d: ["M9 19c-4.3 1.4 -4.3 -2.5 -6 -3m12 5v-3.5c0 -1 .1 -1.4 -.5 -2c2.8 -.3 5.5 -1.4 5.5 -6a4.6 4.6 0 0 0 -1.3 -3.2a4.2 4.2 0 0 0 -.1 -3.2s-1.1 -.3 -3.5 1.3a12.3 12.3 0 0 0 -6.2 0c-2.4 -1.6 -3.5 -1.3 -3.5 -1.3a4.2 4.2 0 0 0 -.1 3.2a4.6 4.6 0 0 0 -1.3 3.2c0 4.6 2.7 5.7 5.5 6c-.6 .6 -.6 1.2 -.5 2v3.5"] },
  download: { d: ["M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2", "M7 11l5 5l5 -5", "M12 4l0 12"] },
  sparkle: { d: ["M16 18a2 2 0 0 1 2 2a2 2 0 0 1 2 -2a2 2 0 0 1 -2 -2a2 2 0 0 1 -2 2zm0 -12a2 2 0 0 1 2 2a2 2 0 0 1 2 -2a2 2 0 0 1 -2 -2a2 2 0 0 1 -2 2zm-7 12a6 6 0 0 1 6 -6a6 6 0 0 1 -6 -6a6 6 0 0 1 -6 6a6 6 0 0 1 6 6z"] },
  eye: { d: ["M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0", "M21 12c-2.4 4 -5.4 6 -9 6c-3.6 0 -6.6 -2 -9 -6c2.4 -4 5.4 -6 9 -6c3.6 0 6.6 2 9 6"] },
  "eye-off": { d: ["M10.585 10.587a2 2 0 0 0 2.829 2.828", "M16.681 16.673a8.717 8.717 0 0 1 -4.681 1.327c-3.6 0 -6.6 -2 -9 -6c1.272 -2.12 2.712 -3.678 4.32 -4.674m2.86 -1.146a9.055 9.055 0 0 1 1.82 -.18c3.6 0 6.6 2 9 6c-.666 1.11 -1.379 2.067 -2.138 2.87", "M3 3l18 18"] },
  target: { d: ["M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0", "M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0", "M12 3l0 2", "M12 19l0 2", "M3 12l2 0", "M19 12l2 0"] },
  settings: { d: ["M10.325 4.317c.426 -1.756 2.924 -1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543 -.94 3.31 .826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756 .426 1.756 2.924 0 3.35a1.724 1.724 0 0 0 -1.066 2.573c.94 1.543 -.826 3.31 -2.37 2.37a1.724 1.724 0 0 0 -2.572 1.065c-.426 1.756 -2.924 1.756 -3.35 0a1.724 1.724 0 0 0 -2.573 -1.066c-1.543 .94 -3.31 -.826 -2.37 -2.37a1.724 1.724 0 0 0 -1.065 -2.572c-1.756 -.426 -1.756 -2.924 0 -3.35a1.724 1.724 0 0 0 1.066 -2.573c-.94 -1.543 .826 -3.31 2.37 -2.37c1 .608 2.296 .07 2.572 -1.065z", "M9 12a3 3 0 1 0 6 0a3 3 0 0 0 -6 0"] },
  help: { d: ["M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0", "M12 17l0 .01", "M12 13.5a1.5 1.5 0 0 1 1 -1.5a2.6 2.6 0 1 0 -3 -4"] },
  "eye-dotted": { d: ["M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0", "M21 12h.01", "M3 12h.01", "M5 15h.01", "M5 9h.01", "M19 15h.01", "M12 18h.01", "M12 6h.01", "M8 17h.01", "M8 7h.01", "M16 17h.01", "M16 7h.01", "M19 9h.01"] },
  "alert-triangle": { d: ["M12 9v4", "M10.363 3.591l-8.106 13.534a1.914 1.914 0 0 0 1.636 2.871h16.214a1.914 1.914 0 0 0 1.636 -2.87l-8.106 -13.536a1.914 1.914 0 0 0 -3.274 0z", "M12 16h.01"] },
  "file-plus": { d: ["M14 3v4a1 1 0 0 0 1 1h4", "M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2z", "M12 11l0 6", "M9 14l6 0"] },
  "grip-horizontal": { d: ["M5 9h.01", "M5 15h.01", "M12 9h.01", "M12 15h.01", "M19 9h.01", "M19 15h.01"] },
  "arrows-exchange": { d: ["M7 10h14l-4 -4", "M17 14h-14l4 4"] },
  reload: { d: ["M19.933 13.041a8 8 0 1 1 -9.925 -8.788c3.899 -1 7.935 1.007 9.425 4.747", "M20 4v5h-5"]},
  bookmark: { d: ["M18 7v14l-6 -4l-6 4v-14a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4z"] },
  dots: { d: ["M5 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0", "M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0", "M19 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"] },
  notes: { d: ["M5 3m0 2a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2z", "M9 7l6 0", "M9 11l6 0", "M9 15l4 0"] },
  "layout-grid": { d: ["M4 4m0 1a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1z", "M14 4m0 1a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1z", "M4 14m0 1a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1z", "M14 14m0 1a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1z"] },
  // Tabler's box-align-bottom-left, verbatim. The dots and the box mirror
  // exactly on both axes, so the other three corners are this one flipped
  // in CSS (.mapCornerPick) rather than three near-identical copies.
  "box-align-corner": { d: ["M5 13h5a1 1 0 0 1 1 1v5a1 1 0 0 1 -1 1h-5a1 1 0 0 1 -1 -1v-5a1 1 0 0 1 1 -1",
    "M4 9v.01", "M4 4v.01", "M9 4v.01", "M15 4v.01", "M15 20v.01", "M20 4v.01", "M20 9v.01", "M20 15v.01", "M20 20v.01"] },
  "message-2": { d: ["M8 9h8", "M8 13h6", "M18 4a3 3 0 0 1 3 3v8a3 3 0 0 1 -3 3h-5l-5 3v-3h-2a3 3 0 0 1 -3 -3v-8a3 3 0 0 1 3 -3h12z"] }
};

export function Icon({ name, size = 18 }: { name: keyof typeof PATHS; size?: number }) {
  const { d, fill } = PATHS[name];
  return (
    // decorative by contract: every icon here sits beside a label, or in a
    // button that names itself with aria-label/title. Hidden from the a11y
    // tree so it can never become half of an accessible name.
    <svg className="icn" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24"
      fill={fill ? "currentColor" : "none"} stroke={fill ? "none" : "currentColor"}
      strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"
      style={{ display: "block" }}>
      {d.map((p, i) => <path key={i} d={p} />)}
    </svg>
  );
}

// The count icons beside a code name: 0.8 of the panel text so the glyph reads as
// an annotation, floored at 12px — a 10px glyph is the unreadable-swatch failure
// mode this product exists to avoid.
export const countIconSize = (fs: number) => Math.max(12, Math.round(fs * 0.8));
