// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// A request that was on the wire when the page went away. The provenance log
// writes a row when a request completes, fails or is stopped — but a reload
// mid-request does none of those, and the transcript had left all the same. So
// each request is marked here, synchronously, before it is sent, and cleared
// once its row is written. A mark still here at the next boot is a request the
// log never heard about; it goes in as "interrupted" when its project is next
// opened, at boot or by a switch. Nothing is re-sent.
// localStorage, not the store: the store saves on a debounce, and a reload
// inside that window is exactly the case this is for.
const K = "qually-ai-inflight";

export interface InflightCall { model: string; task: string; pid: string; lines: number; redactions: number; runId?: string }
interface Mark { project: string; at: string; call: InflightCall; tab?: string }

// Which tab sent it. sessionStorage outlives a reload but not the tab, so a
// reload finds its own marks, and a second tab opened on the same project
// does not take (and log as interrupted) a request the first is still waiting on.
// shortcut: a duplicated tab copies sessionStorage, so it shares the id and can
// claim the original's live mark; a BroadcastChannel ping would tell them apart.
const TK = "qually-ai-tab";
let memTab = "";
const tabId = (): string => {
  try {
    let t = sessionStorage.getItem(TK);
    if (!t) { t = Math.random().toString(36).slice(2); sessionStorage.setItem(TK, t); }
    return t;
  } catch {
    // no sessionStorage: an id for this page's life, never empty (an empty
    // tab would read as a legacy mark any tab may take)
    return memTab ||= Math.random().toString(36).slice(2);
  }
};
// a mark from a tab that was closed mid-request is never claimed by that tab:
// past this age no request is still running, so any tab may record it
const STALE_MS = 15 * 60_000;

const read = (): Record<string, Mark> => {
  try { return JSON.parse(localStorage.getItem(K) ?? "{}") ?? {}; } catch { return {}; }
};
const write = (m: Record<string, Mark>) => {
  try {
    if (Object.keys(m).length) localStorage.setItem(K, JSON.stringify(m));
    else localStorage.removeItem(K);
  } catch { /* storage full or off: the log simply cannot learn of a reload */ }
};

/** Mark a request as about to leave. Returns the id to clear it with. */
export function markInflight(project: string, call: InflightCall): string {
  const id = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  write({ ...read(), [id]: { project, at: new Date().toISOString(), call, tab: tabId() } });
  return id;
}

export function clearInflight(id: string): void {
  const m = read();
  if (!(id in m)) return;
  delete m[id];
  write(m);
}

/** The marks this project left behind. They stay until cleared (clearInflight)
    once the rows that log them are saved: a save that fails, or a reload
    before it lands, must leave them for the next open. */
export function takeInflight(project: string, now = Date.now()): { id: string; at: string; call: InflightCall }[] {
  const tab = tabId();
  // hand-editable storage: an entry that is not a mark is skipped, not thrown on
  return Object.entries(read()).filter(([, v]) => v?.project === project
    && (!v.tab || v.tab === tab || !(now - Date.parse(v.at) < STALE_MS)))
    .map(([id, v]) => ({ id, at: v.at, call: v.call }));
}

/** a deleted project's marks go with it, whichever tab left them */
export function dropInflight(project: string): void {
  const m = read();
  const gone = Object.keys(m).filter((id) => m[id]?.project === project);
  for (const id of gone) delete m[id];
  if (gone.length) write(m);
}
