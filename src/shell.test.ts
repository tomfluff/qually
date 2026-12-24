// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The app shell: what has to hold when tabs, views and projects change under it.
// Browser-only behaviour is pinned to the source line that carries it (the test
// environment has no DOM); each was proven in a real browser first.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("a reading position is only recorded once the top headroom has its real height", () => {
  // opening another project recorded virtua's 40px estimate as "in the headroom",
  // and the transcript then opened on a blank screen
  expect(src("./components/TranscriptView.tsx"))
    .toMatch(/positioned\.has\(active\) && !positioning\.current && Math\.abs\(v\.getItemOffset\(1\) - \(pad \?\? 0\)\) < 2/);
});
