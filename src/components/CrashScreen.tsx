// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The last line of defence: a render throw with persisted state behind it is
// otherwise a PERMANENT white screen — reload rehydrates the same value and
// throws again, and the researcher's work is trapped inside the browser with
// no way to reach the export menu. This screen offers the two things that
// matter in that moment: get the raw state out, and start the app again.
// Removing the project is offered beside them only once a file QuAlly can open
// has been saved; without one it is folded away and says what it costs.
import { Component, type ReactNode } from "react";
import { useStore } from "../state/store";
import { parseProject } from "../project";
import { activeKey, dropRawState, readRawState, stopSaving } from "../state/persistence";
import { dropScroll } from "../scrollMemory";

const FILES = { project: "qually-project.json", raw: "qually-raw-state.json" };

interface State {
  error: Error | null;
  /** what the last press of Save got out: a file QuAlly opens, one it doesn't, or nothing */
  saved: "project" | "raw" | "none" | null;
}

export class CrashScreen extends Component<{ children: ReactNode }, State> {
  state: State = { error: null, saved: null };
  static getDerivedStateFromError(error: Error) { return { error }; }

  private saveRaw = async () => {
    // a REAL project file first — the render crashed, but the store usually
    // still stands, and exportProject writes the format the import door
    // accepts. Put through that door before it is called one: a damaged state
    // can export without a word into a file the import refuses. Only then fall
    // back to the raw persistence envelope (not loadable as-is, but the data is
    // out of the browser).
    let raw = "", saved: State["saved"] = "project";
    try { raw = useStore.getState().exportProject(); parseProject(raw); }
    catch {
      const stored = await readRawState(activeKey());
      if (stored) raw = JSON.stringify(stored, null, 1);
      saved = raw ? "raw" : "none";
    }
    this.setState({ saved });
    if (saved === "none") return;
    // Keep this fallback self-contained: it must still load when another app
    // module is the reason the normal interface cannot render.
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
    a.download = FILES[saved];
    a.click();
    URL.revokeObjectURL(a.href);
  };

  private reset = () => {
    // reload only after the drop settles — reloading mid-delete rehydrates the
    // same crashing state and this screen just comes back
    stopSaving();
    // its reading positions go with it, as on a delete: a last project reset
    // boots blank under the SAME key, and a transcript imported there under a
    // reused name would open at the dead project's place
    const key = activeKey();
    dropScroll(key);
    dropRawState(key).catch(() => { /* reload anyway, as "Just reload" would */ })
      .then(() => location.reload());
  };

  render() {
    if (!this.state.error) return this.props.children;
    const { saved } = this.state;
    const remove = <button onClick={this.reset}>Remove this project and reload</button>;
    return (
      <div role="alert" style={{ maxWidth: "38rem", margin: "15vh auto", padding: "0 1.5rem",
        fontFamily: "system-ui, sans-serif", lineHeight: 1.5 }}>
        <h1 style={{ fontSize: "1.3rem" }}>QuAlly hit an error it couldn't recover from</h1>
        {saved === "project" ? (
          <p>Saved {FILES.project}. Check that the file is in your downloads, then remove this project and
            import the file. Other projects in this browser stay untouched; if you have any, the reload opens
            the one you used last.</p>
        ) : saved === "raw" ? (
          <p>QuAlly couldn't build a project file, so it saved the stored data as {FILES.raw}. QuAlly can't open
            this file. Keep it safe, and don't remove the project.</p>
        ) : saved === "none" ? (
          <p>QuAlly couldn't save a copy of this project. Don't remove it.</p>
        ) : (
          <p>Your work is still stored in this browser. Save a copy of this project first.</p>
        )}
        <p style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
          <button onClick={this.saveRaw}>Save a copy of my work</button>
          {saved === "project" && remove}
          <button onClick={() => location.reload()}>Just reload</button>
        </p>
        {saved !== "project" && (
          <details>
            <summary>Remove the project without a copy</summary>
            <p>This deletes the project from this browser for good. Only do it if you have a project file of your
              own to go back to. {remove}</p>
          </details>
        )}
        <details>
          <summary>What went wrong</summary>
          <pre style={{ whiteSpace: "pre-wrap" }}>{String(this.state.error?.stack ?? this.state.error)}</pre>
        </details>
      </div>
    );
  }
}
