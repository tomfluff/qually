# Accessibility

QuAlly's reason to exist is that qualitative coding — reading a transcript closely,
line by line, for hours — is badly served by tools that assume 11px text, 10px colour
swatches, and a steady hand on a mouse.

This file is the honest ledger: what the app actually does, and what it does not do
yet. It is kept current rather than aspirational, so that the claim in the README can
be checked rather than trusted.

**Audited 2026-07-14; keyboard + screen-reader pass 2026-07-17.** Target: WCAG 2.2 AA.
Built and used by a low-vision researcher
(the author) for real qualitative coding — but not independently audited, and **broader
testing across more low-vision users and assistive technologies** is still the most
valuable next step.

---

## What works today

### Magnification
- Transcript text **12–48px**, sidebar **11–36px**, set independently, each with a reset.
  WCAG 1.4.4 asks for 200%; from the 16px default that is 32px, so the range clears it
  with headroom. Scaling the transcript alone means the reading column doesn't shrink,
  which is what happens if you lean on browser zoom instead.
- Browser zoom (`Ctrl` `+`) works and is not hijacked — `Ctrl+0` resets it. (It *was*
  hijacked: the digit-key code handler swallowed it. Fixed.)
- **Reflow (WCAG 1.4.10).** Below 960 CSS px — a narrow window, or 200% zoom on a
  1280 screen — the code sidebar becomes a drawer over the transcript, opened from the
  toolbar's **Codes** button (focus moves in, `Tab` stays inside, `Esc` or a click on the
  dimmed backdrop closes it — the click goes no further, so it never changes your selection
  — and focus returns to the button; `Ctrl+F` closes it and opens search, unless a menu
  or dialog is open inside it). The minimap
  narrows, and hides below 600px; the hotbar wraps instead of running off both edges.
  When the reading column itself is under 600px — which also happens on a desktop window
  with a wide sidebar and a wide minimap — the line number, timecode and speaker move to a
  line above the text that wraps (a long speaker name ellipsises; the full name stays in
  its tooltip and accessible name), so the text gets the width. Overlapping codes still
  take their lanes out of it — narrowed to 10px each, and further, down to a 3px stripe,
  when that is what it takes to leave the text about 12em (or 60% of the column, whichever
  is less). The section gutter goes compact there too: thin bands without the label pills.
  A band's tooltip carries its label, and a click on it opens the section's menu. The
  keyboard path, the selection's context menu (`Shift+F10`), is unchanged: it accepts,
  rejects and removes, but still cannot relabel or recolour (see Mouse-only below).
  Measured with the test fixtures, so the numbers depend on them. The text column on the
  20-transcript study project: 80px at 700px before, now 342px; 469px at 640px; 213px at
  320px. A stress transcript at 320px, with 32px text, line numbers, two 45-character
  speaker names, eight overlapping codes and four section dimensions: 201px (about 6em at
  that size, since 12em is wider than the window). No horizontal scrolling in any of them.
  The same stress transcript on a *desktop* window at 1024px still leaves its text 70px,
  because the full gutter (122px), the speaker column (184px) and eight full lanes (182px)
  all keep their width above 600px. Not yet solved.
  On a phone-width window the search bar's rows wrap: each text field takes a line of its
  own and the buttons flow under it (squeezed onto one row, the fields were about 18px
  wide and "All" slid under the close button). The bar is never taller than the
  transcript area; past that it scrolls.
  On a short window (640×400 is 200% zoom on a laptop), Replace and the filters make the
  search bar reach the row of floating controls along the bottom, and there is no room
  left for that row. While the bar is that tall the row gives way: the reading-settings
  button and the collapsed video pill at its resting spot hide, and "Back to selection"
  keeps only its arrow, at the far left. Where the bar would start under that arrow (a
  phone), the bar narrows to leave it a gutter, so it never covers one of the bar's
  fields. Its accessible name is unchanged. A video player you expanded, or a pill you
  dragged elsewhere, stays visible: it floats above the bar. Shorter still (568×320 or
  568×360), the bar reaches the hotbar (its top, or the handle sticking up from it), and
  the hotbar hides as well, including after you expand a collapsed one. Its digit keys
  still code a selected line. All of them come back when the bar shrinks or closes.
  An expanded player resting on a short window stays inside it (its header and collapse
  button used to run off the top at 568×320). The player as a whole is capped at the window
  height, and a tall video shrinks inside it (letterboxed) so both control strips stay on
  screen; a portrait 9:16 video at 568×320 used to push them off. "Back to selection" never
  rises above the top of the transcript: at 568×320 with 36px panel text its lift used to put
  half the arrow behind the tabs.
  In zen on a narrow window (under 960px), the exit pill owns the bottom row. It stays on
  one line (below 600px its Esc hint is hidden). "Back to selection" and the
  reading-settings button rest above it, and the video pill rests a row above those. Those
  heights grow with the panel text size, so none of them overlap even at 36px. The search
  bar stops above the exit pill and scrolls, so the pill never covers a search control.
  The reading-settings menu opens on whichever side of its button has room, scrolls when
  neither side does, and paints over its own button when it has to cover it. `Ctrl+F` does
  nothing while a dialog or menu other than the drawer is open, so search never takes
  focus behind a modal.
  Measured at 320×510, 320×800, 568×320, 568×360 and 640×400, light and dark, with search
  expanded, media collapsed and expanded, the hotbar collapsed then expanded, and zen at
  36px panel text (and zen at 600–961px wide, and at 320×320 with search expanded): no control overlaps another, apart from an expanded player over the
  search bar, which is allowed. One exception remains: in zen on a 320–360px-tall window,
  the expanded player covers the reading-settings button. Collapse the player to reach it.
  Not solved:
  - A short landscape window such as 568×320 (a phone turned sideways, or 400% zoom on a
    wide screen) still leaves little transcript. The hotbar covers the bottom of the
    transcript, and the video pill, which rests high to clear the two-row hotbar of a
    320px-wide phone, sits over the tab row there.
  - 400% zoom on a *short* screen (320×200 CSS px). The wrapped toolbar and hotbar cover
    most of the view.
  Zen mode is the way to read in both.
