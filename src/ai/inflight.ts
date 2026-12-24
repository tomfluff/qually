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
// One entry per request (`qually-ai-inflight:<id>`): two tabs marking or
// clearing at once read-modify-wrote one shared object, and each could write
// back a copy without the other's newest mark. The one-object form an older
// build wrote is still read, and cleared from.
const K = "qually-ai-inflight";
const P = `${K}:`;

// A reload ends the request too, and its failure still reaches this page on the
// way out, sometimes in time to be saved: the same reload was then logged as
// "failed" or as "interrupted" by luck. While the page is going, the mark stands.
let going = false;
export const pageGoing = () => going;
if (typeof addEventListener === "function") {
  addEventListener("pagehide", () => { going = true; });
  addEventListener("pageshow", () => { going = false; });
}

export interface InflightCall { model: string; task: string; pid: string; lines: number; redactions: number; runId?: string }
interface Mark { project: string; at: string; call: InflightCall; tab?: string }

// Which tab sent it. sessionStorage outlives a reload but not the tab, so a
// reload finds its own marks, and a second tab opened on the same project
// does not take (and log as interrupted) a request the first is still waiting on.
// A DUPLICATED tab copies sessionStorage, id and all, so a live tab also keeps
// an alive flag under its id in localStorage, dropped as its page goes away: a
// page that finds its id still flagged is a duplicate of a tab that is open,
// and takes a new id. (A tab that crashed leaves the flag up; its marks are
// then taken as stale, after STALE_MS, like any other tab's.)
const TK = "qually-ai-tab";
const ALIVE = "qually-ai-alive:";
let mine = "";
const fresh = () => Math.random().toString(36).slice(2);
const tabId = (): string => {
  try {
    // claimed once per page: asked again, the page would find its own flag
    let t = sessionStorage.getItem(TK);
    if (mine && t === mine) return mine;
    if (!t || localStorage.getItem(ALIVE + t)) { t = fresh(); sessionStorage.setItem(TK, t); }
    const id = t;
    localStorage.setItem(ALIVE + id, "1");
    mine = id;
    if (typeof addEventListener === "function") {
      addEventListener("pagehide", () => { try { localStorage.removeItem(ALIVE + id); } catch { /* off */ } });
      // back from the back/forward cache: the page is live again
      addEventListener("pageshow", () => { try { localStorage.setItem(ALIVE + id, "1"); } catch { /* off */ } });
    }
    return id;
  } catch {
    // no storage: an id for this page's life, never empty (an empty tab
    // would read as a legacy mark any tab may take)
    return mine ||= fresh();
  }
};
// a mark from a tab that was closed mid-request is never claimed by that tab:
// past this age no request is still running, so any tab may record it
const STALE_MS = 15 * 60_000;

const parse = (v: string | null): unknown => { try { return JSON.parse(v ?? "null"); } catch { return null; } };
const read = (): Record<string, Mark> => {
  const out: Record<string, Mark> = {};
  try {
    const legacy = parse(localStorage.getItem(K));
    if (legacy && typeof legacy === "object") Object.assign(out, legacy);
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(P)) out[k.slice(P.length)] = parse(localStorage.getItem(k)) as Mark;
    }
  } catch { /* storage off: nothing to read */ }
  return out;
};

/** Mark a request as about to leave. Returns the id to clear it with. */
export function markInflight(project: string, call: InflightCall): string {
  const id = `${Date.now()}_${fresh()}`;
  try { localStorage.setItem(P + id, JSON.stringify({ project, at: new Date().toISOString(), call, tab: tabId() })); }
  catch { /* storage full or off: the log simply cannot learn of a reload */ }
  return id;
}

export function clearInflight(id: string): void {
  try {
    localStorage.removeItem(P + id);
    const legacy = parse(localStorage.getItem(K)) as Record<string, Mark> | null;
    if (!legacy || typeof legacy !== "object" || !(id in legacy)) return;
    delete legacy[id];
    if (Object.keys(legacy).length) localStorage.setItem(K, JSON.stringify(legacy));
    else localStorage.removeItem(K);
  } catch { /* storage off */ }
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
  for (const [id, m] of Object.entries(read())) if (m?.project === project) clearInflight(id);
}
