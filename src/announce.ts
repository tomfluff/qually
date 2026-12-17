// Screen-reader announcements. The app's feedback is almost entirely visual
// (a lane bar appears, a count ticks up); this is the audible twin. Two polite-
// and assertive live regions, created lazily so tests (node, no DOM) and the
// initial render cost nothing. Clear-then-set inside a frame so repeating the
// SAME message (coding line after line with the same code) still announces every
// time. Pass { assertive: true } for errors/alerts that must interrupt whatever
// the reader is currently saying instead of queueing behind it.
const regions: Record<"polite" | "assertive", HTMLElement | null> = { polite: null, assertive: null };
let alertTimer: ReturnType<typeof setTimeout> | undefined;

export function announce(msg: string, opts?: { assertive?: boolean }): void {
  if (typeof document === "undefined") return;
  const kind = opts?.assertive ? "assertive" : "polite";
  let region = regions[kind];
  if (!region) {
    region = document.createElement("div");
    region.className = "sr-only";
    region.setAttribute("aria-live", kind);
    if (kind === "assertive") region.setAttribute("role", "alert");
    document.body.appendChild(region);
    regions[kind] = region;
  }
  region.textContent = "";
  const el = region;
  if (kind === "assertive") clearTimeout(alertTimer);
  requestAnimationFrame(() => {
    el.textContent = msg;
    // A polite message is soon replaced by the next one; an alert sat in the DOM
    // until the next ALERT, so "AI scan failed" was still there, found by a reader
    // browsing the page, through later runs that went fine. Spoken by now: clear it.
    // Timed from the frame that WRITES it: a hidden tab runs no frames, and a
    // timer started earlier fired on an empty region before the alert landed.
    if (kind === "assertive") {
      clearTimeout(alertTimer);
      alertTimer = setTimeout(() => { el.textContent = ""; }, 10_000);
    }
  });
}
