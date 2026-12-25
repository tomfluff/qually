// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Several projects in one browser, through the real store and the real
// IndexedDB adapter over an in-memory IndexedDB: the upgrade from a single
// saved project, and every move between projects landing each project's
// writes under its own key.
import { afterEach, expect, it, vi } from "vitest";

const FIRST = "coding-app-state";

interface Faults {
  broken?: Set<string>;       // reads of these keys fail
  failing?: Set<string>;      // writes (put/delete) of these keys fail, and their transaction with them
  full?: boolean;             // a full disk: every put fails, deletes still work
  slow?: Map<string, number>; // reads AND writes of these keys answer after this many ms
}

// One Map behind a minimal IndexedDB: values are cloned in and out like the
// real thing; transactions run one at a time in the order they were created
// (as overlapping ones on one object store do), their requests in order, one
// microtask each. A failed write fails its whole transaction and lands nothing.
function fakeIdb(data: Map<string, unknown>, f: Faults = {}) {
  let last: Promise<void> = Promise.resolve();
  const db = {
    onclose: null,
    transaction: () => {
      const tx: Record<string, unknown> & { oncomplete?: () => void; onerror?: () => void } = { error: null };
      const after = last;
      let finished!: () => void;
      last = new Promise<void>((res) => { finished = res; });
      let open = 0, failed = false;
      const staged: (() => void)[] = [];
      const req = (fn: () => unknown, ms = 0) => {
        open++;
        const r: { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
        const answer = () => {
          try { r.result = fn(); r.onsuccess?.(); } catch (e) { failed = true; r.error = e; r.onerror?.(); }
          if (--open === 0) queueMicrotask(() => {
            finished();
            if (failed) { tx.error = new DOMException("write failed", "QuotaExceededError"); tx.onerror?.(); return; }
            staged.forEach((w) => w());
            tx.oncomplete?.();
          });
        };
        void after.then(() => { if (ms) setTimeout(answer, ms); else queueMicrotask(answer); });
        return r;
      };
      const write = (k: string, w: () => void, put = true) => req(() => {
        if (f.failing?.has(k) || (put && f.full)) throw new DOMException("write failed", "QuotaExceededError");
        staged.push(w);
      }, f.slow?.get(k));
      const store = {
        get: (k: string) => req(() => {
          if (f.broken?.has(k)) throw new DOMException("unreadable", "UnknownError");
          return structuredClone(data.get(k));
        }, f.slow?.get(k)),
        getAllKeys: () => req(() => [...data.keys()]),
        put: (v: unknown, k: string) => { const c = structuredClone(v); return write(k, () => data.set(k, c)); },
        delete: (k: string) => write(k, () => data.delete(k), false),
      };
      tx.objectStore = () => store;
      return tx;
    },
  };
  return {
    open: () => {
      const r: { result?: unknown; onsuccess?: () => void } = {};
      queueMicrotask(() => { r.result = db; r.onsuccess?.(); });
      return r;
    },
  } as unknown as IDBFactory;
}

const envelope = (name: string, speaker: string) => ({
  version: 0,
  state: {
    transcripts: { P01: { lines: [{ id: 1, ts: "", speaker, text: `${name} talking` }] } },
    segments: [], codebook: {}, extSegRows: [], tabs: ["P01"], active: "P01",
    hotbar: { mode: "auto", pinned: [] }, video: {},
    ui: { fontSize: 18, speakerColors: { [speaker]: "#aa0000" } },
    ai: { model: "gpt-5", redactTerms: [name], lenses: ["transcription"] },
    projectName: name,
  },
});
const nameAt = (data: Map<string, unknown>, key: string) =>
  (data.get(key) as { state: { projectName: string } } | undefined)?.state.projectName;

// a fresh page load over `data` (fake timers on): new modules, the store hydrated
async function boot(data: Map<string, unknown>, faults?: Faults, ls = new Map<string, string>()) {
  vi.resetModules();
  vi.stubGlobal("indexedDB", fakeIdb(data, faults));
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => { ls.set(k, v); },
    removeItem: (k: string) => { ls.delete(k); },
  });
  const { useStore } = await import("./state/store");
  const persistence = await import("./state/persistence");
  const projects = await import("./state/projects");
  const scroll = await import("./scrollMemory");
  while (!useStore.persist.hasHydrated()) await vi.advanceTimersByTimeAsync(100);
  return { useStore, ...persistence, ...projects, ...scroll, s: () => useStore.getState() };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("upgrading keeps the one saved project, untouched, as the first in the list", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]);
  const before = structuredClone(data.get(FIRST));
  const app = await boot(data);
  expect(app.s().projectName).toBe("Study A");
  expect(app.activeKey()).toBe(FIRST);
  expect((await app.listProjects()).map((p) => p.key)).toEqual([FIRST]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(data.get(FIRST)).toEqual(before); // booting wrote nothing over it

  // leaving it for a new project saves it under its own key, named in the list
  await app.createProject();
  const list = await app.listProjects();
  expect(list).toHaveLength(2);
  expect(list[0]).toMatchObject({ key: FIRST, name: "Study A", transcripts: 1 });
  expect(nameAt(data, FIRST)).toBe("Study A");
  expect(Object.keys(app.s().transcripts)).toEqual([]);
});

it("a switch mid-debounce lands each project's edits under its own key", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]);
  let app = await boot(data);
  await app.createProject();
  const b = app.activeKey();
  app.s().setProjectName("Study B");
  app.s().setUi({ fontSize: 22 });          // personal: follows the person
  app.rememberScroll("P01", { index: 7, delta: 0 });
  // no timers advanced: B's write is still pending when we leave
  await app.switchProject(FIRST);
  expect(nameAt(data, b)).toBe("Study B");  // flushed under B's key, not A's
  expect(nameAt(data, FIRST)).toBe("Study A");
  expect(app.s().projectName).toBe("Study A");
  expect(Object.keys(app.s().transcripts)).toEqual(["P01"]);
  expect(app.s().ui.speakerColors).toEqual({ Ann: "#aa0000" }); // the study's own speaker map
  expect(app.s().ui.fontSize).toBe(22);
  expect(app.s().ai.redactTerms).toEqual(["Study A"]);
  expect(app.savedScroll.P01).toBeUndefined(); // B's reading position stays B's

  await vi.advanceTimersByTimeAsync(1000);
  expect(nameAt(data, FIRST)).toBe("Study A");
  expect(nameAt(data, b)).toBe("Study B");

  await app.switchProject(b);
  expect(app.s().projectName).toBe("Study B");
  expect(app.s().transcripts).toEqual({});  // nothing of A leaked in
  expect(app.s().ui.speakerColors).toEqual({});
  expect(app.savedScroll.P01).toEqual({ index: 7, delta: 0 });

  // a reload opens the project you were last in
  await vi.advanceTimersByTimeAsync(1000);
  app = await boot(data);
  expect(app.activeKey()).toBe(b);
  expect(app.s().projectName).toBe("Study B");
});

