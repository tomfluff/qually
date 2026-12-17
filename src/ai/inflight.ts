// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// A request that was on the wire when the page went away. The provenance log
// writes a row when a request completes, fails or is stopped — but a reload
// mid-request does none of those, and the transcript had left all the same. So
// each request is marked here, synchronously, before it is sent, and cleared
// once its row is written. A mark still here at the next boot is a request the
// log never heard about; it goes in as "interrupted". Nothing is re-sent.
// localStorage, not the store: the store saves on a debounce, and a reload
// inside that window is exactly the case this is for.
const K = "qually-ai-inflight";

export interface InflightCall { model: string; task: string; pid: string; lines: number; redactions: number; runId?: string }
interface Mark { project: string; at: string; call: InflightCall }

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
  write({ ...read(), [id]: { project, at: new Date().toISOString(), call } });
  return id;
}

export function clearInflight(id: string): void {
  const m = read();
  if (!(id in m)) return;
  delete m[id];
  write(m);
}

/** The marks this project left behind, removed as they are handed over. */
export function takeInflight(project: string): { at: string; call: InflightCall }[] {
  const m = read();
  const mine = Object.entries(m).filter(([, v]) => v.project === project);
  for (const [id] of mine) delete m[id];
  if (mine.length) write(m);
  return mine.map(([, v]) => ({ at: v.at, call: v.call }));
}
