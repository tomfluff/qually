import { modelName } from "../ai/openai";
import { localDay } from "../format";

/** The visible "AI · Luna · 2026-12-18" every AI proposal carries (ProposalRow,
    D2): whose idea it was, and when. */
export function Provenance({ model, at }: { model?: string; at?: string }) {
  const name = model ? modelName(model) : null;
  // one date format app-wide: the researcher's local day (format.ts)
  const day = at && !Number.isNaN(new Date(at).getTime()) ? localDay(at) : null;
  return (
    <span className="nProv">AI{name && <> · {name}</>}{day && <> · {day}</>}</span>
  );
}