it("rapid switches run in order and end on the last one", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]);
  const app = await boot(data);
  await app.createProject();
  const b = app.activeKey();
  app.s().setProjectName("Study B");
  await app.createProject();
  const c = app.activeKey();
  app.s().setProjectName("Study C");
  await Promise.all([app.switchProject(FIRST), app.switchProject(b), app.switchProject(c), app.switchProject(b)]);
  expect(app.activeKey()).toBe(b);
  expect(app.s().projectName).toBe("Study B");
  await vi.advanceTimersByTimeAsync(1000);
  expect([nameAt(data, FIRST), nameAt(data, b), nameAt(data, c)]).toEqual(["Study A", "Study B", "Study C"]);
});

it("deleting: another project keeps its pending edit; the open one moves on; the last leaves a fresh one", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]);
  const app = await boot(data);
  await app.createProject();
  const b = app.activeKey();
  app.s().setProjectName("Study B");
  await vi.advanceTimersByTimeAsync(1000);
  await app.createProject();
  const c = app.activeKey();
  app.s().setProjectName("Study C");
  await vi.advanceTimersByTimeAsync(1000);
  await app.switchProject(b);
  await vi.advanceTimersByTimeAsync(10);   // B is now the most recently used

  app.s().setProjectNotes("pending in B"); // still in the debounce when C goes
  await app.deleteProject(c);
  expect(data.has(c)).toBe(false);
  expect((await app.listProjects()).map((p) => p.key)).toEqual([FIRST, b]);
  await vi.advanceTimersByTimeAsync(1000);
  expect((data.get(b) as { state: { projectNotes: string } }).state.projectNotes).toBe("pending in B");
  expect(data.has(c)).toBe(false);          // and nothing resurrected it

  await app.deleteProject(b);               // the open one: lands on A
  expect(app.activeKey()).toBe(FIRST);
  expect(app.s().projectName).toBe("Study A");
  await vi.advanceTimersByTimeAsync(1000);
  expect(data.has(b)).toBe(false);

  await app.deleteProject(FIRST);           // the only one: a fresh, empty project
  await vi.advanceTimersByTimeAsync(1000);
  expect(data.has(FIRST)).toBe(false);
  const left = await app.listProjects();
  expect(left).toHaveLength(1);
  expect(left[0].key).not.toBe(FIRST);
  expect(app.s().projectName).toBe("Untitled project"); // numbered among what is left: nothing
  expect(app.s().transcripts).toEqual({});
});

it("an older envelope missing fields opens without the last project's in their place", async () => {
  vi.useFakeTimers();
  const old = envelope("Study X", "Xan") as { state: Record<string, unknown> };
  delete old.state.projectName;
  old.state.ui = { fontSize: 18 }; // written before the speaker map existed
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, old]]);
  const app = await boot(data);
  app.s().setProjectNotes("A's notes");
  await app.switchProject(`${FIRST}:x`);
  expect(app.s().projectName).toBe("");
  expect(app.s().projectNotes).toBe("");
  expect(app.s().ui.speakerColors).toEqual({});
  expect(app.s().transcripts.P01.lines[0].text).toBe("Study X talking");
});

it("a project that can't be read is never entered", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")],
    [`${FIRST}:x`, envelope("Study X", "Xan")]]);
  const app = await boot(data, { broken: new Set([`${FIRST}:x`]) });
  await expect(app.switchProject(`${FIRST}:x`)).rejects.toThrow();
  expect(app.activeKey()).toBe(FIRST);
  expect(app.s().projectName).toBe("Study A");
  app.s().setProjectName("Study A2");
  await vi.advanceTimersByTimeAsync(1000);
  expect(nameAt(data, FIRST)).toBe("Study A2");
  expect(nameAt(data, `${FIRST}:x`)).toBe("Study X");
});

it("a project that reads but won't load is never entered either", async () => {
  vi.useFakeTimers();
  const bad = envelope("Study X", "Xan") as { state: Record<string, unknown> };
  bad.state.segments = null; // migrateState throws on it
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, bad]]);
  const before = structuredClone(bad);
  const app = await boot(data);
  app.positioned.add("P01"); // the open transcript has placed itself
  await expect(app.switchProject(`${FIRST}:x`)).rejects.toThrow();
  expect(app.activeKey()).toBe(FIRST);
  expect(app.positioned.has("P01")).toBe(true); // so its scrolling keeps being saved
  app.s().setProjectName("Study A2"); // must land on A, not over X
  await vi.advanceTimersByTimeAsync(1000);
  expect(nameAt(data, FIRST)).toBe("Study A2");
  expect(data.get(`${FIRST}:x`)).toEqual(before);
});

it("a project whose save fails is not left, and nothing of it is lost", async () => {
  vi.useFakeTimers();
  const failing = new Set<string>();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, envelope("Study X", "Xan")]]);
  const app = await boot(data, { failing });
  failing.add(FIRST);
  app.s().setProjectName("Study A2");
  await expect(app.switchProject(`${FIRST}:x`)).rejects.toThrow(/couldn't be saved/);
  await expect(app.createProject()).rejects.toThrow(/couldn't be saved/);
  expect(app.activeKey()).toBe(FIRST);
  expect(app.s().projectName).toBe("Study A2"); // still in memory, still yours
  expect(app.s().saveFailed).toBe(true);
  failing.clear();
  await app.switchProject(`${FIRST}:x`);
  expect(nameAt(data, FIRST)).toBe("Study A2");
  expect(app.s().projectName).toBe("Study X");
});

it("a delete that fails says so, and the project stays", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, envelope("Study X", "Xan")]]);
  const app = await boot(data, { failing: new Set([`${FIRST}:x`]) });
  await expect(app.deleteProject(`${FIRST}:x`)).rejects.toThrow();
  expect((await app.listProjects()).map((p) => p.key)).toEqual([FIRST, `${FIRST}:x`]);
  expect(nameAt(data, `${FIRST}:x`)).toBe("Study X");
});

it("a boot read that times out never reopens saving under another project's key", async () => {
  vi.useFakeTimers();
  // the index names a project with no envelope; the legacy copy holds A
  const data = new Map<string, unknown>([["qually-projects", { active: `${FIRST}:b`, meta: {} }]]);
  const ls = new Map([[FIRST, JSON.stringify(envelope("Study A", "Ann"))]]);
  const app = await boot(data, { slow: new Map([["qually-projects", 4000]]) }, ls);
  expect(app.s().projectName).toBe("Study A"); // the legacy copy keeps the workspace usable
  await vi.advanceTimersByTimeAsync(10_000);  // ...and the late answers arrive
  app.s().setProjectName("Study A2");
  await vi.advanceTimersByTimeAsync(1000);
  expect(data.has(`${FIRST}:b`)).toBe(false);
  expect(data.has(FIRST)).toBe(false);        // nor over a newer copy it could not see
  expect(app.projectsAvailable()).toBe(false);
});