- Tooltips on the controls that carry `data-tip` are custom (one shared bubble, portaled
  above every panel, so nothing clips it) and scale **with the sidebar text size**, opening on keyboard focus
  as well as hover. Many controls still carry a plain `title` instead, and those stay at the
  browser's ~12px — the custom bubble is not yet app-wide.
- The minimap's "simplified" mode enlarges its marks and enforces minimum block sizes.

### Reading font
- The transcript and Browse excerpts can be set to **Atkinson Hyperlegible** (Braille
  Institute, SIL OFL), a face drawn so easily-confused letters (b/d, I/l/1, O/0) stay
  distinct. It ships embedded in the file — no CDN — so it works fully offline. System
  and serif are the other options; the chrome stays on the system font either way.
- The segment popover (click a lane bar) now scales with the **sidebar** text size, so
  its notes and buttons grow with the rest of the panel chrome.

### Keyboard
- Coding is fully keyboard-operable: `Tab` into the transcript, `↓`/`↑` to select a line,
  `Shift`+arrows to extend, `1`–`9` for the hotbar, `0` for the searchable palette,
  `Ctrl+Z`/`Ctrl+Shift+Z`, `Ctrl+F`, `PageUp`/`PageDown`/`Home`/`End`, `Esc` to back out,
  `Enter` to play the loaded media from the selected line, `Space` to play/pause it and
  `[`/`]` to change its speed (all three stand down while typing), `M` to open the selected
  line's AI mark (apply its suggested fix when one is offered, or reject it; pressing
  again cycles the line's marks), `Shift+F10` (or the Menu key) to open the selected
  lines' dialog — mark them as a section, add an event after them, or accept/reject an
  AI-proposed section overlapping them.
