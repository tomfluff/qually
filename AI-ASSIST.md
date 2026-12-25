# AI coding assistance — scope & decisions

Branch: `feat/ai-coding-assist`. Decided 2026-07-24 (Yotam + Claude).

The line that governs all three features: **the AI proposes, the researcher
decides.** No code, coding, section, definition or line changes without an explicit
accept. What only annotates or arranges is applied when the answer arrives: grounding,
theme groups and map areas (each one undo step), map notes, and Ask's answers. This
extends the existing promise ("marks instances, never codes") — the Welcome/README/AI-tab
copy must be updated honestly when F2/F3 ship (see "Copy changes").

Build order: **F1 → F2 → F3** (as originally listed).

## Shared infrastructure (exists today)

- `callJson` structured output, redaction, per-request approval preview
  (AiCheckModal pattern: what's sent, cost estimate), `aiLog` for the methods
  appendix, model tiers (Terra/Sol hinted for interpretive tasks).
- **Redaction finds only what is listed** (`ai/redact.ts`): no names are guessed. A term
  matches as a whole word (anywhere, in scripts without spaces), whatever its capitals,
  apostrophe style or spacing. A nickname, another spelling or a dropped accent is a
  different term.
- **How a run splits into requests** (`ai/pack.ts`, 2026-08-31; corrected after
  review 2026-09-01). Every chunker used to count items — 40 lines, 12 excerpts
  — which is a proxy for size that a real transcript breaks both ways. Measured
  on 2400 short utterances against a 60-code book, a suggest run sent **60
  requests that were 97% overhead**: 4.4k tokens of codebook and system prompt
  to carry 114 tokens of transcript, paid sixty times. Budgeting on
  `estimateTokens` instead sends 12 requests for the same words — 300k tokens
  down to 68k. Sizing uses the REDACTED rendering, because a one-character
  redaction term becomes a twelve-character placeholder and packing what is not
  sent misses by multiples.
  Four rules, in the order they win: `hardCap` (a request the model cannot read
  is worse than an expensive one, and `callJson` has no preflight — this beats
  the floor); `maxItems`; `minItems` (a window is the context the model judges
  from — pure size-packing gives a dense transcript three-line windows: cheaper
  requests, worse answers); then `budget`. An item larger than the cap on its
  own is still sent, alone, and named in `oversize` — losing it would be uncoded
  text the run reports as read.
  **The wide window is only safe because the guard now speaks.** 200 lines is
  five times the old exposure to the model answering with a line id it was never
  shown, and `sanitizeSuggestReply` drops those without a word — which reads as
  "nothing here". `suggestChunk` returns `rejected` and the modal reports it. The
  ceiling itself is not empirically validated; the count is what makes finding
  out safe.
  Grounding takes no floor (an excerpt is judged on its own) and gains nothing
  in cost, but its request sizes stop varying 5.6x with excerpt length. Its
  sanitizer also stopped pre-filling an empty record for every sent item: an
  item the model never mentioned was being written down as grounded-with-nothing
  and retired permanently, which is not the same claim as "no evidence here".
  Boundaries move, so re-running over an already-swept transcript proposes
  differently for the same lines; `overlapsExisting` is keyed on span+code, so
  accepted and rejected memory still holds.
  `summarize` was the last run with no token cap at all — one call over the
  whole selection, no window to fall back to — and now carries the same 120k
  ceiling as `ask`, so every AI run in the app is bounded before it is consented
  to. (It was not: the codebook runs sent one request of any size, and long
  coded passages reach 300k tokens on a 16-code book. Since 2026-12-25 Draft
  definitions, Find duplicates, Group into themes, Sort into areas, Consolidate,
  Find similar codes and the map's confirms refuse above `CODEBOOK_TOKEN_CAP`,
  180k as for sections and contextualize, with `TooMuch` saying so above a
  disabled Send. Not bounded yet: the codebook that rides every Suggest and Find
  request.) Trimming the codebook was
  measured and rejected: 1.4x on its own against packing's 8x, and it costs the
  exemplars that anchor a code's meaning.

## The gate, shared (2026-12-18, wave 1 of the unification)

Every consent gate is built from the same pieces in `components/AiModal.tsx`, so
what it promises is said once:

- **One consent sentence** in the pinned footer, the same in all thirteen gates and
  the map's confirms: "This goes to OpenAI. Transcripts are participant data: send
  them only if your consent form and ethics approval allow it." Each gate keeps a
  plain statement of what it sends ("This sends 23 lines of P01…") above its
  controls; the consent itself can no longer scroll out of view while Send stays
  visible (`SendFooter`). While no redaction terms are listed, it adds that no names are
  hidden, in every gate and the map's confirms.
- **The preview is the material, and says so.** "Exactly what leaves your device" shows
  the redacted material; a line under it says the app's instructions go too (counted in
  the tokens). They hold no transcript text; Consolidate, Where does this belong and
  Name this area add a few of your code names to them as examples of your naming style.
- **Travels as written** (`TravelsAsWritten`, `ai/travels.ts`): code names, section
  labels and a contextualize brief's [terms] go out unredacted on purpose, so the
  model can name them back. The gate now says which of them this run sends, says
  where other material comes from (Suggest's codebook examples come from every
  transcript, with every speaker, whatever is picked in the gate), and warns when
  one of the researcher's redaction terms appears inside them — matched with the
  redactor's own rule, so the warning and redaction agree. It warns; it does not
  block.
- **The key is checked before Send.** With no key set, the primary button reads
  "Add your OpenAI key to send" and opens Settings → AI on top of the gate
  (`openAiSettings`, a `qually:settings` event); `onKeyChange` turns it back into
  Send as soon as a key is saved, and focus returns to the same button. The check
  inside each run stays as a last resort.
- **Everything is locked while a run is in flight.** The gate body is a
  `<fieldset disabled>` (`AiBody`), so the model, ticks, briefs, filters and pickers
  cannot change mid-run — seven gates had left the model picker live. Every run
  function goes through `useRunGuard`, a ref set before the first await, so a
  double click or a second Ctrl+Enter cannot start a second paid run.
- **Stopping clears the progress line.** Stop, in a gate that closes on Stop,
  cancels the queued polite announcement and says "Stopped. Nothing more will be
  sent." instead of leaving "Suggesting codes…" in the live region. (Said by Stop
  itself: Ask closes itself on success and is not stopped.)
- **Stable names.** The gate title, progress line and error prefix use one name per
  feature: Scan for observations, Suggest codes, Find passages, Find sections,
  Contextualize, Summarize session, Ask, Ground codes, Draft definitions, Find
  duplicates, Consolidate, Group into themes, Sort into areas, Find similar codes.
  Launchers may say more ("Find more of this…") but open the gate of that name.
  The log's task ids (`suggest`, `group`, …) are data and did not change.