it("a file still being read when the project changes is not imported into the next one", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, envelope("Study X", "Xan")]]);
  const app = await boot(data);
  const csv = "line_id,speaker,text\n1,Ann,late words\n";
  const file = { name: "P09.csv", text: () => new Promise<string>((r) => setTimeout(() => r(csv), 200)) } as File;
  const imp = app.s().importFiles([file]);
  imp.catch(() => { /* asserted below */ });
  await app.switchProject(`${FIRST}:x`);
  await vi.advanceTimersByTimeAsync(300);
  await expect(imp).rejects.toThrow(/project changed/);
  expect(Object.keys(app.s().transcripts)).toEqual(["P01"]);
  await vi.advanceTimersByTimeAsync(1000);
  const tr = (k: string) => Object.keys((data.get(k) as { state: { transcripts: object } }).state.transcripts);
  expect([tr(FIRST), tr(`${FIRST}:x`)]).toEqual([["P01"], ["P01"]]);
});

it("an AI request still out holds the project where it is", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, envelope("Study X", "Xan")]]);
  const app = await boot(data);
  vi.stubGlobal("fetch", () => new Promise(() => { /* never answers */ }));
  const { callJson } = await import("./ai/openai");
  void callJson({ key: "k", model: "m", system: "", user: "", schemaName: "s", schema: {} });
  await expect(app.switchProject(`${FIRST}:x`)).rejects.toThrow(/AI run is still going/);
  expect(app.activeKey()).toBe(FIRST);
});

it("an AI request started while the project is being saved still holds it", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, envelope("Study X", "Xan")]]);
  const app = await boot(data, { slow: new Map([[FIRST, 100]]) });
  const sw = app.switchProject(`${FIRST}:x`);
  sw.catch(() => { /* asserted below */ });
  await vi.advanceTimersByTimeAsync(50);    // the outgoing save is still landing
  vi.stubGlobal("fetch", () => new Promise(() => { /* never answers */ }));
  const { callJson } = await import("./ai/openai");
  void callJson({ key: "k", model: "m", system: "", user: "", schemaName: "s", schema: {} });
  await vi.advanceTimersByTimeAsync(200);
  await expect(sw).rejects.toThrow(/AI run is still going/);
  expect(app.activeKey()).toBe(FIRST);
});

it("edits made while the outgoing save lands are saved too before leaving — or the move stops", async () => {
  vi.useFakeTimers();
  const failing = new Set<string>();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, envelope("Study X", "Xan")]]);
  const app = await boot(data, { failing, slow: new Map([[FIRST, 100]]) });
  const sw = app.switchProject(`${FIRST}:x`);
  sw.catch(() => { /* asserted below */ });
  await vi.advanceTimersByTimeAsync(50);
  app.s().setProjectName("Study A2");       // lands after the snapshot being saved
  await vi.advanceTimersByTimeAsync(75);    // that save is done; the next is on its way
  failing.add(FIRST);                       // ...and fails
  await vi.advanceTimersByTimeAsync(200);
  await expect(sw).rejects.toThrow(/couldn't be saved/);
  expect(app.activeKey()).toBe(FIRST);
  expect(app.s().projectName).toBe("Study A2");
});

it("an edit the debounce sends while the outgoing save lands must land too before leaving", async () => {
  vi.useFakeTimers();
  const failing = new Set<string>();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, envelope("Study X", "Xan")]]);
  const app = await boot(data, { failing, slow: new Map([[FIRST, 600]]) });
  const sw = app.switchProject(`${FIRST}:x`);
  sw.catch(() => { /* asserted below */ });
  await vi.advanceTimersByTimeAsync(50);
  app.s().setProjectName("Study A2");       // its debounce fires at ~550, mid-save
  await vi.advanceTimersByTimeAsync(650);   // first save landed at ~600; the timer's is out
  failing.add(FIRST);                       // ...and that one fails
  await vi.advanceTimersByTimeAsync(1000);
  await expect(sw).rejects.toThrow(/couldn't be saved/);
  expect(app.activeKey()).toBe(FIRST);
  expect(app.s().projectName).toBe("Study A2");
});

it("an import whose last read fails after the project changed leaves the next project alone", async () => {
  vi.useFakeTimers();
  const x = envelope("Study X", "Xan") as { state: Record<string, unknown> };
  x.state.segments = [{ sid: 1, pid: "P01", start: 1, end: 1, code: "c", proposedBy: "(default)", status: "accepted", notes: "" }];
  x.state.codebook = { c: { color: "#336699", def: "", status: "candidate" } };
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, x]]);
  const app = await boot(data);
  const file = { name: "P09.csv",
    text: () => new Promise<string>((_, rej) => setTimeout(() => rej(new Error("unreadable")), 200)) } as File;
  const imp = app.s().importFiles([file]);
  imp.catch(() => { /* asserted below */ });
  await app.switchProject(`${FIRST}:x`);
  await vi.advanceTimersByTimeAsync(300);
  await expect(imp).rejects.toThrow(/project changed/);
  expect(app.s().pendingImportSign).toBeNull();
});

it("on a full disk the open project can still be deleted — the last one, or with others", async () => {
  vi.useFakeTimers();
  const faults: Faults = {};
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, envelope("Study X", "Xan")]]);
  const app = await boot(data, faults);
  faults.full = true;
  app.s().setProjectName("Study A2");       // unsaveable now
  await app.deleteProject(FIRST);           // with another to go to
  expect(data.has(FIRST)).toBe(false);
  expect(app.s().projectName).toBe("Study X");
  await app.deleteProject(`${FIRST}:x`);    // and the last one
  expect(data.has(`${FIRST}:x`)).toBe(false);
  expect(app.s().transcripts).toEqual({});
});

// The crash screen's reset (or a failed pointer write) can leave the index on
// a project that is gone while the first project survives only as its legacy
// localStorage copy: that copy is a saved project too, and boot must open it
// rather than a blank workspace.
it("a pointer to a gone project falls back to a first project kept only as its legacy copy", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([["qually-projects", { active: `${FIRST}:b`, meta: {} }]]);
  const ls = new Map([[FIRST, JSON.stringify(envelope("Study A", "Ann"))]]);
  const app = await boot(data, undefined, ls);
  expect(app.activeKey()).toBe(FIRST);
  expect(app.s().projectName).toBe("Study A");
  expect(Object.keys(app.s().transcripts)).toEqual(["P01"]);
});