- So is everything around the coding: tabs switch and close from the keyboard; sidebar
  and Browse code rows apply on `Enter`; every code-management action (rename, recolor,
  merge, pin, delete) is reachable through a per-row `⋯` button (or `Shift+F10` — on
  hotbar tiles too), not right-click alone; a segment's lane bar is a real button — `Enter` opens its popover
  (notes, reject, delete, copy); panel dividers resize with arrow keys; search results
  are focusable and `Enter` jumps; the toolbar's Projects menu switches, starts, renames
  and deletes projects (deleting asks inline first), and each move is announced.
- The selection follows the keyboard: arrowing past the viewport edge scrolls it into view.
- Every focusable control has a visible focus ring (accent + a background gap, so it
  stays visible on any ground, including a coloured lane bar).

### Screen readers (new, and honestly provisional)
Wired in this pass; **not yet tested with real screen-reader users**, which is the next
most valuable thing anyone could do for this project:
- The transcript is a **focusable region**, not a `listbox`. It was one, briefly; the
  contract was deliberately dropped, because no `option` row can express this app's
  reading order plus its AI marks plus a whole multi-line selection at once, and a row
  announcing itself over the live region's account of the same thing is two voices
  disagreeing. The region carries an `aria-label` naming the keys that work in it, the
  rows carry no `role=option`/`aria-selected`, and a polite live region is the single
  voice for what changed. The list is also virtualized, so rows scrolled far away
  genuinely do not exist in the DOM and a document-cursor walk sees a window, not the
  transcript. Both compromises, stated plainly.
- A polite live region announces the things the eye gets for free: a code applied
  ("Coded lines 8 to 10 as workarounds"), undo/redo, segment status changes and
  deletions, import results, search-match position, AI-scan completion.
- An AI consent gate locks every control while its run is in flight (a disabled
  `fieldset`), so focus that the disabled Send drops lands on Stop, the one control
  left. Stopping clears the run's progress line from the live region and announces
  "Stopped. Nothing more will be sent." With no key set, the gate's primary button
  says so before anything is sent and opens Settings → AI over the gate; Escape there
  closes Settings only. A redaction term found in a code name or label is named in
  visible text, not marked by colour. Settings' default-model buttons carry
  `aria-pressed`, like the gate's picker.
