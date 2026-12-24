// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// While an input method (Japanese, Chinese, Korean) is composing, the keys
// belong to it: Enter confirms a candidate, Escape cancels one, the arrows walk
// the list. Half the fields in the app save on Enter, so confirming the first
// word of a Japanese correction saved the line and shut the editor. One guard
// at the window, ahead of every handler, instead of a check in each field. The
// default action is left alone, so the text itself still goes in.
/** keyCode 229 too: Safari ends the composition just before the Enter that
    confirmed it, so isComposing is already false there. */
export function installImeGuard(target: Pick<EventTarget, "addEventListener"> = window) {
  target.addEventListener("keydown", (ev) => {
    const e = ev as KeyboardEvent;
    if (e.isComposing || e.keyCode === 229) e.stopImmediatePropagation();
  }, true);
}