## A run, and how it ends (2026-12-18, waves 2 and 3: every gate)

Every gate's run goes through `components/useAiRun.ts` and ends in
`components/RunReceipt.tsx` (wave 2: Suggest codes and Find passages; wave 3: Scan,
Find sections, Contextualize, Summarize, Ask, Find duplicates, Group into themes,
Sort into areas, Match with AI, Consolidate, Draft definitions, Ground codes).

- **A run has an identity.** Each approval gets a `runId`, written on every AI log
  row it causes (and in the AI log CSV) and on every candidate coding it lands
  (`Segment.runId`, session and autosave only — the project file's segment contract
  does not carry it). The same id is the run's prompt-cache key: opaque, never
  researcher data.
- **The run holds the project.** `holdAi()` keeps `aiBusy()` true for the whole
  run, not only while each request is out, so a project switch between two
  requests cannot let the rest answer into the project switched to.
- **Each request has a state**: never sent, in flight, done. The dialog shows one
  `role=status` line while the run is out ("Request 2 of 3 · 4 candidate codings so
  far") instead of announcing through the app-wide region.
- **The gate never closes on its own.** Done, Nothing found, Nothing new
  (all already decided), Nothing usable (answers unusable, with or without some already
  decided), Stopped
  and Failed are all receipts in the gate. Focus goes to the receipt's heading,
  which carries the count ("Done: 4 candidate codings"), never to a button. A
  failure is `role=alert`, in one place. Stopped and Failed say which requests
  finished and what they landed (kept), which one was in flight (it left the
  device and may be billed; its answer is ignored), and which were never sent. When
  its cost never came back, the total says it leaves that request out, and still
  says so after a Try again that goes through ("not counting an earlier attempt
  that may have been billed"; Summarize's Draft ready has the same line).
- **Try again** resends only the requests that never completed, under the same
  run, and only while the approved inputs are unchanged (a fingerprint of lines,
  codes, speakers, model and redaction terms). Beside it on every Stopped or Failed
  receipt, "Change the request…" goes back to the gate for a fresh approval, to
  pick another model or a narrower scope.
- **Review** opens Assist → Suggest codes filtered to this run's candidates still
  waiting ("from the run at 01:31 · Show all"), with focus on the first. The list's
  own filter is untouched underneath; leaving the panel or the Assist tab, or
  switching project, drops the run filter (`reviewRun.ts`, session state).
- **Undo this run** deletes the run's candidate codings as one undo step, with a
  Decisions row like Clear candidates, and closes the gate. Elsewhere it is the
  run's own undo step (Find sections, Draft definitions, Group, Sort into areas),
  offered only while nothing has been done since (the run's entry is held by
  identity and must still be the newest, so the 80-step cap cannot make it name
  a later step); Ground codes puts back each
  segment's previous grounding and marks its Decisions row reversed, and offers
  this also when the run replaced earlier groundings with none.
- **An empty answer keeps what is waiting**: Find duplicates keeps its waiting
  pairs, Consolidate (whole codebook) its pending plan and placements, Group and
  Sort into areas their layout. "Nothing landed" stays true.
- **What a re-run replaces is said before Send and on the receipt.** Contextualize
  answers again for every line it may rewrite, so the substitutions still waiting there
  go, even when it finds nothing. A whole-codebook Consolidate replaces the pending plan;
  one scoped to some codes, and Where does this belong, replace what is waiting for the
  codes they touch; a new draft definition replaces the one waiting. The gate's footer
  gives the count (`replaces` on `SendFooter`), the receipt says how many went, and Undo
  this run brings them back.
- **Unusable answers are explained per feature** (`unusableWhy` on the receipt):
  Suggest and Find name a line or code not sent for coding, or repeat an answer (a
  proposal overlapping one the same run just landed for that code is a repeat, not
  "already decided": `overlapKind`); Scan quotes words not in the
  line; Contextualize a quote not found once, or a term not in the brief; Ground
  codes quotes words not in the excerpt (the segment keeps the grounding it had,
  and stays eligible); Find duplicates, Find similar, Group, Sort into areas and
  Consolidate name a code not sent, or repeat one. Ground codes also says how many
  excerpts it sent got no answer at all (`unanswered` from `groundChunk`): they
  hold no record, so the next run asks about them again. Draft definitions says
  the same of codes it sent that got no draft (`unanswered` from `describeCodes`).
- **An answer that arrives as Stop is pressed** is logged with its cost and
  ignored: the request stays "in flight" on the receipt.
- **Summarize** ends in "Draft ready" (focus on that heading, never on Use). A
  draft not used yet, and the summary one replaced, are kept nowhere else, so a
  click beside the dialog does not close it.
  After Use or Replace the gate stays, with "Saved": Replace offers "Restore my
  previous summary" until the gate closes, which also marks the summary's
  Decisions row reversed. Summaries are outside Ctrl+Z, so this is their way back.
- **Ask** lands one answer, even one that finds nothing ("the note says so");
  "Read the answer" puts focus on its question at the top of Assist → Ask. A
  point the model says twice is kept once, with the citations of both
  (`sanitizeAskReply`), like an exact repeat in every other feature.
- **The run readout** in each per-transcript list (Suggest, Scan, Find sections,
  Contextualize) and on the codebook gates (Ground, Draft definitions) says the
  last attempt and how it ended, apart from the last run that finished
  (`runReadout` in `ai/run.ts`: "last run 18 Dec, stopped · last finished 10 Dec"),
  then coverage and what is waiting. A stopped or failed run never reads as "run".
  Find's candidates wait in the Suggest list and say "Find · model"; the Suggest
  choose list counts them apart ("5 waiting (2 from Find)"). Consolidate's line
  leaves out the map's Where does this belong: same task in the log, told apart
  by its `pid`, "(where: N codes)" (`consolidateRows`; rows from before
  2026-12-25 read "(focus: N codes)" like Consolidate for chosen codes, and count).
- **A reload mid-run** re-sends nothing. Each request is marked in localStorage
  before it leaves (`ai/inflight.ts`) and cleared once its row is saved to disk; a mark
  left at the next boot becomes an AI log row with outcome `interrupted`, counted
  with the unfinished requests. Each mark carries its tab (an id in
  sessionStorage, which a reload keeps): a second tab opened on the same project
  leaves the first tab's live requests alone, and takes another tab's mark only
  once it is 15 minutes old. Known limit: a duplicated tab copies sessionStorage,
  so it shares the id.

## What is recorded, and where it is listed (2026-12-18, wave 3)

- **The AI log CSV carries the cache columns**, `cachedTok` and `writeTok`, after
  `outTok`. Blank, not 0, on rows written before they were recorded.
- **Runs applied as a whole leave a Decisions row**: grounding (`ground`: the codes
  grounded, `moved` = codings grounded), theme groups replaced (`group`) and map areas
  replaced (`areas`: the codes placed, `moved` = groups or areas), and a drafted
  summary used (`summary`: no codes, `pid` names the transcript; the CSV's last
  column, `transcript`). Source `ai`, with the model. A gate writes one with
  `logRunDecision(kind, { codes, moved, model, pid })` after the change lands, so
  undoing the change marks the row reversed. A Ground run is one undo step
  (pushed before its first landing), so Ctrl+Z takes back the grounding and marks
  its row; its receipt's Undo this run puts back each segment's earlier grounding
  even after other steps, and marks the row too. Try again revises the run's one
  row (`reviseRunDecision`) rather than adding a second. A summary is outside the
  undo history, so Ctrl+Z never marks its row reversed; Restore my previous
  summary does, with `markDecisionUndone`. These kinds need a v3 file (a v2 build
  counts every AI row as a codebook proposal) and no new version: every v3+ build
  counts from a fixed list of kinds and keeps an unknown kind as written.
- **The methods paragraph** keeps them out of the codebook and coding counts, and
  says them apart: "also used model output without a verdict on each item:
  grounding on 12 codings, 1 set of theme groups…". With such a row present, "the
  model applied nothing" becomes "applied none of these". Definition verdicts are
  counted too: "reviewed N definitions drafted by a language model: A accepted as
  written, E edited before accepting, R rejected" (an edited accept carries
  `edited: true`; older rows are read from their reason).
- **Summarize session…** is in the transcript sidebar's AI menu with the other
  per-transcript runs.
- **Transcription errors are listed in Assist → Observations**, in their own lens
  group (and under their transcript), with **Apply fix** (the mark popover's own
  `applyFix`, shown only when the scan gave a fix), **Reject** and **Open**. They
  are never "coded"; the count line names them apart, and the Assist menu's badge
  counts the panel's own list (`notices.ts`), so it no longer counts marks a line
  edit retired. Substitutions stay in Contextualize.

## Review and record (2026-12-18, wave 4: D2, D3, D8)

- **Reject everywhere (D2).** Every "not this one" is **Reject**: Observations,
  transcription errors and substitutions (Dismiss before), Find duplicates (Skip
  before), Consolidate's merge cards (Skip) and revision-plan rows (✗). Each Reject
  is one undo step and writes a Decisions row, and is remembered so the same
  proposal does not come back:
  - **marks** (`rejectMark`): kept on the line's flag record (`LineFlags.rejected`:
    lens and quote, plus the replacement for a substitution), so neither a scan
    under an added lens nor Contextualize's deliberate re-read brings it back. It is
    keyed to the line's text hash, so an edited line (a typed edit, Apply fix,
    Write in) forgets it. The undo entry is the line's own (`kind: "line"`) with
    a `mark`: Ctrl+Z puts back that one mark against the record as it is now (a
    scan that landed marks on the line since keeps them), marks the `reject-mark`
    row reversed, and stays where you are (Assist does not jump to the
    transcript). Contextualize counts refused ones as already decided on its
    receipt.
  - **renames and rejections on the revision plan**: the `dismiss` row names the
    `action` (and the `newName` offered), and `refusedPairs` carries both, so the
    same rename or rejection of that code is dropped like a refused pair. Another
    name for the code is another proposal. Rows written before 2026-12-25 have no
    `action` and refuse nothing.
  - **merge pairs**: the `dismiss` row is the memory (`refusedPairs`, which the
    wording sweep already used). Find duplicates drops a refused pair (counted as
    already decided). Consolidate keeps no two refused codes in one of the
    clusters it proposes, and drops refused merge actions (`applyReconcilePlan`,
    which returns the clusters and actions it dropped, so the receipt's total and
    breakdown count only what is waiting; an action the codebook as it is now
    cannot take, such as a rename onto a name another code holds, counts as
    unusable); capsules already on the map or made
    by hand are left alone. A whole-codebook run whose every proposal was
    refused replaces nothing: what was pending, and where you placed it, stays.
    Where does this belong says "left out" for a refused pair instead of
    announcing it as on the map. Scan for observations counts a repeated
    rejected mark as already decided (`addFlags` returns what landed). Rejecting a pair in one finder trims it from
    what the other has waiting, in the same undo step. A rename makes the memory
    stale, unless it changes only the case or spacing of the name.
