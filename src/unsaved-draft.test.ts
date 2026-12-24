// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// A drafted summary exists nowhere but in its dialog until you use it, so a
// stray click beside the dialog must not throw it away.
import { expect, it, vi } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AiModal } from "./components/AiModal";

const clickBeside = (props: { busy?: boolean; unsaved?: boolean }) => {
  vi.stubGlobal("HTMLElement", class {});
  const onClose = vi.fn();
  let tree: ReactElement<{ onMouseDown: () => void }> | undefined;
  renderToStaticMarkup(createElement(() => {
    tree = AiModal({ title: "t", busy: false, children: null, onClose, ...props }) as typeof tree;
    return null;
  }));
  vi.unstubAllGlobals();
  tree!.props.onMouseDown();
  return onClose.mock.calls.length;
};

it("a click beside the dialog closes it, unless a draft in it is not saved", () => {
  expect(clickBeside({})).toBe(1);
  expect(clickBeside({ busy: true })).toBe(0);
  expect(clickBeside({ unsaved: true })).toBe(0);
});
