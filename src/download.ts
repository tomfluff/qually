// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
/** A project's name as the start of a file name: letters of ANY script (a study
    named in Japanese exported as "qually", like every other one), and short
    enough that the date and ending still fit the 255 bytes a disk allows. */
export const fileSlug = (s: string) =>
  ([...s.replace(/[^\p{L}\p{M}\p{N}_.-]+/gu, "-")].slice(0, 60).join("").replace(/^-|-$/g, "") || "qually");

export function saveBlob(blob: Blob, name: string) {
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(blob);
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(anchor.href);
}