- **Merge proposals are study data (D3).** `mergeProposals` in the store, the
  undo snapshot and the project file (`parseProject` validates them); a reload
  keeps the review. A run's proposals join those waiting (a fresh answer replaces
  the same pair); a rename carries them, a merge or delete drops them. Find
  duplicates has Undo this run.
- **Provenance.** Each proposal row shows "AI · model · date" (`Provenance.tsx`):
  marks (the model and time of the scan or re-read, stored on each mark, since
  two runs can mark one line),
  substitutions, merge proposals and Consolidate's merge cards. Actions read
  {primary verb}, Reject, Open, and each carries its item in its name.
- **Bulk through one confirm (D8, `BulkConfirm.tsx`).** It keeps the feature's verb
  ("Write in all 3 in P01?"), spells each flagged item out in words, puts the safer
  choice first (the other N, then all, then Cancel), reads the items live so its
  counts are current, and the result is announced ("10 accepted; 1 left to review
  one by one"). One Ctrl+Z takes back what was applied. It appears only when
  something is flagged:
  - Contextualize **Write in all**: a quote wider than a short reference;
  - Suggest codes, **Accept all N** per transcript (new; `acceptCandidates`): a
    span that takes in speech by a speaker who reads as the interviewer
    (`guessQuiet`);
  - Definitions, **Accept all N** (new; `acceptDefDrafts`, a Decisions row each):
    a draft that replaces a definition you wrote, or one that changed since.
  - Sections' Accept all has no flags and applies directly, as before.
  - The revision plan's **Accept all** now takes the renames only ("Accept all 3
    renames"); a row that rejects a code's excerpts is decided one at a time. The
    old inline confirm (which did not re-check its counts, bug 8) is gone.
- **The run readout** now also heads Find duplicates (with what is waiting),
  Group into themes / Sort into areas, Consolidate (with what is pending) and the
  Summarize picker (`RunReadoutLine.tsx`). Group into themes and Sort into areas
  each report their own runs (logged as `group` and `areas`).

## The map shortcuts (2026-12-18, wave 5: change 11)

The four asks on the map (Describe this group, Argue against this merge, Where
does this belong, Name this area) open a compact gate (`MapAiGate` in
`AiModal.tsx`), small enough to leave the map in view, with a full gate's parts:
the feature's name marked "(AI)"; what is sent to OpenAI with the redaction count,
tokens and price; this run's model; "Exactly what leaves your device" (the
redacted payload, built when opened); "Travels as written" with its redaction
warning; one line saying what Send changes; the consent sentence; Send and
"Cancel — send nothing". Escape cancels.

