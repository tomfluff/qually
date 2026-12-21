// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { useSyncExternalStore } from "react";

// Below this width the code sidebar leaves the row and becomes a drawer over the
// transcript (layout.css carries the same number). A media query, so browser zoom
// trips it too: 200% on a 1280 screen is a 640 CSS px viewport, where a docked
// sidebar plus the minimap left the reading column about 90px wide.
// App reads it for the drawer, VideoDock to float a docked video while the
// sidebar is out of the row.
const NARROW = "(width < 960px)";
const subscribe = (cb: () => void) => {
  const m = window.matchMedia(NARROW);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};
const get = () => window.matchMedia(NARROW).matches;
export const useNarrow = () => useSyncExternalStore(subscribe, get);
