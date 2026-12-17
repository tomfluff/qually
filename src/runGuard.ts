// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// One run at a time, decided synchronously. Every AI gate disabled Send with
// `busy` state, but a state update lands on the next render: a double click, or
// Ctrl+Enter pressed twice, got into the run function twice before the button
// was disabled, and paid for two identical runs. The flag is set before the
// first await, so the second call sees it.
export function guarded<A extends unknown[]>(
  flag: { current: boolean }, fn: (...a: A) => Promise<void> | void,
): (...a: A) => Promise<void> {
  return async (...a: A) => {
    if (flag.current) return;
    flag.current = true;
    try { await fn(...a); } finally { flag.current = false; }
  };
}