- **One at a time, through `useAiRun`.** Stop, the project hold, the AI log and
  Try again come with it. While one runs, a strip under the map's bar says what
  it is doing, with **Stop**. When it ends the strip says what happened, with its
  cost, and stays until dismissed: the answer (with "Show the group" where there
  is somewhere to go), "stopped. Nothing was written", or "failed: …" with **Try
  again** while the inputs are the ones approved. Focus goes to the node the
  answer is about, or to Try again after a failure. Leaving the map stops a run,
  as closing a gate would, and says so.
- **Where does this belong** still clears pending proposals that touch the codes
  it reviewed, even when its answer is "fine where they are", and the strip says
  how many it cleared.
- **Its target gone.** A card settled while its note was being written, or codes
  deleted while an area was being named: the answer is dropped and the strip and
  the announcement say so.
- **Paid notes stay.** A group's description and the case against a merge are
  written outside undo (`setClusterNote`), and `restore` keeps the live notes on
  any capsule that still stands (`keepNotes`): Ctrl+Z on some other change no
  longer erases an answer that was paid for. Only a note that changed moves; an
  unchanged one keeps the snapshot's member list, so undoing a rename does not
  mark it "may be outdated". Each note shows "AI · model · date".
- **Card verdicts.** Accept merge and Reject name their item, announce what they
  did, and move focus to the next capsule's caption (else the merged code, else
  the view menu), never to the page.

## Where runs start (Assist tab)

Observations and Suggest both group by **transcript** or by their own axis (lens /
code), and both start their run from the same two places: a full-width button above
the list, and a sparkle on each transcript row. The row's sparkle preselects that
transcript; the button preselects nothing and the consent gate's primary action
stays disabled until you pick. AiCheckModal and SuggestModal each take `pid` +
`choose`: a transcript's own code sidebar passes `pid` alone and keeps the scope
locked, Assist passes `choose` and shows the picker (lines, last run, what it
yielded — read from `aiLog` + the live marks/candidates).

## F1 — Grounding highlights (first)

What in a coded segment actually carries its code.

- **Call:** per segment — excerpt + code name + definition → exact quote
  spans (verbatim substrings, same guards as the scan: drop non-substrings).
- **Batch:** one run scans every accepted segment of a transcript (chunked,
  one approval).
- **Storage:** `aiGrounds: Record<sid, { hash, spans: {lineId, quote}[] }>` —
  invalidated by excerpt hash (line edit, resize, recode ⇒ stale, drops out).
- **Display (decided):** Browse excerpts emphasise the grounding quotes;
  segment popover shows them. The reading view is untouched.
- **Cost:** small — excerpts only.
- **Which codes** (2026-09-04): the same picker Find and Draft definitions use,
  preselected with the codes ticked in the Codebook. It was every code or
  nothing, and grounding two codes meant paying for the whole book.

## F2 — Merge near-duplicate codes (second) — SHIPPED

Built in the Assist tab (a "Merge codes" panel beside Observations): one-shot
`dedupeCodes` over the codebook (name + def + up to 3 exemplar excerpts each),
consent modal (MergeModal) with payload preview + per-run model picker, proposals
rendered inline with a flippable direction, accept per pair via the existing
undoable `mergeCode`. Honesty copy (README + Settings → AI) updated to
"proposes… applies nothing without your decision".

### Original plan

- **Call:** one-shot — codebook (names, definitions) + up to N sample
  excerpts per code (token-capped) → merge proposals
  `{ from, into, rationale }`.
- **Flow:** button in Browse (the codebook's home) → approval preview →
  proposals modal → accept per pair → existing merge machinery (undoable).
  No persistent AI state; a rejected proposal is just closed.
- **Guards:** needs ≥2 codes with segments; proposals only, never auto-merge.

## F3 — Suggest codes from the researcher's own codebook (third) — SHIPPED

Two launch surfaces, one modal: a transcript's code sidebar (scope locked to that
transcript) and the Assist tab's Suggest panel — its "Suggest codes" button
(nothing preselected) or the sparkle on any transcript row (that one preselected).
ai/suggest.ts chunks ONE transcript into token-budgeted windows (see pack.ts;
was a flat 40 lines), each sent with the codebook (name + def + up to 2
exemplars). SuggestModal is the consent gate
(transcript picker when launched from Assist — lines, last run and candidates per
row from aiLog; payload preview, cost, per-run model picker, Terra hint).
Proposals land as candidate segments (proposedBy "AI · <model>", status
"candidate") via addSegment, skipping any range already carrying that code
(overlapsExisting — accepted or rejected, model-independent = rejection memory).
Reviewed in the Assist tab's "Suggest" worklist (Accept/Reject/open via setStatus)
and striped in the transcript. sanitizeSuggestReply is the trust boundary
(existing code + in-window range only). Unit-tested.

### Original plan

- **Call:** chunked windows (like the scan) with the codebook + a few
  exemplar excerpts per code → proposed segments `{ startLine, endLine,
  code }`, existing codes ONLY (no new code invention — that stays with the
  researcher).
- **Landing (decided):** candidate segments, `proposedBy: "AI · <model
  name>"` (e.g. `AI · Terra`) — review happens in the machinery that already
  exists. Exports then support intercoder-agreement work against a machine
  second coder.
- **Rejection memory:** rejected AI candidates are remembered
  (pid+range+code key, like dismissed marks) so re-runs don't resurface them.
  Skip ranges already carrying the same code.
- **Cost:** the expensive one — window + codebook per chunk. Preview shows
  the estimate; Terra recommended in the modal hint.

## Copy changes (ship with F2/F3, not before)

- Welcome + README: "marks instances only" → "proposes — marks, merges and
  candidate codings — and applies nothing without your decision."
- AI settings intro note: same reframe, one line.
- ACCESSIBILITY.md unaffected (review flows are the existing keyboard paths).

## Out of scope (raised, deliberately not now)

- Embeddings/vector similarity (no infra, LLM judgment suffices at codebook
  scale).
- New-code invention by the AI (crosses "coding stays yours").
- In-transcript grounding underlines (revisit after F1 lands in Browse).

---

## F4–F6 — the consolidation suite (SHIPPED 2026-08-23, Waves 0–2)

Same line, extended: **the AI proposes, the researcher decides** — and now the
record says which was which.