// ...but only a copy that can be read: an unparseable one ranked first would
// boot blank with saving on, hiding a good project behind the menu
it.each([
  ["unparseable", "{broken json"],
  ["a state that is an array", JSON.stringify({ version: 0, state: [] })],
  ["a state whose segments aren't a list", JSON.stringify({ version: 0, state: { transcripts: {}, segments: null } })],
  ["a state whose codebook is null", JSON.stringify({ version: 0, state: { transcripts: {}, segments: [], codebook: null } })],
])("a legacy copy (%s) never outranks a project IndexedDB holds, however recently it was used", async (_what, raw) => {
  vi.useFakeTimers();
  const b = `${FIRST}:b`;
  const data = new Map<string, unknown>([
    ["qually-projects", { active: `${FIRST}:gone`, meta: {
      [FIRST]: { name: "Study A", transcripts: 1, used: 100 },
      [b]: { name: "Study B", transcripts: 1, used: 10 },
    } }],
    [b, envelope("Study B", "Ben")],
  ]);
  const ls = new Map([[FIRST, raw]]);
  const app = await boot(data, undefined, ls);
  expect(app.activeKey()).toBe(b);
  expect(app.s().projectName).toBe("Study B");
  expect(ls.get(FIRST)).toBe(raw); // left where it was, not migrated
});

// ...and the same when the pointer itself names the first project: a broken
// legacy copy there is not a project to boot into while a good one is saved
it("a pointer on the first project with only a broken legacy copy falls back to a saved project", async () => {
  vi.useFakeTimers();
  const b = `${FIRST}:b`;
  const data = new Map<string, unknown>([
    ["qually-projects", { active: FIRST, meta: { [b]: { name: "Study B", transcripts: 1, used: 10 } } }],
    [b, envelope("Study B", "Ben")],
  ]);
  const app = await boot(data, undefined, new Map([[FIRST, "{broken json"]]));
  expect(app.activeKey()).toBe(b);
  expect(app.s().projectName).toBe("Study B");
});

// The fallback re-points the index in memory; migrating the legacy copy must
// write that pointer (and the project's list entry) with it, or the next boot
// starts again from the gone project — and a slow read there shuts saving off.
it("migrating the fallback legacy copy repairs the index on disk", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([["qually-projects", { active: `${FIRST}:gone`, meta: {} }]]);
  const saved = envelope("Study A", "Ann");
  saved.state.active = "browse"; // nothing mounts that would autosave on its own
  const ls = new Map([[FIRST, JSON.stringify(saved)]]);
  await boot(data, undefined, ls);
  await vi.advanceTimersByTimeAsync(1000);
  expect(ls.has(FIRST)).toBe(false);
  expect(data.get("qually-projects")).toMatchObject({
    active: FIRST, meta: { [FIRST]: { name: "Study A", transcripts: 1 } },
  });
});

it("a failed delete leaves a never-migrated legacy copy where it was", async () => {
  vi.useFakeTimers();
  const ls = new Map([[FIRST, JSON.stringify(envelope("Study A", "Ann"))]]);
  const faults: Faults = { full: true, failing: new Set([FIRST]) }; // migration can't land; nor can the delete
  const app = await boot(new Map(), faults, ls);
  expect(app.s().projectName).toBe("Study A");
  await expect(app.deleteProject(FIRST)).rejects.toThrow();
  expect(ls.has(FIRST)).toBe(true); // the only saved copy of Study A
  // ...and still a project you can find and go back to
  expect((await app.listProjects()).map((p) => p.key)).toContain(FIRST);
  faults.full = false; faults.failing!.clear();
  await app.switchProject(FIRST);
  expect(app.s().projectName).toBe("Study A");
});

it("after a full-disk delete of the open project, a reload opens a project that is there", async () => {
  vi.useFakeTimers();
  const faults: Faults = {};
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, envelope("Study X", "Xan")]]);
  let app = await boot(data, faults);
  await app.switchProject(`${FIRST}:x`);
  await app.switchProject(FIRST);           // the index on disk now says A
  await vi.advanceTimersByTimeAsync(1000);
  faults.full = true;                       // the pointer's write will fail; the delete won't
  await app.deleteProject(FIRST);
  expect(data.has(FIRST)).toBe(false);
  faults.full = false;
  app = await boot(data, faults);
  expect(app.activeKey()).toBe(`${FIRST}:x`);
  expect(app.s().projectName).toBe("Study X");
  await vi.advanceTimersByTimeAsync(1000);
  expect(data.has(FIRST)).toBe(false);      // and no blank ghost of A written back
});

it("a record whose state isn't a project object is refused, and left as it was", async () => {
  vi.useFakeTimers();
  const odd = { version: 0, state: [{ transcripts: {} }] };
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, odd]]);
  const app = await boot(data);
  await expect(app.switchProject(`${FIRST}:x`)).rejects.toThrow(/version of QuAlly can.t read it/);
  await vi.advanceTimersByTimeAsync(1000);
  expect(data.get(`${FIRST}:x`)).toEqual(odd);
});

it("a record that isn't a saved project is never loaded, so never written over", async () => {
  vi.useFakeTimers();
  const odd = { transcripts: { P01: {} } }; // data, but not an envelope
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, odd]]);
  const app = await boot(data);
  await expect(app.switchProject(`${FIRST}:x`)).rejects.toThrow(/version of QuAlly can.t read it/);
  await vi.advanceTimersByTimeAsync(1000);
  expect(data.get(`${FIRST}:x`)).toEqual(odd);
  expect(app.activeKey()).toBe(FIRST);
});

it("an import overtaken by another project leaves that project's history and signatures alone", async () => {
  vi.useFakeTimers();
  const x = envelope("Study X", "Xan") as { state: Record<string, unknown> };
  x.state.segments = [{ sid: 1, pid: "P01", start: 1, end: 1, code: "c", proposedBy: "(default)", status: "accepted", notes: "" }];
  x.state.codebook = { c: { color: "#336699", def: "", status: "candidate" } };
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, x]]);
  const app = await boot(data);
  const file = { name: "P09.csv", text: () => new Promise<string>((r) => setTimeout(() => r("line_id,text\n1,hi\n"), 200)) } as File;
  const imp = app.s().importFiles([file]);
  imp.catch(() => { /* asserted below */ });
  await app.switchProject(`${FIRST}:x`);
  app.s().setProjectName("Study X2");
  app.s().pushUndo();
  await vi.advanceTimersByTimeAsync(300);
  await expect(imp).rejects.toThrow(/project changed/);
  expect(app.s().pendingImportSign).toBeNull();
  expect(app.s().undoStack).toHaveLength(1);
});

