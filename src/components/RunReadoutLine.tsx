import { useMemo, type ReactNode } from "react";
import { useStore } from "../state/store";
import { consolidateRows, groupingRows, runReadout } from "../ai/run";
import { localDay } from "../format";

/** A codebook gate's run readout (row 14): the last attempt and how it ended,
    apart from the last run that finished, then what the caller adds
    (coverage, what is waiting). */
export function RunReadoutLine({ task, children }: { task: string; children?: ReactNode }) {
  const aiLog = useStore((s) => s.aiLog);
  const areas = useStore((s) => s.codeAreas);
  const rows = useMemo(() => task === "group" || task === "areas" ? groupingRows(aiLog, task, areas)
    : task === "reconcile" ? consolidateRows(aiLog) : aiLog.filter((c) => c.task === task), [aiLog, areas, task]);
  return <p className="ai-readout">{runReadout(rows, localDay)}{children}</p>;
}
