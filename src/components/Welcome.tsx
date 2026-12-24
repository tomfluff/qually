// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { useRef, useState } from "react";
import { useStore } from "../state/store";
import { Icon } from "./Icon";
import { Logo } from "./Logo";
import { announce } from "../announce";

// First-run get-started screen, shown when no transcript is loaded.
export function Welcome() {
  const importFiles = useStore((s) => s.importFiles);
  const setFormatOpen = useStore((s) => s.setFormatOpen);
  const fileRef = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState("");

  return (
    <div className="welcome">
      <div className="welcome-card">
        <span className="welcome-logo"><Logo size={72} /></span>
        <h1>Thematic analysis, made accessible.</h1>
        <p>Code interview transcripts in large text, with the mouse or just the keyboard. Your work
          stays in this browser. Nothing is sent anywhere unless you add your own OpenAI key and
          approve each request.</p>
        <button className="btn primary iconlabel welcome-import" onClick={() => fileRef.current?.click()}>
          <Icon name="upload" size={17} /> Import files…
        </button>
        <input ref={fileRef} type="file" multiple accept=".csv,.json" style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files;
            if (f?.length) importFiles(f).then(() => setErr("")).catch((x) => {
              const m = (x as Error).message; setErr(m); announce(m, { assertive: true });
            });
            e.target.value = "";
          }} />
        {/* visual only — announced imperatively (assertive) in the catch above, so it
            isn't spoken twice by a role=alert live region */}
        {err && <div className="ai-warn">{err}</div>}
        <p className="welcome-open">Have a <code>.qually.json</code> project? Import it to carry on.</p>
        <button className="linklike" onClick={() => setFormatOpen(true)}>What files work, and how to convert yours</button>
      </div>
    </div>
  );
}