- **The decision ledger** (`state/store.ts`, `provenance.ts`, Assist →
  Decisions). `aiLog` records what was ASKED of the model; the ledger records
  what the researcher DID with the answer. Every merge / rename / withdrawal /
  deletion / set-aside carries its reason, its source (`you` / `wording` /
  `ai` + model) and the size of what moved. Exports as `decisions.csv`; the
  methods paragraph is counted from it, never written by a model.
- **The offline wording sweep** (`sweep.ts`). The whole book at once, on the
  device, no key: two tiers (one name's words inside another's, vs merely
  shares wording), a negation guard so valence flips never reach the confident
  tier, and refusal memory read out of the ledger's dismiss rows.
- **Codes with few excerpts** (`components/TailQueue.tsx`). One such code per screen,
  keep / fold / set aside, walked in both directions. The ledger is its memory.
- **What separates these two?** (`components/TellApartModal.tsx`). The
  researcher writes the distinguishing sentence BEFORE any model is asked, and
  it becomes both codes' definitions. The `define` row refuses the pair like a
  Reject, so neither finder proposes it again. Failing to write it merges, with that
  failure as the recorded reason.
- **Argue against this merge** (`ai/reconcile.ts: argueAgainst`). Same model,
  opposite job: the strongest case that a proposed merge is wrong, with "no
  real case" a first-class answer drawn as a shrug.
Copy note: the Welcome/README reframe promised above still says "proposes —
marks, merges and candidate codings — and applies nothing without your
decision". That remains true of every surface here, and the Decisions panel is
now the place a reader can check it.

---

## F7 — Propose sections (stretches) from a study brief — SCOPED 2026-08-25

Same line, once more: **the AI proposes, the researcher decides** — and here the
researcher also decides, in advance, what the AI is *allowed to say*.

A within-subject session has a shape: warm-up, task 1, condition switch, task 2,
debrief. Today that shape is marked by hand, span by span, on every transcript.
The researcher knew the shape before they opened the first file — they designed
the study. F7 lets them state it once and have each transcript marked against it.

Sections are **stretches**, not segments: `{pid, start, end, dim, value}` — the
axis and the label within it (see `stretches.ts`). A code is an interpretation of
what was said; a section is a fact about where in the session it was said.
A `Marker` is a moment, a `Segment` belongs to the codebook; neither fits.

Reviewed 2026-08-25 (Fable + Codex) before any code. Their findings are folded
in below; the four that changed the design are marked **[review]**.

### The closed vocabulary

The model may **never invent a label** — the same rule F3 holds for codes, and
for the same reason. But sections differ from codes in where the list comes
from: a codebook already exists in the project, whereas the study design lives
in the researcher's head until they write it down.

So the brief carries it: prose *plus* declaration lines in a tiny grammar.

```
phase: warm-up, task 1, task 2, debrief
condition: baseline, beacon
```

Everything else is free prose about the study — how the session ran, what the
switch sounds like, what to ignore — and rides along as context.

- **The parse is the guard.** What parses out is exactly what the sanitizer will
  accept back; anything else is dropped, not negotiated. Parsed once into an
  immutable snapshot the run closes over, used twice — in the prompt and at the
  trust boundary — so editing the brief mid-gate cannot desync them.
- **The parse is shown before sending**, beside the payload preview: "I will
  accept exactly these: phase → warm-up / task 1 / task 2 / debrief". A
  misparsed line is then something the researcher SEES.
- A brief that declares nothing **blocks the run**. No vocabulary, no guard.

Grammar decisions (all previously unspecified — **[review]**):

- A declaration is a **bulleted** line — `- dim: v1, v2, …` (or `*`/`•`). The
  bullet is what keeps the grammar honest: without it any prose sentence holding
  a colon (`Note: participants were tired, confused`) parses as an axis, and a
  false declaration does not merely misread — it WIDENS the guard, which is the
  one thing the parser exists to prevent. Nobody writes a sentence beginning
  `- word:` by accident, and a bulleted list of axes is what a researcher would
  write anyway. (An earlier draft tried "no whitespace in the dim"; `Note` has
  none, so it stopped nothing.)
- Declarations may appear anywhere in the brief; order is irrelevant, and the
  prose may lead.
- Repeated dims merge; duplicate values collapse; empty items are dropped.
- Labels are compared **case-folded and Unicode-NFC-normalised**, and stored in
  the **declared** spelling — except where a stretch already in the project
  carries that label in another spelling, in which case the EXISTING spelling
  wins. `markStretch`, `stretchDims` and `coverageOf` all compare dim/value
  case-**sensitively** (`store.ts`, `stretches.ts`), so without this a declared
  `phase: warm-up` over a hand-marked `Phase: Warm-up` silently forks the
  project into two identically-coloured gutter columns.
- A comma cannot appear inside a label; a colon may (only the first splits).
  Pairs are keyed `dim\u0000value`, never joined by a space — a label may
  contain spaces, and `"chart type"+"bar"` must not collide with
  `"chart"+"type bar"`. Control characters are stripped from every label first:
  a separator only separates if it cannot appear in what it joins, or a declared
  `a`+`b\u0000c` and a replied `a\u0000b`+`c` build the same key.
- Matching is lowercase, not full Unicode case folding, so `STRASSE` and
  `straße` are different labels. That fails safe — the pair is not found and the
  proposal is dropped — which is the only direction this guard may be wrong in.
- An unrecognised `status` read from a project file becomes `candidate`, never
  absent: absent means "the researcher marked this", so deleting a typo'd status
  would launder an unjudged proposal into evidence that counts.
- `SectionProposal` is a **branded** type minted only by `sanitizeSections`, so
  `landSections` cannot be handed a raw model reply by a later caller who did
  not know the vocabulary check was the point.
- **Labels are never redacted.** They are the researcher's structural
  vocabulary, not participant speech — and a redacted label would come back as
  `[REDACTED_n]` and match nothing. Same split F3 already makes between code
  names (sent plain) and definitions/excerpts (redacted). Prose in the brief IS
  redacted, and `why` is restored before it is ever shown.

### The remembered brief

```ts
studyBrief: Record<string, string>   // "" = the project default, [pid] = an override
```

Project data: it describes the study, so it travels with the project file. One
field covers all three things asked for — remembered, reused across transcripts,
adaptable per transcript. The gate opens on `studyBrief[pid] ?? studyBrief[""]`;
edits apply to that run alone unless *Save as the study default* or *Save for
this transcript* is pressed. A run never silently rewrites the brief.
An override is removed by *Use the study default again*, which **deletes the
key** — storing `""` would otherwise read as a deliberate empty override and
suppress the default (**[review]**).