it("an import overtaken by a project file opened in place is refused too", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]);
  const app = await boot(data);
  const { parseProject } = await import("./project");
  const p = parseProject(JSON.stringify({ format: "qually-project", version: 1, savedAt: "", projectName: "F",
    transcripts: { F02: { lines: [{ id: 1, ts: "", speaker: "C", text: "x" }] } }, segments: [], codebook: {} }));
  const file = { name: "P09.csv", text: () => new Promise<string>((r) => setTimeout(() => r("line_id,text\n1,hi\n"), 200)) } as File;
  const imp = app.s().importFiles([file]);
  imp.catch(() => { /* asserted below */ });
  app.s().openProject(p); // same key: only the swap count can tell
  await vi.advanceTimersByTimeAsync(300);
  await expect(imp).rejects.toThrow(/project changed/);
  expect(Object.keys(app.s().transcripts)).toEqual(["F02"]);
});

it("a project file opened beside another starts in its own reading language and camera", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]);
  const app = await boot(data);
  app.s().setUi({ lang: "en", mapViewport: { x: 5, y: 5, zoom: 2 } });
  const { parseProject } = await import("./project");
  const p = parseProject(JSON.stringify({ format: "qually-project", version: 1, savedAt: "",
    transcripts: { F02: { lines: [{ id: 1, ts: "", speaker: "C", text: "x" }] } }, segments: [], codebook: {} }));
  app.s().setPendingProject(p);
  expect(await app.openAsNewProject(p)).toBe(true);
  expect(app.s().ui.lang).toBe("source");
  expect(app.s().ui.mapViewport).toBeNull();
  await app.switchProject(FIRST);
  expect(app.s().ui.lang).toBe("en"); // A's own, back with A
});

it("a project file cancelled while the current project saved is not opened", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]);
  const app = await boot(data, { slow: new Map([[FIRST, 100]]) });
  const { parseProject } = await import("./project");
  const p = parseProject(JSON.stringify({ format: "qually-project", version: 1, savedAt: "",
    transcripts: {}, segments: [], codebook: {} }));
  app.s().setPendingProject(p);
  const opened = app.openAsNewProject(p);
  await vi.advanceTimersByTimeAsync(50);
  app.s().setPendingProject(null); // Cancel
  await vi.advanceTimersByTimeAsync(200);
  expect(await opened).toBe(false);
  expect(app.activeKey()).toBe(FIRST);
  expect(app.s().projectName).toBe("Study A");
});

it("after CrashScreen's reset nothing writes the project back", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]);
  const app = await boot(data);
  app.stopSaving();
  await app.dropRawState(FIRST);
  app.s().setProjectName("late"); // e.g. the save-health flag flipping
  await vi.advanceTimersByTimeAsync(1000);
  expect(data.has(FIRST)).toBe(false);
});

// Opening a file over an untouched project goes around the move queue, so a
// delete of that project still waiting on the next one's read must notice the
// swap and stop, not enter the next one and drop the key the file now holds.
it("a delete waiting on a slow read can't drop a project opened in place meanwhile", async () => {
  vi.useFakeTimers();
  const faults = { slow: new Map<string, number>() };
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]);
  const app = await boot(data, faults);
  await app.createProject();
  const b = app.activeKey();
  app.s().setProjectName("Study B");
  await app.switchProject(FIRST);
  await vi.advanceTimersByTimeAsync(1000);
  faults.slow.set(b, 2000);
  const del = app.deleteProject(FIRST);
  const settled = del.then(() => "deleted", (e: Error) => e.message);
  await vi.advanceTimersByTimeAsync(50);
  const file = JSON.parse(app.s().exportProject());
  file.projectName = "Study F";
  file.transcripts = { F01: { lines: [{ id: 1, ts: "", speaker: "P", text: "from the file" }] } };
  file.tabs = ["F01"]; file.active = "F01"; file.segments = [];
  const { parseProject } = await import("./project");
  app.s().openProject(parseProject(JSON.stringify(file)));
  await vi.advanceTimersByTimeAsync(3000);
  expect(await settled).toMatch(/changed/);
  expect(app.activeKey()).toBe(FIRST);
  expect(app.s().projectName).toBe("Study F");
  expect(nameAt(data, FIRST)).toBe("Study F"); // its autosave landed under its own key
  expect(nameAt(data, b)).toBe("Study B");     // the other project untouched
});

// An unnamed file opened OVER an untouched project (ProjectModal's in-place
// branch calls openProject) keeps the slot's number, as one opened beside
// gets one: two rows reading "Untitled project" can't be told apart.
it("an unnamed file opened over an untouched project keeps its numbered name", async () => {
  vi.useFakeTimers();
  const app = await boot(new Map([[FIRST, envelope("Study A", "Ann")]]));
  await app.createProject();                       // "Untitled project"
  await app.createProject();
  expect(app.s().projectName).toBe("Untitled project 2");
  const { parseProject } = await import("./project");
  const file = JSON.parse(app.s().exportProject());
  file.transcripts = { F01: { lines: [{ id: 1, ts: "", speaker: "P", text: "from the file" }] } };
  file.tabs = ["F01"]; file.active = "F01"; delete file.projectName;
  app.s().openProject(parseProject(JSON.stringify(file)));
  expect(app.s().projectName).toBe("Untitled project 2");
  // a named file keeps its own name, untouched project or not
  await app.createProject();
  app.s().openProject(parseProject(JSON.stringify({ ...file, projectName: "Study F" })));
  expect(app.s().projectName).toBe("Study F");
});

// a last project reset boots blank under the SAME key, so its reading
// positions must go with it, as they do on a delete
it("CrashScreen's reset drops the project's scroll positions too", async () => {
  vi.useFakeTimers();
  const ls = new Map<string, string>();
  const app = await boot(new Map([[FIRST, envelope("Study A", "Ann")]]), undefined, ls);
  app.rememberScroll("P01", { index: 7, delta: 0 });
  await vi.advanceTimersByTimeAsync(1000);
  expect(ls.has("coding-app-scroll")).toBe(true);
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const { CrashScreen } = await import("./components/CrashScreen");
  (new CrashScreen({ children: null }) as unknown as { reset: () => void }).reset();
  await vi.advanceTimersByTimeAsync(100);
  expect(reload).toHaveBeenCalled();
  expect(ls.has("coding-app-scroll")).toBe(false);
});

// ...and a scroll write still waiting on its debounce must not put them back
// while a slow delete runs
it("CrashScreen's reset is not undone by a pending scroll write", async () => {
  vi.useFakeTimers();
  const ls = new Map<string, string>();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]);
  const app = await boot(data, { slow: new Map([[FIRST, 700]]) }, ls);
  vi.stubGlobal("location", { reload: vi.fn() });
  app.rememberScroll("P01", { index: 7, delta: 0 }); // debounced: not written yet
  const { CrashScreen } = await import("./components/CrashScreen");
  (new CrashScreen({ children: null }) as unknown as { reset: () => void }).reset();
  await vi.advanceTimersByTimeAsync(900);
  expect(data.has(FIRST)).toBe(false);
  expect(ls.has("coding-app-scroll")).toBe(false);
});

