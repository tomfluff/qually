// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The API key is deliberately NOT in the zustand store: the store is autosaved
// wholesale and gets exported/inspected. Default is session-only
// (gone when the tab closes); "remember on this device" is an explicit choice.
const K = "qually-openai-key";

export const getKey = (): string =>
  sessionStorage.getItem(K) || localStorage.getItem(K) || "";

export const isRemembered = () => localStorage.getItem(K) !== null;

export function setKey(key: string, remember: boolean) {
  sessionStorage.removeItem(K);
  localStorage.removeItem(K);
  if (key) (remember ? localStorage : sessionStorage).setItem(K, key);
  listeners.forEach((f) => f());
}

// Who wants to know when the key changes: a consent gate says "Add your OpenAI
// key to send" instead of letting Send fail, so a key typed into Settings while
// the gate is open has to turn that back into Send without reopening it.
// Storage events cover a key changed in another tab (localStorage only).
const listeners = new Set<() => void>();
export function onKeyChange(f: () => void): () => void {
  listeners.add(f);
  const onStorage = (e: StorageEvent) => { if (e.key === K || e.key === null) f(); };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(f);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}
