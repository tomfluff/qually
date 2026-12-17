// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Where focus goes when a dialog closes. The DOM half runs in a browser only;
// the choice itself is plain logic, and it is the part that went wrong: focus()
// on a detached or disabled opener is a silent no-op that drops the keyboard
// on <body>, so the owner has to be chosen instead.
import { test, expect } from "vitest";
import { firstUsable } from "./useDialogFocus";

const el = (name: string, isConnected = true, disabled = false) => ({ name, isConnected, disabled });

test("a live, enabled opener takes focus back", () => {
  expect(firstUsable([el("opener"), el("owner")])?.name).toBe("opener");
});

test("an opener that unmounted with its menu hands over to the owner", () => {
  expect(firstUsable([el("menu item", false), el("owner")])?.name).toBe("owner");
});

test("an opener disabled while the dialog was up (Ask, once the question clears) hands over too", () => {
  expect(firstUsable([el("Ask", true, true), el("heading")])?.name).toBe("heading");
});

test("nothing usable is nothing, not a detached node", () => {
  expect(firstUsable([null, el("gone", false), undefined])).toBeNull();
});
