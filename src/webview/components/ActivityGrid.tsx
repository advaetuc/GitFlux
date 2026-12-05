import { useRef } from "preact/hooks";
import type { ActivityDayEntry, UtcDay } from "../../core/types";
import { addDays } from "../../core/utcDay";
import { countToHeatLevel } from "../../core/heatmap";
import { moveGridIndex } from "../draftReducer";

export type ActivitySourceMode = "local" | "github" | "diff";

interface ActivityGridProps {
  readonly windowStart: UtcDay;
  readonly today: UtcDay;
  readonly dayMap: ReadonlyMap<UtcDay, ActivityDayEntry>;
  readonly sourceMode: ActivitySourceMode;
  readonly selectedRepoFilter: string; // "ALL" | "OTHER" | repoKey
  readonly otherRepoKeys: ReadonlySet<string>;
  readonly selectedDay: UtcDay | undefined;
  readonly githubAvailable: boolean;
  readonly onSelectDay: (day: UtcDay) => void;
}

const TOTAL_CELLS = 53 * 7;

export function countsForFilter(
  entry: ActivityDayEntry | undefined,
  filter: string,
  otherRepoKeys: ReadonlySet<string>,
): { counted: number; pending: number } {
  if (!entry) return { counted: 0, pending: 0 };
  if (filter === "ALL") {
    return { counted: entry.counted, pending: entry.pending };
  }
  if (filter === "OTHER") {
    let counted = 0;
    let pending = 0;
    for (const [key, val] of Object.entries(entry.byRepo)) {
      if (otherRepoKeys.has(key)) {
        counted += val.counted;
        pending += val.pending;
      }
    }
    return { counted, pending };
  }
  const repoVal = entry.byRepo[filter];
  return repoVal ? { counted: repoVal.counted, pending: repoVal.pending } : { counted: 0, pending: 0 };
}

export function ActivityGrid({
  windowStart,
  today,
  dayMap,
  sourceMode,
  selectedRepoFilter,
  otherRepoKeys,
  selectedDay,
  githubAvailable,
  onSelectDay,
}: ActivityGridProps) {
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const cells: Array<{ day: UtcDay; index: number; future: boolean }> = [];
  let maxActiveIndex = 0;
  for (let i = 0; i < TOTAL_CELLS; i++) {
    const day = addDays(windowStart, i);
    const future = day > today;
    if (!future) maxActiveIndex = i;
    cells.push({ day, index: i, future });
  }

  return (
    <div class="activity-grid-wrap">
      <div class="activity-grid" role="grid" aria-label="53-week UTC Contribution Activity">
        {cells.map(({ day, index, future }) => {
          if (future) {
            return <span key={day} class="act-cell act-cell--future" aria-hidden="true" />;
          }

          const entry = dayMap.get(day);
          const { counted, pending } = countsForFilter(entry, selectedRepoFilter, otherRepoKeys);
          const gh = entry?.github ?? 0;

          let levelClass = "act-cell--l0";
          if (sourceMode === "github") {
            levelClass = `act-cell--l${String(countToHeatLevel(gh))}`;
          } else if (sourceMode === "diff") {
            const cls = entry?.dayClass ?? "NONE";
            if (cls === "BOTH") levelClass = "act-cell--diff-both";
            else if (cls === "LOCAL_COUNTED_ONLY") levelClass = "act-cell--diff-counted";
            else if (cls === "LOCAL_PENDING_ONLY") levelClass = "act-cell--diff-pending";
            else if (cls === "GITHUB_ONLY") levelClass = "act-cell--diff-gh";
          } else {
            levelClass = `act-cell--l${String(countToHeatLevel(counted + pending))}`;
          }

          const isSelected = selectedDay === day;
          const isToday = day === today;
          const ariaLabel = `${day}${isToday ? " (Today)" : ""}: ${String(counted)} counted, ${String(pending)} pending${
            githubAvailable ? `, ${String(gh)} GitHub` : ""
          }`;

          return (
            <button
              key={day}
              ref={(el) => {
                btnRefs.current[index] = el;
              }}
              type="button"
              class={`act-cell ${levelClass}${isToday ? " act-cell--today" : ""}${isSelected ? " act-cell--selected" : ""}`}
              aria-label={ariaLabel}
              title={ariaLabel}
              onClick={() => {
                onSelectDay(day);
              }}
              onKeyDown={(e) => {
                const next = moveGridIndex(index, e.key, maxActiveIndex);
                if (next !== index) {
                  e.preventDefault();
                  btnRefs.current[next]?.focus();
                  const nextDay = cells[next]?.day;
                  if (nextDay) onSelectDay(nextDay);
                }
              }}
            />
          );
        })}
      </div>
    </div>
  );
}