### The call

- **Whole transcript, one call.** A window (F3's shape, whatever its size)
  cannot see a boundary, let alone the arc of a session. ~1,500 lines ≈ 31k tokens ≈ 3 cents
  of Luna input; output and reasoning bill on top, and Terra/Sol are 2.5× and 5×
  that. The honest claim is "pennies on Luna", not a total (**[review]**).
- **A bounded reply.** The schema caps the list at `SECTIONS_MAX`, and the
  gate prices the run against that cap rather than against a guess at how many
  sections the model will find — a pre-flight price may overstate, never
  understate. A session has a shape, not a thousand parts.
- **A hard ceiling, now.** `callJson` has no context preflight, so an oversized
  request becomes a post-consent API error. The gate refuses above a rendered
  token ceiling and says so. Windowing stays deferred — but the promise it would
  keep is bounded in v1 rather than left open (**[review]**).
- **Payload:** brief (prose redacted, declarations plain) + `id<TAB>speaker<TAB>text`.
- **Reply:** `{ sections: [{ dim, value, line_start, line_end, why }] }`, strict schema.
- **Model:** the researcher's, from the gate's `ModelPicker` starting at the
  Settings default — as every other run in the app.

### Landing and review

Stretches gain three optional fields — absent means a stretch the researcher
marked themselves, so every existing project file still loads unchanged:

```ts
status?: "candidate" | "accepted" | "rejected";
proposedBy?: string;   // "AI · Terra"
why?: string;          // the model's one-sentence evidence, restored from redaction
```

`why` is **kept**, not shown-and-discarded: candidates outlive the run (reload,
project file), and a candidate whose reason has evaporated cannot be judged. It
stays on the stretch after accepting, which is what lets the methods appendix
say why a boundary sits where it does (**[review]**).

**Status discipline, per consumer** — the largest gap the review found. Adding
the field is not enough; every reader of `stretches` must be told which kinds it
is looking at (**[review]**):

| consumer | candidate | rejected |
| --- | --- | --- |
| `coverageOf` (drives the Code map's by-dimension grouping) | excluded | excluded |
| `stretchDims` / gutter columns | own striped column | excluded |
| `stretchesAt`, the line-row dialog | listed, marked pending | excluded |
| Minimap strips | included, painted **broken** (gaps) | excluded |
| Browse membership dots | excluded | excluded |
| `sections.csv` | included, with status | included, with status |

Rejected stretches are **memory only**: they exist so a re-run does not
resurface them, and they are invisible everywhere a section means something.

**Landing is one store gesture.** `markStretch` owns its own `pushUndo`, so
looping it over 30 proposals would leave 30 undo entries; F3 solved this already
(one push per run, `addSegment` pushes nothing). F7 adds `landSections()`,
`setStretchStatus()`, `acceptSections({pid})` and `deleteStretchesBy({pid,
status})` — each one snapshot, mirroring `deleteSegmentsBy` (**[review]**).
Discarding deletes and so forgets; rejecting keeps the memory. Both are offered,
and the difference is stated in the buttons.

**Review is reachable without a selection, and by keyboard.** A right-click on
any line inside a striped section opens the verdict card: the label, the range,
the model's sentence, and Accept / Reject as ordinary buttons in the tab order.
A candidate offers those two and NOT Remove — the three are not variants of one
another, because rejecting remembers and removing forgets, inviting the same
boundary straight back on the next run.

**Review is reachable by keyboard.** The stretch overlay is `aria-hidden` and
its pills open by right-click only, so the gutter cannot be the only route —
ACCESSIBILITY.md promises otherwise, and this app's first user has low vision
(**[review]**). The host already exists: the line-row context dialog lists every
stretch overlapping the selection with per-stretch buttons. Accept/Reject join
it, the label, range, reason and provenance are spoken there, and the summary
bar's bulk actions announce their result.

### The trust boundary

`sanitizeSectionsReply`, testable without the network, by analogy with
`sanitizeSuggestReply`:

- `dim:value` must be in the parsed vocabulary — matched case-folded/NFC,
  stored in the canonical spelling.
- Both endpoints must be real line ids of THIS transcript; ranges normalised
  low→high; exact duplicates dropped.
- A proposal identical to an existing stretch is skipped (`markStretch` is
  already an exact-duplicate no-op).
- **Rejection memory is exact**: same dim, value, start and end. F3 suppresses
  any overlapping same-code proposal, which is right for excerpts and wrong here
  — a section spans hundreds of lines, so overlap-suppression would mean that
  rejecting `phase: task 1` once forbids task 1 anywhere near there forever. The
  fix for "right label, wrong boundary" is dragging the grips, which already
  works (**[review]**).
- **No within-dim conflict rule.** Overlapping values inside one dim are
  deliberately legal (re-marking, containment; `coverageOf` credits every
  overlapping value), and the gutter paints them into one column where the later
  band overpaints the earlier — so a "conflict" could be neither asserted nor
  shown. The prompt asks for one value per dim per line; anything else comes
  back as ordinary candidates (**[review]**).

### Exports

`sections.csv` joins the bundle: `pid, line_start, line_end, dim, value, status,
proposed_by, why`. Stretches have never had a CSV of their own — the earlier
claim that "exports gain `proposed_by`" assumed an export that does not exist
(**[review]**). DATA-FORMAT.md gains the section, and the import side stays
project-file-only for now.

### Provenance

- `aiLog` records the run as `task: "sections"` with real usage — including a
  run that proposed nothing, which is a result, not a non-event, and including
  one that was **aborted or failed after dispatch**. The transcript left the
  device either way: a log that records only the runs that came back is claiming
  to be complete while being wrong in the one direction that matters. `AiCall`
  gains an optional `outcome`; absent still means "completed", which is what
  every entry written before this field was.
- The earlier decision not to extend the decision ledger is **reversed**. Section
  verdicts and discards belong in the same history as coding verdicts: keeping
  only the current status would erase a later change of mind, while a discarded
  proposal leaves no stretch behind to tell its story. This no longer endangers
  the codebook account the earlier decision protected, because consolidation is
  computed only from the restricted `CODEBOOK_DECISIONS` kinds; verdict and
  discard rows cannot enter those counts. The compromise is named honestly: a
  `dim: value` label sits in a field called `codes`. For that reason section rows
  are barred from code links and from `historyOf`, where treating the label as a
  code identity would invent a relationship that does not exist.

### Launch surface and the corpus-wide worklist

F1–F3 doctrine: a full-width button in the Assist tab plus a per-transcript
control. F7 adds a **Sections** panel to the `assistPanel` union with the same
two entry points, and the transcript picker's per-row readout (lines, last run,
live candidates) comes free from `aiLog`.

The panel is the corpus-wide half of review; the per-line verdict stays in the
transcript, where the lines around a boundary are visible and a verdict can
actually be made. Here you see how much is waiting, run the next transcript,
and — once a run has earned it — take one transcript's proposals in a single
gesture. **Accept all is offered per transcript, not corpus-wide**: a run is per
transcript, and "I read that one and it was right" is a thing a researcher can
truthfully say about one session and not about six.

**Clear sections** discards in bulk, and deliberately does not offer "reject in
bulk": rejecting is a verdict the next run consults, and a verdict on thirty
boundaries nobody read is not a verdict. Clearing the rejected ones forgets
their memory, which the menu says, because that memory is the only reason a
rejected section is kept at all.

### Copy

The README's AI list still names flags, observations, grounding and merge
proposals — the F2/F3 reframe never reached it. F7's wave includes an honest
pass over README, Welcome/About, Settings → AI, the Assist help text,
DATA-FORMAT.md and ACCESSIBILITY.md (which still describes the transcript as a
listbox, a contract the implementation deliberately rejected).

### Out of scope

- Label invention — the whole point.
- Timestamp reasoning: sections are line ranges. The search bar's time filter
  already covers "the second task, after 12 minutes".
- Automatic re-run on re-import. Stretches remap to new line ids on Update and
  drop on Replace, candidates included; a re-run is the researcher's call.
- Windowing for very long transcripts (bounded by the ceiling above instead).

---

## F8 — Find passages across the corpus (SHIPPED 2026-09-01)

Same line once more: **the AI proposes, the researcher decides.**

Every other AI read in this app is anchored to one transcript. F8 flips the
axis — say what you are looking for, then say where to look — which makes it
the first run that can span a whole study.

### Two ways to ask, one landing

- **Codes I already have.** One or more codes from the codebook. The saturation
  question a researcher asks late in coding: *where else does this apply?* Goes
  through `ai/suggest.ts` unchanged — it already answers exactly this for one
  transcript, so only the scope is new.
- **Something new.** A name and a description for something not in the codebook
  yet. `ai/find.ts`, its own prompt and its own sanitizer.

Both land as **candidate segments**, reviewed in the machinery that already
exists: the Assist worklist, accept/reject, striping in the transcript,
`overlapsExisting` as rejection memory (already keyed on pid+span+code, so it
was corpus-wide before this feature existed).

**Why the second mode does not invent a third kind of object.** An earlier draft
gave question hits their own `finding` type, their own dismissal memory and
their own export column. But naming the thing you are looking for is what a
codebook entry IS — a name and a definition — so a question search is a code
search for a code that does not exist yet. The researcher writes both fields
before the model reads a line, which keeps F3's rule (*the AI never invents a
code*) by construction rather than by a guard, and everything downstream — undo,
exports, the ledger, the methods paragraph — works without knowing F8 happened.
The code is created when the run starts; a search that finds nothing leaves an
empty code behind, exactly like any code a researcher makes and never uses.

