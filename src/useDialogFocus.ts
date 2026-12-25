import { useCallback, useRef, type RefObject } from "react";

// :disabled, not [disabled]: a control inside <fieldset disabled> (the AI
// gates' lock) has no attribute of its own, but cannot take focus either
const FOCUSABLE = "a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex='-1'])";

// The focus half of a modal dialog, shared by every modal (the ARIA role and
// labelling stay in each component's JSX). A callback ref (React 19 ref
// cleanup), so it engages when the dialog ELEMENT appears — whether the
// component mounts per-open (AiCheckModal) or stays mounted and renders its
// dialog conditionally (AboutButton, ImportModal). On attach: move focus
// inside. While up: Tab cycles within the dialog instead of escaping into the
// page beneath. On detach: hand focus back to whatever opened it — or, when
// that is gone or disabled, to its OWNER (see data-focus-owner below).
//
// initialFocus "container" parks focus on the dialog element itself (give it
// tabIndex={-1}) instead of its first control — for popovers whose first
// control is an input that would swallow app-level shortcuts (the segment
// popover's notes field vs Ctrl+C-copies-the-segment). Tab still enters the
// controls as the first stop.
// initialFocus "heading" parks it on the dialog's heading (give it
// tabIndex={-1}): the AI gates. Landing on the close X, as they used to, put a
// magnifier user in the top-right corner of a dialog whose title they never
// saw, and a screen reader announced "Close, button" before anything else.
//
// data-focus-owner: put it on a container that OWNS the controls that open
// dialogs, with an optional selector list naming what inside it should take
// focus back, in order of preference (`data-focus-owner=".aiMenuBtn"`). It is
// read when the opener cannot take focus back: a menu item that unmounted with
// its menu, Ask's button disabled once the question clears. Without it focus
// fell to <body>, and the next Tab restarted from the top of the page.
export function useDialogFocus<T extends HTMLElement = HTMLDivElement>(
  opts?: { initialFocus?: "first" | "container" | "heading"; returnFocus?: RefObject<HTMLElement | null> }
) {
  const returnFocus = opts?.returnFocus;
  const initial = opts?.initialFocus ?? "first";
  // Read while RENDERING, before the commit that mounts the dialog: a menu item
  // that opened it is still in the document now, and already gone by the time
  // the ref attaches (the menu closes in the same commit). Once, on the first
  // render: for a dialog that mounts per open, that IS the open; one that stays
  // mounted is opened by a control that survives, which attach reads directly.
  const seen = useRef<{ opener: HTMLElement | null; owner: HTMLElement | null } | null>(null);
  if (seen.current === null) {
    const a = typeof document === "undefined" ? null : document.activeElement;
    const el = a instanceof HTMLElement && a !== document.body ? a : null;
    seen.current = { opener: el, owner: el?.closest<HTMLElement>("[data-focus-owner]") ?? null };
  }
  return useCallback((el: T | null) => {
    if (!el) return;
    const active = document.activeElement as HTMLElement | null;
    // A child that already claimed focus keeps it: refs attach bottom-up, so a
    // dialog whose content carries autoFocus (DefineHost's editor) would
    // otherwise have it yanked to the close button the instant the dialog
    // element attached. Same reason the opener isn't taken from inside — that
    // node dies with the dialog, and focus()ing it on close lands on <body>.
    const inside = !!active && el.contains(active);
    const live = !inside && active && active !== document.body ? active : null;
    const pre = seen.current;
    const opener = returnFocus?.current
      ?? live ?? (pre?.opener && !el.contains(pre.opener) ? pre.opener : null);
    const owner = live?.closest<HTMLElement>("[data-focus-owner]") ?? pre?.owner ?? null;
    const focusables = () => [...el.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (!inside) {
      const head = initial === "heading" ? el.querySelector<HTMLElement>("h1, h2, h3, [role=heading]") : null;
      (initial === "container" ? el : head ?? focusables()[0] ?? el).focus();
    }
    const onKey = (e: KeyboardEvent) => {
      // a dialog opened inside another (a gate from the sidebar drawer): the
      // inner trap has handled this Tab, and the outer one must not move it again
      if (e.key !== "Tab" || e.defaultPrevented) return;
      const f = focusables();
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      // Shift+Tab from the heading or the dialog itself (neither is in the tab
      // order) must wrap too: the browser would otherwise walk backwards out of
      // the dialog into the page beneath. Tab from the dialog itself (initialFocus
      // "container") goes to the first control.
      const at = f.indexOf(document.activeElement as HTMLElement);
      if (document.activeElement === el && !e.shiftKey) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && at <= 0) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    // A control that DISABLES itself while focused hands focus to <body>, and
    // this trap listens on the dialog element — a keydown on <body> never
    // reaches it, so Tab then walks the page behind an aria-modal dialog. Every
    // AI consent gate does exactly that: Send is disabled={busy}, so pressing
    // it strands the researcher outside the dialog for the whole run, with Stop
    // — the only way to abort something they are paying for — unreachable by
    // the trap. Catch it where it happens rather than in nine components.
    // relatedTarget, NOT a microtask reading document.activeElement: on a click
    // the microtask runs BEFORE the browser has finished moving focus, so
    // clicking into a text field looked like focus going nowhere and this
    // yanked it to the close button — the field then could not be typed in at
    // all. relatedTarget is the element focus is going TO, known at event time.
    const onOut = (e: FocusEvent) => {
      const to = e.relatedTarget as HTMLElement | null;
      if (to) return;                    // something took it; not ours to fight
      // Only when focus went NOWHERE, which is what a control disabling itself
      // does — every AI gate's Send button, mid-run. Deferred one frame so a
      // re-render that replaces the control has landed first.
      requestAnimationFrame(() => {
        if (!el.isConnected) return;
        const now = document.activeElement;
        if (now && now !== document.body) return;
        (focusables()[0] ?? el).focus();
      });
    };
    el.addEventListener("keydown", onKey);
    el.addEventListener("focusout", onOut);
    return () => {
      el.removeEventListener("keydown", onKey);
      el.removeEventListener("focusout", onOut);
      // A frame later, not now: the commit that closes the dialog can also be
      // the one that unmounts or disables the opener (a done screen that
      // switches view), and an element still attached at this instant may not
      // be by the end of it. And only if focus is lost: a caller that already
      // put it somewhere on purpose (FindHost, "Review" on a receipt) wins.
      requestAnimationFrame(() => {
        if (!focusLost()) return;
        // shown, too: an opener hidden by the layout (the toolbar's collapse
        // steps swap Help for More) is connected and enabled, and still takes no focus
        const back = firstUsable([opener, ownerTarget(owner)].filter(shown));
        if (!back) return;
        // a container is not focusable on its own (useMenuFocus's home, likewise)
        if (!back.hasAttribute("tabindex") && back.tabIndex < 0) back.tabIndex = -1;
        back.focus();
      });
    };
  }, [initial, returnFocus]);
}

// Hidden counts as lost: a panel closed by display:none (the code drawer) still
// names its control as active until the browser's next frame drops it to <body>
export const focusLost = () => {
  const a = document.activeElement;
  return !a || a === document.body || !a.isConnected || !a.getClientRects().length;
};

/** The first candidate focus can actually land on: still in the document and
    not disabled. focus() on anything else is a silent no-op that leaves the
    caret on <body>. Duck-typed so it can be tested without a DOM. */
export function firstUsable<E extends { isConnected: boolean; disabled?: boolean }>(
  cands: (E | null | undefined)[],
): E | null {
  return cands.find((c): c is E => !!c && c.isConnected && !c.disabled) ?? null;
}

const shown = (e: HTMLElement | null): e is HTMLElement => !!e && e.getClientRects().length > 0;

/** What an owner hands focus to: the first match of its selector list, in the
    list's order (not document order), else the owner itself. */
function ownerTarget(owner: HTMLElement | null): HTMLElement | null {
  if (!owner?.isConnected) return null;
  for (const sel of (owner.dataset.focusOwner ?? "").split(",")) {
    const t = sel.trim() ? owner.querySelector<HTMLElement>(sel.trim()) : null;
    if (firstUsable([t]) && shown(t)) return t;
  }
  return owner;
}

/** On the next frame, if the gesture just made left focus on <body>, move it
    to the first of these that exists — for a done screen that switches view
    ("Review"), or a summary that lands in another tab. A frame, so the view it
    names has rendered; and only if lost, so a user who already moved on keeps
    their place. */
export function refocusSoon(...selectors: string[]) {
  requestAnimationFrame(() => {
    if (!focusLost()) return;
    for (const sel of selectors) {
      const t = document.querySelector<HTMLElement>(sel);
      if (t) { t.focus(); return; }
    }
  });
}

/** A verdict unmounts the row under the keyboard, and focus would otherwise
    fall to <body> — the next Tab restarts from the top of the page, which
    reads as the panel throwing you out. Call it BEFORE the verdict, while the
    row is still there: it finds the next row of the same kind in reading order
    (or else the previous one) and, once React has committed, puts focus on
    that row's first action; failing that, on `fallback`. Rows are found in
    document order rather than as siblings, so a list grouped under headings
    still moves on to the next group. Lifted from SectionList, which had the
    first copy. */
// a disabled button refuses focus silently (Find duplicates' Merge all, once
// the last pair is merged), and the caret would fall to <body> after all
const firstEnabled = (sel: string) =>
  [...document.querySelectorAll<HTMLElement>(sel)].find((b) => !(b as HTMLButtonElement).disabled);

// when the verdict took the list's last row AND its last enabled button (the
// last duplicate merged), the panel's own heading still holds the place
const lastResort = () => document.querySelector<HTMLElement>(".bSideHead");

export function refocusNeighbour(from: HTMLElement, row: string, acts: string,
  fallback = ".mList button, .groundBtn") {
  const mine = from.closest(row);
  const rows = mine ? [...document.querySelectorAll(row)] : [];
  const i = rows.indexOf(mine as Element);
  const near = [...rows.slice(i + 1), ...rows.slice(0, Math.max(i, 0)).reverse()];
  const label = from.textContent;
  requestAnimationFrame(() => {
    if (!focusLost()) return; // the user already moved on
    // the nearest row still here (one verdict can take several), and the same
    // action on it when it has one (Reject moves to the next Reject), else its first
    const btns = [...(near.find((r) => r.isConnected && r.querySelector(acts))?.querySelectorAll<HTMLElement>(acts) ?? [])];
    (btns.find((b) => b.textContent === label) ?? btns[0] ?? firstEnabled(fallback) ?? lastResort())?.focus();
  });
}

/** After a bulk verdict that leaves some of its group (the flagged items),
    focus the group's first remaining row action: not its bulk button, where a
    second Enter would be a second bulk verdict. Else the list's fallback. */
export function focusGroupRow(from: HTMLElement, group = ".bGroup", acts = ".nActs button",
  fallback = ".mList button, .groundBtn") {
  const grp = from.closest(group);
  requestAnimationFrame(() => {
    if (!focusLost()) return;
    ((grp?.isConnected ? grp.querySelector<HTMLElement>(acts) : null)
      ?? firstEnabled(fallback) ?? lastResort())?.focus();
  });
}

/** After a receipt's Review switches the view, the opener and its owner may
    both be gone (a gate opened from the transcript sidebar). Put focus on the
    first match of `sel` once the new view has rendered, a few frames at most,
    and only if focus is lost. */
export function focusSoon(sel: string) {
  let tries = 0;
  const go = () => {
    if (!focusLost()) return;
    const el = document.querySelector<HTMLElement>(sel);
    if (el) { el.focus(); return; }
    if (tries++ < 12) requestAnimationFrame(go);
  };
  requestAnimationFrame(go);
}