it("anything left in a project counts as work — a lone decision ledger included", async () => {
  vi.useFakeTimers();
  const app = await boot(new Map());
  const { hasProjectWork } = await import("./state/store");
  expect(hasProjectWork(app.s())).toBe(false);  // a brand-new workspace
  app.useStore.setState({ ledger: [{ at: "t", kind: "rename", codes: ["a"], why: "" } as never] });
  expect(hasProjectWork(app.s())).toBe(true);
  app.s().newProject();
  expect(hasProjectWork(app.s())).toBe(false);
  app.s().setUi({ fontSize: 30 });               // the person's settings are not the project's
  expect(hasProjectWork(app.s())).toBe(false);
});

it("a new project keeps the person's AI choices, never the last study's redaction terms", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]); // redacts "Study A"
  const app = await boot(data);
  app.s().setAi({ lenses: ["transcription", "emotion"] });
  await app.createProject();
  expect(app.s().ai).toEqual({ model: "gpt-5", redactTerms: [], lenses: ["transcription", "emotion"] });
  expect(app.s().hotbar.mode).toBe("auto");
  await vi.advanceTimersByTimeAsync(1000);
  const b = app.activeKey();
  expect((data.get(b) as { state: { ai: { redactTerms: string[] } } }).state.ai.redactTerms).toEqual([]);
  expect(JSON.parse(app.s().exportProject()).ai.redactTerms).toEqual([]); // nor in its file

  await app.switchProject(FIRST);
  expect(app.s().ai.redactTerms).toEqual(["Study A"]); // A keeps its own
  await app.deleteProject(b);
  await app.deleteProject(FIRST);                      // the last one: a fresh project
  expect(app.s().ai.redactTerms).toEqual([]);
  expect(app.s().ai.model).toBe("gpt-5");
});

it("an envelope with no AI settings doesn't open with the last project's redaction terms", async () => {
  vi.useFakeTimers();
  const old = envelope("Study X", "Xan") as { state: Record<string, unknown> };
  delete old.state.ai;
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [`${FIRST}:x`, old]]);
  const app = await boot(data);
  await app.switchProject(`${FIRST}:x`);
  expect(app.s().ai.redactTerms).toEqual([]);
});

it("a project file opened beside keeps its own redaction terms", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]);
  const app = await boot(data);
  const { parseProject } = await import("./project");
  const p = parseProject(JSON.stringify({ format: "qually-project", version: 1, savedAt: "", projectName: "F",
    transcripts: {}, segments: [], codebook: {}, ai: { model: "m", redactTerms: ["Fay"], lenses: [] } }));
  app.s().setPendingProject(p);
  await app.openAsNewProject(p);
  expect(app.s().ai.redactTerms).toEqual(["Fay"]);
  expect(app.s().projectName).toBe("F");
});

it("new projects are numbered: the lowest number no project goes by", async () => {
  vi.useFakeTimers();
  const unnamed = envelope("", "Ann");                  // an unnamed project counts as the first
  const data = new Map<string, unknown>([[FIRST, unnamed]]);
  const app = await boot(data);
  await app.createProject();
  expect(app.s().projectName).toBe("Untitled project 2");
  const two = app.activeKey();
  await app.createProject();
  expect(app.s().projectName).toBe("Untitled project 3");
  app.s().setProjectName("Pilot");                     // renamed: its number is free again
  await app.createProject();
  expect(app.s().projectName).toBe("Untitled project 3");
  await app.switchProject(two);
  await app.deleteProject(two);                        // 2 is free now
  await app.createProject();
  expect(app.s().projectName).toBe("Untitled project 2");
  const { parseProject } = await import("./project");  // an unnamed file is numbered too
  const p = parseProject(JSON.stringify({ format: "qually-project", version: 1, savedAt: "",
    transcripts: {}, segments: [], codebook: {} }));
  app.s().setPendingProject(p);
  await app.openAsNewProject(p);
  expect(app.s().projectName).toBe("Untitled project 4");
});

it("a new project's given name doesn't make it count as work", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]);
  const app = await boot(data);
  await app.createProject();
  await app.createProject();
  expect(app.s().projectName).toBe("Untitled project 2");
  const { hasProjectWork } = await import("./state/store");
  expect(hasProjectWork(app.s())).toBe(false);          // a file opens over it, not beside
  app.s().setProjectName("Pilot study");
  expect(hasProjectWork(app.s())).toBe(true);
  app.s().setProjectName("Untitled project 0"); // not a name the scheme gives: someone chose it
  expect(hasProjectWork(app.s())).toBe(true);
  app.s().setProjectName("Untitled project 1"); // nor this: the first has no number
  expect(hasProjectWork(app.s())).toBe(true);
});

it("the number is picked when the project is made, against a rename made while the last one saved", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Pilot", "Ann")]]);
  const app = await boot(data, { slow: new Map([[FIRST, 100]]) });
  const made = app.createProject();
  await vi.advanceTimersByTimeAsync(50);  // the outgoing save is still landing
  app.s().setProjectName("Untitled project");
  await vi.advanceTimersByTimeAsync(500);
  await made;
  expect(app.s().projectName).toBe("Untitled project 2");
});

it("without IndexedDB there is one project, and moves are refused", async () => {
  vi.resetModules();
  const projects = await import("./state/projects");
  expect(projects.projectsAvailable()).toBe(false);
  await expect(projects.createProject()).rejects.toThrow(/can keep only one project/);
});

it("clearing the one project a session can keep waits for a running AI request", async () => {
  vi.useFakeTimers();
  const app = await boot(new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]));
  const { holdAi } = await import("./ai/openai");
  const release = holdAi();
  // its answer, or its Decisions row, would land in the blank project
  expect(() => app.clearProject()).toThrow(/AI run is still going/);
  expect(app.s().projectName).toBe("Study A");
  release();
  app.clearProject();
  expect(Object.keys(app.s().transcripts)).toEqual([]);
});