- A run in any AI gate reports progress in one `role=status`
  line inside the dialog, and ends in a receipt in the same dialog: focus goes to
  its heading, which carries the outcome ("Done: 4 candidate codings", "Stopped: 2
  candidate codings kept"), never to Try again or Undo, which a stray Enter would
  press. A failure is `role=alert`. Review lands on the first result still waiting,
  with a visible "Show all" to leave the run filter. Summarize's "Draft ready" and
  "Saved" are headings that take focus the same way.
- Every modal is a labelled `role="dialog"` with `aria-modal`, a focus trap, and focus
  restoration to the opener. Popovers (segment editor, code menu, AI mark, color picker,
  settings) are labelled dialogs too, and `Esc` always closes and hands focus back
  (in the code menu's sub-forms it steps back to the menu first).
- **Focus never falls to the page** after an AI receipt, a verdict, or a map shortcut.
  The rules, all in `useDialogFocus.ts`:
  - The AI gates open with focus on their **heading** (static, `tabIndex=-1`), not the
    close X, so the title is in view under magnification; Tab goes on into the gate,
    and Shift+Tab from the heading wraps inside the dialog. The map's compact gate
    does the same with its title, so at 200% it opens at the top (what is sent and
    what it costs), not scrolled down to Send.
  - On close, focus goes back to the opener. When the opener is gone (a menu item that
    unmounted with its menu) or disabled (Ask's button once the question clears), it
    goes to the opener's **owner**: the nearest `data-focus-owner` container, which
    names what should take it (the AI menu's button in the transcript sidebar and the
    Codebook, the selected node or the canvas on the map, the panel heading in Assist).
    A receipt's Review from the transcript sidebar (Scan, Contextualize, Find
    sections) switches to Assist, which removes both opener and owner: focus goes to
    the Assist panel heading once it renders (`focusSoon`).
  - A verdict in an Assist list (Accept, Reject, Merge, Write in, Apply fix, a
    draft definition's verdict, deleting an Ask answer) moves focus to the next item's
    first action, else the previous one, else the panel heading (`refocusNeighbour`),
    and the verdict is announced once. Each action's name carries its item ("Apply
    fix: “tick marks” at P01:23", "Reject: “…” at P01:23", "Accept: small text at
    P01:3"), in every Assist list and the revision plan, so a list of buttons read
    alone still says which row each one acts on. The negative is always Reject.
  - A bulk accept (Write in all, Accept all) that has flagged items opens one
    confirm (`BulkConfirm`) with focus on its heading, the flagged items in words
    (not only struck through), and the safer choice first. After it, focus goes to
    the next group's button or the first row left; the revision plan, when it
    closes, hands focus to the map's view menu.
  - The map's inline AI asks put focus back on the node they were about when their
    confirm closes, and on the card or note their answer lands in, unless you have
    already moved on. A failed or stopped one puts it on the strip under the map's
    bar (Try again, else Dismiss), which also carries Stop while a run is going.
    Accept merge or Reject on a map card moves focus to the next capsule's caption,
    else the merged code, else the map's view menu.
  - Every AI provenance line ("AI · Luna · 2026-12-18") uses the researcher's local
    day, in one format, drafts included.
- Every icon-only control carries an accessible name; the tab strip is a `tablist`;
  the hotbar a labelled `toolbar`; code rows announce as "Apply code …, hotkey n,
  k segments" instead of a soup of child text; the code inputs are proper comboboxes;
  the minimap (a visual duplicate of the list) is hidden from the tree.
- In "short" speaker mode the full name rides along visually hidden, so a screen
  reader never gets stuck with the three-letter label.

### Not by colour alone (WCAG 1.4.1)
| Meaning | Colour channel | Non-colour channel |
|---|---|---|
| Which code a segment is | code hue | one of six **patterns** on the lane bar — **opt-in**, see the caveat below |
| Line is selected | accent tint | a **rail** down the left edge |
| Segment is rejected | faded hue | vertical **stripes** + an outline, and a `REJ` tag in Browse |
| Near-balanced speakers in a segment | amber | a **`!`** badge |
| AI: likely mis-transcription | amber | **dotted** underline |
| AI: which noticing lens | lens hue | **underline style** (wavy / double / dashed / thick / boxed / over-and-under for a proposed substitution) |
| Mark is an unjudged AI proposal | faded hue | **stripes** on its gutter band (its label pill is welded to that band), and on the minimap a **hairline border** around a ghost fill |

**Caveat on code patterns.** These are a **setting, off by default** (Settings → Coding →
*Code patterns*). Solid bars scan faster for a sighted coder, so the default favours them;
turning patterns on is what makes code identity independent of hue. Strictly, that means
QuAlly does not satisfy 1.4.1 for code identity *out of the box* — it satisfies it one
toggle away. Said plainly rather than papered over. The sidebar swatch mirrors whichever
mode is on, so the mapping stays learnable either way.

### Contrast (WCAG 1.4.3)
- Body and muted text meet AA (4.5:1) in both themes. `--muted` is not decoration — it
  colours line numbers, speaker labels, timecodes and code definitions — and it was
  failing at 3.45:1 until this pass.
- Researcher rows are quieted with a dimmer *colour*, not opacity. Opacity composites
  against whatever is beneath it, and the old `opacity: .6` dragged those muted labels to
  roughly 2.6:1 — the interviewer's own labels were the least readable text on screen.
- Honours `prefers-contrast: more` and `prefers-reduced-motion: reduce`.

### Privacy (an accessibility issue too)
Nothing is uploaded. There is no account, no telemetry, and no network call at all unless
you supply your own OpenAI key and approve each request — so no assistive-technology
workaround is ever forced through someone else's server.

---

## What does NOT work yet

Listed plainly, worst first. These are real; do not read the README as claiming otherwise.

1. **Screen-reader support is wired but unproven.** The semantics, names, live
   announcements, and focus management described above are new and have been verified
   only against the accessibility tree and by keyboard simulation — not by an actual
   NVDA/JAWS/VoiceOver user doing real coding. Virtualization remains a structural
   tension: rows scrolled far away do not exist in the DOM, so document-cursor browsing
   sees a window, not the whole transcript. Treat "supported" as unearned until someone
   who relies on a screen reader has coded a real transcript with it.
2. **Mouse-only interactions with no keyboard equivalent:** dragging a segment's edge to
   resize it (the popover has no range editor yet), dragging a **section**'s endpoint grips
   in the gutter (the same gap, for the same reason — and the gutter overlay itself is
   `aria-hidden`, so its label pills are decoration, not controls), **relabelling or
   recolouring an existing section** (the pill's own menu opens on a click of that pill —
   or of its band, where a narrow column drops the pills — and the gutter overlay is
   `aria-hidden`, so nothing but a mouse can reach it), and the minimap
   (navigation duplicate; keyboard has Home/End/PageUp and back-to-selection).
   Marking a section by hand is NOT on this list: the line-row dialog's "Mark these lines
   as…" form is reachable by the same `Shift+F10` / Menu key as everything else in it,
   and so is removing one: that dialog lists the accepted sections overlapping the
   selection, each with its remove button.
   A section's *verdict* is deliberately not in that list: an AI-proposed section is
   accepted or rejected from the line-row dialog (right-click a selected line, or press
   `Shift+F10` / the Menu key on the selection) and from the Assist tab's Sections
   panel — both ordinary buttons in the tab order,
   because a verdict reachable only through an aria-hidden overlay would be reachable only
   by mouse. `Alt`-click dismissal of an AI
   mark left this list: `M` now opens the selected line's mark popover, which carries
   the Reject (and apply-fix) buttons.
3. **Lane bars and the close-call badge do not scale with the transcript font size.** Set the
   text to 48px and the code lanes stay where they were, unless you separately raise the
   lane-width setting.
4. **Chrome ignores OS text-size preferences.** Toolbar, tabs, settings notes and the video
   dock are hard-coded in px, so a browser minimum-font-size or OS text scaling does nothing
   to them. Browser zoom is the only lever (the toolbar now wraps instead of clipping at
   high zoom), and it grows everything.
5. **No high-contrast palette.** The five primaries are hue choices, not contrast choices.
   (They *do* all clear AA against the text drawn on them — teal and green were failing at
   3.96 and 4.26 and have been darkened, with a test that now blocks a regression — but
   none of them is a genuine high-contrast mode.)
6. **The minimap still encodes codes — and a section's value — by hue alone** — it is a
   canvas, so the CSS patterns don't reach it. (Speakers *are* now on their own rail there,
   and it follows the quiet/normal/bold weight you set rather than a hardcoded "R". It is now
   hidden from screen readers as a duplicate view.) *Status* there is no longer hue-only:
   agreed-to marks are solid, and a proposal waiting on you is a ghost fill inside a hairline
   **border** — presence of an edge, not a shade of the same colour. Rejected is the same
   ghost with no border. One caveat, stated: on a one-line mark there is no room for a border
   to have an inside, so it degrades to a wash — deliberately toward the lighter reading, so a
   proposal never passes for something you agreed to.
7. **The patterns that vary vertically restart at each row boundary** within a multi-line
   segment. A minor seam, but visible.

## If you use QuAlly with low vision

Please open an issue and tell us what breaks. The list above is what we *know* is wrong;
the useful list is the one we haven't found yet.
