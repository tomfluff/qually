import { MODELS } from "../ai/openai";
import { localDay } from "../format";

/** The visible "AI · Luna · 2026-12-18" every AI proposal carries (ProposalRow,
    D2): whose idea it was, and when. An id no longer in MODELS shows as is
    rather than borrowing another model's name. */
export function Provenance({ model, at }: { model?: string; at?: string }) {
  const name = model ? MODELS.find((m) => m.id === model || m.name === model)?.name ?? model : null;
  // one date format app-wide: the researcher's local day (format.ts)
  const day = at && !Number.isNaN(new Date(at).getTime()) ? localDay(at) : null;
  return (
    <span className="nProv">AI{name && <> · {name}</>}{day && <> · {day}</>}</span>
  );
}
