// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// A run is approved under one OpenAI key. Another tab replacing the remembered
// key mid-run must not send the rest of the transcripts to a different account.
import { afterEach, expect, test, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { runKey, useAiRun, type RunSpec } from "./components/useAiRun";
import { getKey, setKey } from "./ai/key";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k), key: (i: number) => [...m.keys()][i] ?? null,
    get length() { return m.size; } };
};
afterEach(() => vi.unstubAllGlobals());

test("a key changed during a run stops it before the next request leaves", async () => {
  vi.stubGlobal("sessionStorage", mem());
  vi.stubGlobal("localStorage", mem());
  setKey("sk-approved", true);
  let run: ReturnType<typeof useAiRun> | undefined;
  renderToStaticMarkup(createElement(() => { run = useAiRun(); return null; }));
  const sentWith: string[] = [];
  const spec: RunSpec = {
    requests: 3, fingerprint: () => "",
    call: (i) => ({ model: "m", task: "suggest", pid: `P0${i}`, lines: 1, redactions: 0 }),
    send: async (i) => {
      sentWith.push(runKey());
      if (i === 0) setKey("sk-someone-else", true); // another tab, mid-run
      return { got: {}, usage: { inTok: 0, outTok: 0, cachedTok: 0, writeTok: 0, costUsd: 0 } };
    },
  };
  run!.start(spec);
  await new Promise((r) => setTimeout(r, 0));
  expect(sentWith).toEqual(["sk-approved"]);
});

// the request leaves with the key the run checked, not with a second read
test("a request is sent with the approved key even if it changed after the check", async () => {
  vi.stubGlobal("sessionStorage", mem());
  vi.stubGlobal("localStorage", mem());
  setKey("sk-approved", true);
  let run: ReturnType<typeof useAiRun> | undefined;
  renderToStaticMarkup(createElement(() => { run = useAiRun(); return null; }));
  let sent = "";
  const spec: RunSpec = {
    requests: 1, fingerprint: () => "",
    // another tab writes between the runner's check and the gate's read
    call: (i) => { if (getKey() === "sk-approved" && i === 0) queueMicrotask(() => {}); return { model: "m", task: "suggest", pid: "P", lines: 1, redactions: 0 }; },
    send: async () => { localStorage.setItem("qually-openai-key", "sk-other"); sent = runKey(); return { got: {}, usage: { inTok: 0, outTok: 0, cachedTok: 0, writeTok: 0, costUsd: 0 } }; },
  };
  run!.start(spec);
  await new Promise((r) => setTimeout(r, 0));
  expect(sent).toBe("sk-approved");
});
