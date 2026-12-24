// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { installImeGuard } from "./ime";

test("no field hears a key the input method is using, and hears every other one", () => {
  const win = new EventTarget();
  installImeGuard(win);
  const heard: string[] = [];
  win.addEventListener("keydown", (e) => heard.push((e as unknown as { why: string }).why));
  const press = (why: string, p: object) => {
    const e = Object.assign(new Event("keydown", { cancelable: true }), { why, key: "Enter" }, p);
    win.dispatchEvent(e);
    return e;
  };
  // the candidate still goes in: the key's own effect is not cancelled
  expect(press("composing", { isComposing: true }).defaultPrevented).toBe(false);
  press("safari", { isComposing: false, keyCode: 229 });
  press("plain", { isComposing: false, keyCode: 13 });
  expect(heard).toEqual(["plain"]);
});

test("the guard goes in before the app, so it is ahead of every other listener", () => {
  const main = readFileSync(new URL("./main.tsx", import.meta.url), "utf8");
  expect(main.indexOf("installImeGuard();")).toBeGreaterThan(-1);
  expect(main.indexOf("installImeGuard();")).toBeLessThan(main.indexOf("createRoot("));
});
