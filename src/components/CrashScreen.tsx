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
import { hasProjectWork, useStore } from "../state/store";
import { parseProject } from "../project";
import { activeKey, dropRawState, readRawState, stopSaving, unread } from "../state/persistence";
import { dropScroll } from "../scrollMemory";

const FILES = { project: "qually-project.json", own: "qually-project.json", raw: "qually-raw-state.json" };

interface State {
  error: Error | null;
  /** what the last press of Save got out: a file QuAlly opens (the whole
      project, or only this tab's own work), one it doesn't, or nothing */
  saved: "project" | "own" | "raw" | "none" | null;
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
    // The store is not always the stored project. When boot could not read it
    // the app opened blank over it, and when another tab has saved it since,
    // this tab is behind: the file then holds this tab's work only, and
    // removing the project would delete the rest. A store still blank after
    // such a boot is no copy of anything: the stored data goes out instead.
    const s = useStore.getState();
    let raw = "", saved: State["saved"] = unread() || s.overtaken ? "own" : "project";
    try {
      if (unread() && !hasProjectWork(s)) throw new Error("nothing of the project is in the store");
      raw = s.exportProject(); parseProject(raw);
    } catch {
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
    dropRawState(key).catch(() => { /* reload anyway, as "Reload" would */ })
      .then(() => location.reload());
  };

  render() {
    if (!this.state.error) return this.props.children;
    const { saved } = this.state;
    const remove = <button onClick={this.reset}>Remove this project and reload</button>;
    return (
      <div role="alert" style={{ maxWidth: "38rem", margin: "15vh auto", padding: "0 1.5rem",
        fontFamily: "system-ui, sans-serif", lineHeight: 1.5 }}>
        <h1 style={{ fontSize: "1.3rem" }}>Something went wrong</h1>
        {saved === "project" ? (
          <p>Saved {FILES.project}. Check that it is in your downloads, then remove this project and
            import the file. Your other projects are not affected.</p>
        ) : saved === "own" ? (
          <p>Saved {FILES.own}. It holds this tab's work only. The project stored in this browser may hold
            work that isn't in the file, so don't remove it.</p>
        ) : saved === "raw" ? (
          <p>Saved {FILES.raw}, but QuAlly can't open this copy. Keep it safe, and don't remove the project.</p>
        ) : saved === "none" ? (
          <p>QuAlly couldn't save a copy of this project. Don't remove it.</p>
        ) : (
          <p>Your saved work is still in this browser. Try reloading first. If this screen comes back, save a
            copy of the project.</p>
        )}
        <p style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
          {!saved && <button onClick={() => location.reload()}>Reload</button>}
          <button onClick={this.saveRaw}>Save a copy</button>
          {saved === "project" && remove}
          {saved && <button onClick={() => location.reload()}>Reload</button>}
        </p>
        {saved !== "project" && (
          <details>
            <summary>Remove the project without a copy</summary>
            <p>This deletes the project from this browser for good. Only do it if you have your own project file
              to go back to. {remove}</p>
          </details>
        )}
        <details>
          <summary>Error details</summary>
          <pre style={{ whiteSpace: "pre-wrap" }}>{String(this.state.error?.stack ?? this.state.error)}</pre>
        </details>
      </div>
    );
  }
}
