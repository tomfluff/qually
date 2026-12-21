// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// "Review" on a run's receipt: the result list, filtered to what THAT run
// landed. Session state, not project state — it means "the run I just made",
// and nothing about it is worth saving. Showing all again drops it, and the
// list's own filter, untouched underneath, is back as it was.
import { create } from "zustand";
import { onProjectSwap } from "./sessionReset";

export interface ReviewRun { panel: "suggest" | "observations"; runId: string; at: string }

export const useReviewRun = create<{ run: ReviewRun | null }>(() => ({ run: null }));
export const reviewRun = (r: ReviewRun) => useReviewRun.setState({ run: r });
export const clearReviewRun = () => useReviewRun.setState({ run: null });
// another project's run ids match nothing here
onProjectSwap(clearReviewRun);
