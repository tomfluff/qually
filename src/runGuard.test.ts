// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { describe, expect, it } from "vitest";
import { guarded } from "./runGuard";

describe("the run guard", () => {
  it("lets a second call in only after the first has finished, failed or not", async () => {
    const flag = { current: false };
    let runs = 0, release = () => {};
    const run = guarded(flag, () => { runs++; return new Promise<void>((r) => { release = r; }); });
    const first = run();
    await run();                 // a double click while the first is in flight
    expect(runs).toBe(1);
    release(); await first;
    const failing = guarded(flag, () => { runs++; throw new Error("boom"); });
    await expect(failing()).rejects.toThrow("boom");
    const third = run(); release(); await third;
    expect(runs).toBe(3);        // the failure released the flag
  });
});