it("a request cut off by a reload is logged at boot, its mark outlives a boot that could not save the row, and it is never logged twice", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]);
  const ls = new Map<string, string>([["qually-ai-inflight", JSON.stringify({
    m1: { project: FIRST, at: "2026-12-18T01:00:00.000Z", call: { model: "m", task: "suggest", pid: "P01", lines: 3, redactions: 0 } },
  })]]);
  const interrupted = (a: { s: () => { aiLog: { outcome?: string }[] } }) => a.s().aiLog.filter((r) => r.outcome === "interrupted");
  // the read fails: nothing this session saves, so the row is not on disk
  let app = await boot(data, { broken: new Set([FIRST]) }, ls);
  expect(interrupted(app)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(ls.has("qually-ai-inflight")).toBe(true);
  // the next, healthy boot logs it and saves the row
  app = await boot(data, undefined, ls);
  expect(interrupted(app)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect((data.get(FIRST) as { state: { aiLog: unknown[] } }).state.aiLog)
    .toEqual([expect.objectContaining({ outcome: "interrupted", pid: "P01" })]);
  // the one after finds it saved: no second row, and the mark goes
  app = await boot(data, undefined, ls);
  await vi.advanceTimersByTimeAsync(1000);
  expect(interrupted(app)).toHaveLength(1);
  expect(ls.has("qually-ai-inflight")).toBe(false);
});

it("a tab whose project another tab has saved since stops saving over it, and says so", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study", "P")]]);
  const ls = new Map<string, string>();
  const t = await boot(data, undefined, ls);
  t.s().setActive("browse"); // looking around is saved, but puts no other tab behind
  await vi.advanceTimersByTimeAsync(600);
  expect((data.get(FIRST) as { state: { active: string } }).state.active).toBe("browse");
  expect(ls.has("qually-saved")).toBe(false);
  t.s().setProjectNotes("mine");
  await vi.advanceTimersByTimeAsync(600);
  // each save leaves the mark other tabs hear about, naming the project
  const mark = ls.get("qually-saved")!;
  expect(mark.startsWith(`${FIRST}|`)).toBe(true);
  t.savedElsewhere(`${FIRST}:other|1`); // another project's: nothing to do with this tab
  expect(t.s().overtaken).toBe(false);
  // the other tab saves this project, with an edit of this tab's still queued
  t.s().setProjectNotes("mine, stale");
  data.set(FIRST, envelope("Study, as the other tab left it", "P"));
  t.savedElsewhere(mark);
  t.s().setProjectNotes("mine, staler");
  await vi.advanceTimersByTimeAsync(2000);
  expect(nameAt(data, FIRST)).toBe("Study, as the other tab left it");
  expect(t.s().overtaken).toBe(true);
});

// Nothing is saved yet, so neither tab read anything the other could put it
// behind on: the guard still holds, because both sit under the first key.
it("of two tabs that both started on an empty browser, the first to save stops the other", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>(), ls = new Map<string, string>();
  const a = await boot(data, undefined, ls);
  const b = await boot(data, undefined, ls);
  expect(data.size).toBe(0); // starting up wrote nothing
  a.s().setProjectNotes("from the first tab");
  await vi.advanceTimersByTimeAsync(600);
  b.savedElsewhere(ls.get("qually-saved")!); // what the browser hands the other tab
  expect(b.s().overtaken).toBe(true);
  b.s().setProjectNotes("from the second tab");
  await vi.advanceTimersByTimeAsync(2000);
  expect((data.get(FIRST) as { state: { projectNotes: string } }).state.projectNotes).toBe("from the first tab");
});

it("a project another tab made or renamed is listed by its own name", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")]]);
  const t = await boot(data);
  // meanwhile, in another tab: a new project, and its own copy of the index
  data.set(`${FIRST}:b`, envelope("Study B", "Bob"));
  data.set("qually-projects", { active: `${FIRST}:b`, meta: { [`${FIRST}:b`]: { name: "Study B", transcripts: 1, used: 5 } } });
  t.s().setProjectNotes("still here"); // this tab's save writes the index it knows
  await vi.advanceTimersByTimeAsync(600);
  const row = async () => (await t.listProjects()).find((p) => p.key === `${FIRST}:b`);
  expect(await row()).toMatchObject({ name: "Study B", transcripts: 1 });
  // a rename there is heard here, so this tab's next save can't put the old name back
  data.set(`${FIRST}:b`, envelope("Study B, twice renamed", "Bob"));
  t.savedElsewhere(`${FIRST}:b|7`);
  t.s().setProjectNotes("still here too");
  await vi.advanceTimersByTimeAsync(600);
  expect(await row()).toMatchObject({ name: "Study B, twice renamed" });
  data.set(`${FIRST}:b`, envelope("Study B, renamed", "Bob"));
  data.set("qually-projects", { active: FIRST, meta: { [`${FIRST}:b`]: { name: "Study B, renamed", transcripts: 1, used: 9 } } });
  expect(await row()).toMatchObject({ name: "Study B, renamed", used: 9 });
});

// persist never finishes hydrating when this throws, and main.tsx waits for it:
// a blank page on every launch, without even the crash screen's way out.
it("a saved project that can't be brought up to date still finishes loading, as an error to show", async () => {
  vi.useFakeTimers();
  const bad = envelope("Study A", "Ann");
  (bad.state as { segments: unknown }).segments = null;
  const data = new Map<string, unknown>([[FIRST, bad]]);
  const t = await Promise.race([boot(data), vi.advanceTimersByTimeAsync(5000).then(() => null)]);
  expect(t).not.toBeNull();
  expect((await import("./state/store")).bootError).toBeInstanceOf(Error);
  t!.s().setProjectNotes("x");
  await vi.advanceTimersByTimeAsync(1000);
  expect(data.get(FIRST)).toEqual(bad); // and nothing is written over it
});

// The crash screen's save, then what it shows: the file that went out (if any)
// and the buttons beside it. `null.map` in the export and a file the import
// door refuses are two different failures; neither is a backup.
type Booted = Awaited<ReturnType<typeof boot>>;
async function crashSave(envelopeAt?: unknown, damage?: object, faults?: Faults, then?: (app: Booted) => unknown) {
  vi.useFakeTimers();
  const app = await boot(new Map(envelopeAt ? [[FIRST, envelopeAt]] : []), faults);
  if (damage) app.useStore.setState(damage);
  await then?.(app);
  const files: { name: string; blob: Blob }[] = [];
  let blob!: Blob;
  vi.stubGlobal("document", { createElement: () => {
    const a = { href: "", download: "", click: () => files.push({ name: a.download, blob }) };
    return a;
  } });
  vi.spyOn(URL, "createObjectURL").mockImplementation((b) => { blob = b as Blob; return "blob:x"; });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const { CrashScreen } = await import("./components/CrashScreen");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const screen = new CrashScreen({ children: null });
  screen.state = { ...screen.state, error: new Error("boom") };
  screen.setState = (p: unknown) => { screen.state = { ...screen.state, ...p as object }; };
  const html = () => renderToStaticMarkup(screen.render() as never);
  const before = html();
  const saving = (screen as unknown as { saveRaw: () => Promise<void> }).saveRaw();
  await vi.advanceTimersByTimeAsync(6000); // a slow read answers, or is given up on
  await saving;
  return { files, before, after: html() };
}
// the button in the main row; the way out without a copy is folded away below it
const offersRemoval = (html: string) => html.split("<details")[0].includes("Remove this project");