### Scope

- **Transcripts**: multi-select, All / None, each row showing **its own** request
  count and token estimate. One total would hide which file is expensive, and
  this is the run where that matters.
- **Speakers**: three states, not two — `searched` / `context only` / `not sent`.
  The third is not a cost control: it is the only way to keep a speaker's words
  off the wire, which is a consent question. One setting across the selection
  rather than per transcript — speakers are consistent between files of a study
  far more often than not, and a per-file grid is a lot to operate at a large
  text size for a distinction almost nobody draws. A label absent from a
  transcript simply does not apply there. The interviewer defaults to context by
  the same `guessQuiet` whole-label guess the speaker map uses, and a default is
  never allowed to overwrite a choice already made.

### Guards

`sanitizeFindReply` is the trust boundary for question mode, the same shape as
`sanitizeSuggestReply`: both endpoints must be real line ids **in that window**,
a hit made only of `[context]` speech is dropped, and ranges normalise and
dedupe. The reply is a RANGE AND NOTHING ELSE: an earlier version also asked for
a one-phrase `why`, which was never displayed (output tokens at 6x, paid for and
thrown away) and was the one channel through which the model could offer an
interpretation before the researcher had read the passage. The schema has
nowhere to put a code, a theme, a label or a reason, so it cannot volunteer one.
Both modes report `rejected` — an answer the guard could not use is not the same
as an empty transcript.

### Scope, twice (2026-09-04)

- **Set-aside codes** are out of the list by default and can be let in with one
  checkbox — "take everything I set aside and look for more of it" is a real
  question. On by default when the dialog was opened ON a set-aside code. Hits
  land under the code as candidates; the code stays set aside.
- **Coded excerpts only**: instead of whole transcripts, only the lines inside
  an accepted excerpt, each sent once, carrying a fourth field
  `[already coded: a; b]` (`codedField` in `ai/pack.ts`; the prompt says what
  it means). "What else applies to what I have coded?" Uncoded lines never
  leave the device, and they join `omitted`, so a hit cannot span one.
  Candidates and rejections neither admit a line nor label it.

### Where it opens

The Assist tab's Suggest panel (beside *Suggest codes*, which reads the
other axis), **Find more of this…** in any code's own menu, which preselects
that code, and **Find more excerpts…** in the Codebook's AI menu, which
preselects the codes ticked there — set-aside ones included. The menu route goes through `FindHost`, which captures the opener
before the dialog attaches — the same pattern and the same reason as
`DefineHost`. Capturing is not enough on its own: opened from a code's menu the
opener IS the menu item, which unmounts with the menu in the same commit this
dialog mounts, so by closing time it is detached and cannot take focus. There is
a fallback to the same list of homes `useMenuFocus` uses, which is what actually
keeps a keyboard user off `<body>`.

---

## F9 — Contextualize: write the condition into the participant's words (2026-09-04)

Same line: **the AI proposes, the researcher decides.**

A within-subject participant says "the first one", "the second system", or just
"it" after the moderator has named the system. The transcript's convention for
what was MEANT rather than SAID is square brackets (`markup.tsx`): `[Beacon]`
is written in by the researcher and styled so it cannot be mistaken for speech.
The search bar's find-and-replace writes them one phrase at a time; F9 reads
the transcript whole and proposes all of them.

### What it reuses (nearly everything)

- **Landing = the transcription repair's shape.** A proposal is a `Flag` with a
  `fix`, under a new lens `substitute` (`SUBST_LENS`, not in `LENSES` so the
  scan cannot be asked for it). The mark popover's Apply, hash invalidation on
  edit, Alt-click dismiss, the Minimap tick and `applyFix` all work unchanged;
  `isRepair` is what keeps these marks out of the Observations panel, its
  counts and `ai-observations.csv`. New: `applyFixes(pid, lens, lang)` — every
  pending fix of one transcript as ONE undo entry, the rule
  `replaceInTranscript` already follows.
