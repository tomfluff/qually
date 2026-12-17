// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// After Stop, the page kept saying "Suggesting codes…": the polite region held
// the run's last progress line, and a line queued for the next frame could
// still land after the run had ended.
import { afterEach, describe, expect, it, vi } from "vitest";

function fakeDom() {
  const frames = new Map<number, () => void>();
  let id = 0;
  const made: { attrs: Record<string, string>; textContent: string }[] = [];
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => { frames.set(++id, f); return id; });
  vi.stubGlobal("cancelAnimationFrame", (n: number) => { frames.delete(n); });
  vi.stubGlobal("document", {
    createElement: () => {
      const el = { attrs: {} as Record<string, string>, textContent: "", className: "",
        setAttribute(k: string, v: string) { this.attrs[k] = v; } };
      made.push(el);
      return el;
    },
    body: { appendChild: () => undefined },
  });
  const flush = () => { const fs = [...frames.values()]; frames.clear(); fs.forEach((f) => f()); };
  const polite = () => made.find((e) => e.attrs["aria-live"] === "polite")!;
  return { flush, polite };
}

describe("announcements", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

  it("cancelAnnouncements drops queued progress and clears the stale line", async () => {
    const dom = fakeDom();
    const { announce, cancelAnnouncements } = await import("./announce");
    announce("Suggesting codes… request 1 of 3");
    dom.flush();
    announce("Suggesting codes… request 2 of 3");   // queued, not yet written
    cancelAnnouncements();
    dom.flush();
    expect(dom.polite().textContent).toBe("");
  });
});
