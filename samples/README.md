# QuAlly sample data

Every person, interview and name in these files is made up. The projects were built with the app's own code: the CSVs went through the real import, the coding was added with store actions, and the files were written by `exportProject`. Both files open with no warnings.

| File | What it is |
|---|---|
| `reading-charts.qually.json` | Project A, "Reading charts with a screen reader": 5 English interviews (P01–P05, 365 lines), 17 codes (1 set aside), 74 coded segments on P01–P03 |
| `remote-work-ja.qually.json` | Project B, "Remote work and family (Japanese)": 3 Japanese interviews with English `text_en` (J01–J03, 123 lines), 8 codes, 9 segments on J01 |
| `reading-charts/*.csv`, `remote-work-ja/*.csv` | The same transcripts as plain, uncoded CSVs, for trying the import itself |
| `test-pattern-60s.mp4` | A generated 60-second test pattern with a tone (no people), for trying the video panel |

**To open a project:** click **Import** (or use the Projects menu) and pick the `.qually.json` file, then **Open as new project**. Your current project stays in the browser. Add your OpenAI key in Settings → AI. The sample coding is signed by "Dana", so set your own coder name if you want to see your work and Dana's side by side.

## What's set up for you

- **Project A:** P01–P03 are coded. P04 and P05 are not (use them for Suggest). Four codes have no definition: *losing my place*, *coping strategy*, *prior training* and *data not available*. Three pairs of codes are close to duplicates: *lost orientation* / *losing my place*, *workaround* / *coping strategy*, and *trend first* / *overview before detail*. *social reading* is set aside.
- **P01 only:** 8 session events and the `phase` sections (warm-up, task 1, task 2, debrief), plus a session summary. P02–P05 have no sections.
- **Briefs and memo:** the study brief declares `phase` and `condition`. The Contextualize brief defines `[table]` and `[ChartTrail]`. There is also a project memo in Notes.
- **Nothing from AI yet:** there are no observations, AI log entries, clusters, areas, merge proposals or answers.
- **Names to redact:** Teodor (P01), Halvard (P02), Ines (P03), Odile and Marlow Cross (P04), and 長野 (J03, line 4). Nagano is a real prefecture, so it is the one real place name here.

## Checklist

- [ ] **Suggest** codes on P04 or P05 (Project A) or on J02 (Project B)
- [ ] **Scan / check**: Scan for observations on any transcript, then review them in Assist → Observations
- [ ] **Find duplicates**: it should find the three near-duplicate pairs
- [ ] **Describe / definitions**: Draft definitions for the four codes that have none, then accept, edit or reject each draft
- [ ] **Ground** codes: check the quoted passages in the Codebook
- [ ] **Sections**: Find sections on P02–P05 against the study brief. P01 shows what a finished one looks like
- [ ] **Contextualize** P02 or P04 (ChartTrail first): participants say "the first one" and "the sound one"
- [ ] **Ask** a question, e.g. "Why do participants still want the table?", and click its citations
- [ ] **Code map**: try the AI areas view, then Consolidate / the merge plan on the near-duplicates
- [ ] **Translation toggle** (Project B): use ⚙ at the bottom right of J01, or right-click the tab, to switch between Source and English. Then use Show the original in the Codebook
- [ ] **Japanese length warnings**: J01 lines 16, 26 and 38 (180–210 characters), J02 lines 16 and 35 and J03 lines 18 and 39 (130–160) are long and have no spaces. Contextualize counts Japanese in characters
- [ ] **Events**: the sidebar Events list on P01. Click one to jump to it, press E to add one, and right-click a type to recolour it
- [ ] **Browse** (the Codebook tab): pick codes and read their excerpts across transcripts
- [ ] **Summary**: P01 has one written already. Generate one for P02
- [ ] **Redaction**: add the names above in Settings → AI, then check that they are hidden in a gate's payload preview
- [ ] **Video**: `test-pattern-60s.mp4` is a generated 60-second test pattern (no people). Attach it to P01 to try the video panel: docked under Events (the default), floating with its accent border, the dock/undock button, the divider between Events and Video, and resizing the floating panel