it("the crash screen offers to remove the project only once it saved a file QuAlly can open", async () => {
  const { files, before, after } = await crashSave(envelope("Study A", "Ann"));
  const { parseProject } = await import("./project");
  expect(files.map((f) => f.name)).toEqual(["qually-project.json"]);
  expect(Object.keys(parseProject(await files[0].blob.text()).transcripts)).toEqual(["P01"]);
  expect(offersRemoval(before)).toBe(false);
  expect(offersRemoval(after)).toBe(true);
});

it.each([["segments", "the export throws"], ["codebook", "the export writes a file the import refuses"]])(
  "a copy QuAlly can't open is never called a backup (%s damaged: %s)", async (field) => {
    const e = envelope("Study A", "Ann");
    const { files, after } = await crashSave({ ...e, state: { ...e.state, [field]: null } });
    expect(files.map((f) => f.name)).toEqual(["qually-raw-state.json"]);
    expect(await files[0].blob.text()).toContain("Study A talking"); // the work is out of the browser
    expect(after).toContain("can&#x27;t open this copy");
    expect(offersRemoval(after)).toBe(false);
  });

it("with nothing to save the crash screen says so, and downloads no empty file", async () => {
  const { files, after } = await crashSave(undefined, { segments: null });
  expect(files).toEqual([]);
  expect(after).toContain("couldn&#x27;t save a copy");
  expect(offersRemoval(after)).toBe(false);
});

// Boot's read timed out, so the app opened blank over a project it never saw.
// The crash screen exported that blank store as "a copy of my work", called it
// one QuAlly can open, and put Remove beside it: the real project's delete.
it("after a boot that couldn't read the project, the crash screen never calls a blank file the copy", async () => {
  const faults = { slow: new Map([[FIRST, 3200]]) }; // boot gives up at 3 s; later reads answer
  const { files, after } = await crashSave(envelope("Study A", "Ann"), undefined, faults, () => faults.slow.clear());
  expect(files.map((f) => f.name)).toEqual(["qually-raw-state.json"]);
  expect(await files[0].blob.text()).toContain("Study A talking"); // the stored work, not the blank store
  expect(offersRemoval(after)).toBe(false);
});

it("...and when the stored project still can't be read, it says no copy was saved instead of waiting for ever", async () => {
  const { files, after } = await crashSave(envelope("Study A", "Ann"), undefined, { slow: new Map([[FIRST, 1e9]]) });
  expect(files).toEqual([]);
  expect(after).toContain("couldn&#x27;t save a copy");
  expect(offersRemoval(after)).toBe(false);
});

// Work done in that session is in the store and nowhere else, so it is what
// gets saved: but the unread project is not in that file, and neither is what
// another tab saved after this one fell behind.
it.each<[string, Faults | undefined, (app: Booted) => unknown]>([
  ["boot couldn't read the stored project", { slow: new Map([[FIRST, 4000]]) }, () => {}],
  ["another tab has saved the project since", undefined, (app) => app.savedElsewhere(`${FIRST}|1`)],
])("a copy of this tab's work is not a reason to remove the project when %s", async (_why, faults, then) => {
  const { files, after } = await crashSave(envelope("Study A", "Ann"), undefined, faults, (app) => {
    app.s().setProjectNotes("written in this tab");
    return then(app);
  });
  expect(files.map((f) => f.name)).toEqual(["qually-project.json"]);
  expect(await files[0].blob.text()).toContain("written in this tab");
  expect(after).toContain("don&#x27;t remove it");
  expect(offersRemoval(after)).toBe(false);
});

it("a project another tab saves while this one is still loading it is not saved over", async () => {
  vi.useFakeTimers();
  const data = new Map<string, unknown>([[FIRST, envelope("Study", "P")], [`${FIRST}:b`, envelope("Study B", "Bob")]]);
  const slow = new Map([[FIRST, 2500]]);
  const booting = boot(data, { slow });
  const { savedElsewhere } = await import("./state/persistence");
  savedElsewhere(`${FIRST}|1`); // the read is out: what it brings back is already behind
  const t = await booting;
  slow.clear();
  data.set(FIRST, envelope("Study, as the other tab left it", "P"));
  t.s().setProjectNotes("on the older copy");
  await vi.advanceTimersByTimeAsync(1000);
  expect(nameAt(data, FIRST)).toBe("Study, as the other tab left it");
  expect(t.s().overtaken).toBe(true);
});

it("a project another tab saves while this one is switching to it is not saved over", async () => {
  vi.useFakeTimers();
  const B = `${FIRST}:b`;
  const data = new Map<string, unknown>([[FIRST, envelope("Study", "P")], [B, envelope("Study B", "Bob")]]);
  const slow = new Map<string, number>();
  const t = await boot(data, { slow });
  t.savedElsewhere(`${B}|1`); // before the read: the read brings it
  slow.set(FIRST, 1000);      // B is read at once, then leaving FIRST takes a while to save
  const moving = t.switchProject(B);
  await vi.advanceTimersByTimeAsync(500);
  data.set(B, envelope("Study B, as the other tab left it", "Bob"));
  t.savedElsewhere(`${B}|2`);
  await vi.advanceTimersByTimeAsync(1000);
  await moving;
  t.s().setProjectNotes("on the older copy");
  await vi.advanceTimersByTimeAsync(3000);
  expect(nameAt(data, B)).toBe("Study B, as the other tab left it");
  expect(t.s().overtaken).toBe(true);
});

it("with two projects open in two tabs, each tab reloads into its own", async () => {
  vi.useFakeTimers();
  const second = `${FIRST}:b`;
  const data = new Map<string, unknown>([[FIRST, envelope("Study A", "Ann")], [second, envelope("Study B", "Bo")],
    ["qually-projects", { active: FIRST, meta: {} }]]);
  const tab = (held = new Map<string, string>()) => vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => { held.set(k, v); },
    removeItem: (k: string) => { held.delete(k); } });
  tab();
  let app = await boot(data);
  await app.switchProject(second);
  await vi.advanceTimersByTimeAsync(1000);
  // meanwhile the other tab, on Study A, saves: the shared pointer is its own
  data.set("qually-projects", { active: FIRST, meta: {} });
  app = await boot(data);
  expect(app.s().projectName).toBe("Study B");
  // deleted from the other tab: the pointer decides, as for a new tab
  data.delete(second);
  app = await boot(data);
  expect(app.s().projectName).toBe("Study A");
  // and a new tab opens the one last used
  data.set(second, envelope("Study B", "Bo"));
  tab();
  expect((await boot(data)).s().projectName).toBe("Study A");
});