- **Gate = the sections gate** plus Find's three-state speakers (`rewrite` /
  `context only` / `not sent`; the interviewer defaults to context by
  `guessQuiet`). Whole transcript, one request, `CONTEXT_TOKEN_CAP` = 180k.
- **Payload:** the brief (redacted prose; the `[terms]` in it are vocabulary),
  this transcript's **settled** sections (`isEvidence` — a candidate is not
  evidence of which condition a line is in), its events via `renderEvents`,
  and `id<TAB>[context] speaker<TAB>text`.
- **The brief** (`substBrief`) is keyed like `studyBrief`: `""` the default,
  `[pid]` an override; same Save buttons, same reseed rule, travels in the
  project file, follows a rename, dies with a delete.
- **Which text:** the reading. Under an English reading the translation is
  rewritten, otherwise the spoken line — as replace and repair do.
  A substitution, like a scan's mark, waits in the reading it was made in. When
  Assist → Contextualize or Observations is empty in this reading and the other
  holds some, the empty state says how many and offers the switch
  (`OtherReading` in `AssistView.tsx`), instead of "Run … on a transcript".

### The trust boundary (`sanitizeSubs`)

Reviewed 2026-09-04 (Fable + Codex); the rules marked **[review]** came from that.

- Line must have been sent and its speaker must be `rewrite`.
- The quote must occur **exactly once** in the line — `applyFix` writes over
  the first occurrence, so "it" twice would be a coin toss. The prompt asks the
  model to widen the quote until unique; the sanitizer enforces it.
- The quote may not overlap an existing `[bracketed]` run (the researcher's
  words, via `subSpans`) or another proposal on the same line: `applyFixes`
  applies them in sequence, and two overlapping rewrites write both names
  **[review]**.
- Every `[term]` in the replacement must be one the brief names, as written
  (`briefTerms` — the same list the gate shows), and the replacement must be
  the quote with terms standing in for pieces of it, in order, each term
  replacing something that was there (`onlyResolves`). A word-set check let
  "[Beacon] fine fine" through for "it was fine" — participant speech deleted
  and duplicated by *write in all* **[review]**. Grammar-tidying rewrites
  ("they were" → "[Beacon] was") are dropped on purpose: the prompt says keep
  the participant's grammar.
- `lineSafe` (shared with the scan): no newline, control, bidi or Unicode line
  separator characters, bounded length. A placeholder in the RAW replacement
  drops it before restoring — the quote holds none, so one there can only be
  the model writing a name into the line.
- Reasons are restored through the redaction map; unusable answers are
  counted and reported (`dropped`), never silent.

The brief's **prose** is redacted; its `[terms]` go plain (`redactProse`),
because a term is vocabulary, not speech, and `[[REDACTED_1]]` would match
nothing the sanitizer accepts **[review]**. A brief with content makes the
project file **v4**: a v3 build would open it, not know `substBrief`, and drop
it on the next save **[review]**.

### Surfaces

Sidebar AI menu → *Contextualize…* (scope locked); Assist → *Contextualize*
panel (button + per-row sparkle, `choose`), worklist grouped by transcript with
**Write in** / **Reject** / **Open** per mark and **Write in all** per
transcript. Logged as `task: "contextualize"`.

### Deliberately not built

- An observation mark on the SAME line whose quote also occurs inside a
  written-in term ("Beacon" marked, `[Beacon]` inserted before it) is kept at
  the new hash and now underlines the first occurrence — the same rule
  `applyFix` has always had for a repair on a line with other marks. Raised in
  review; left as is, since a term is rarely a word the participant said.

- (Rejection memory for substitutions was built in wave 4: see "Review and
  record".)
- Windowing (bounded by the cap instead), and any replacement the researcher
  did not name — the vocabulary is the brief's brackets, nothing else.

## Draft definitions — drafts wait for your verdict (D1, 2026-12-18)

The run drafts a definition per code from up to `DESC_EXEMPLARS` of its coded
excerpts (`ai/describe.ts`, one request). It used to write those drafts straight
into the codebook, replacing definitions the researcher had written, with one
Ctrl+Z for the whole run and no row in Decisions. It was the only codebook run
that overwrote your own words with nothing to review, against the house rule:
the AI proposes, the researcher decides.

- **Landing** (`landDefDrafts`, one undo step): each draft is stored ON its code
  as `defDraft` — the text (placeholders restored), `prev` (the definition it was
  drafted against, maybe empty), the model id and name, the time, and a status
  (`waiting` / `rejected`). On the entry rather than in a side table, so a rename
  carries it, a delete or merge drops it with the code, undo snapshots it, and it
  travels in the workspace and the project file with the codebook. Nothing in
  `def` changes, so the Codebook, the map and every definition line keep showing
  the current definition.
- **Not stored:** a draft identical (trimmed) to the current definition (the model
  is told to refine the existing one, so echoes are routine); and a draft whose
  text you already rejected against the same definition: any of them, not only
  the last (`refused` on the draft lists the earlier ones, up to 20; before
  2026-12-25 one slot held the last rejection, so rejecting a second wording let
  the first come back). A different text, or a definition you have changed
  since, is a new proposal.
- **Review** is in Assist → Definitions, under each code's definition: "AI ·
  {model} · {date}", the draft, "Replaces your definition: …" or "No definition
  yet", and "Out of date" in words when your definition changed after the draft
  was made (still acceptable). Actions, right-aligned: **Accept**, **Edit, then
  accept** (the same inline editor the panel uses), **Reject**. Rejected drafts
  are not listed. No bulk accept yet (D8 is a later wave).
- **Verdicts** (`acceptDefDraft`, `rejectDefDraft`): each is one undo step and one
  Decisions row (`accept-definition` / `reject-definition`, source `ai`, with the
  model). Text accepted word for word keeps `defAi: true`, even through an editor
  saved unchanged; edited text is the researcher's (`defAi: false`). Undoing an
  accept restores the old definition AND the waiting draft. These rows make an
  exported project at least v3, for the same reason verdict rows on codings do.
- **Receipt:** "{N} draft definitions waiting in Assist → Definitions. Nothing in
  your codebook changed yet", what was not kept and why, unusable answers, the
  cost, and **Review in Assist → Definitions**, which opens the panel with focus on
  the first waiting draft. A run where every draft matched what you have says
  that, not "the model returned no definitions".
- The Definitions launcher is disabled, with the reason in words, when the list
  it would draft for is empty; the side panel counts waiting drafts and offers
  "Show all codes" when the Show filter hides some.
