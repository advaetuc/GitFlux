import { useMemo, useState } from "preact/hooks";
import type { ActivityData, ActivityDayEntry } from "../../shared/protocol";
import type { UtcDay } from "../../core/types";
import { computeStreaks } from "../../core/activityIndex";
import { getVsCodeApi } from "../vscodeApi";
import { ActivityGrid, countsForFilter, type ActivitySourceMode } from "./ActivityGrid";

interface ActivityTabProps {
  readonly data: ActivityData | undefined;
  readonly progress: { readonly completed: number; readonly total: number; readonly repoName: string } | undefined;
  readonly error: string | undefined;
  readonly onUseDate: (day: UtcDay) => void;
  readonly onPlanBulk: (day: UtcDay) => void;
}

const MAX_CHIP_REPOS = 12;

export function ActivityTab({ data, progress, error, onUseDate, onPlanBulk }: ActivityTabProps) {
  const vscode = getVsCodeApi();
  const [sourceMode, setSourceMode] = useState<ActivitySourceMode>("local");
  const [repoFilter, setRepoFilter] = useState<string>("ALL");
  const [selectedDay, setSelectedDay] = useState<UtcDay | undefined>(undefined);
  const [showSkipped, setShowSkipped] = useState(false);

  const dayMap = useMemo(() => {
    const m = new Map<UtcDay, ActivityDayEntry>();
    if (data) {
      for (const d of data.days) {
        m.set(d.day, d);
      }
    }
    return m;
  }, [data]);

  const { chipRepos, otherRepoKeys, readyRepos, skippedRepos } = useMemo(() => {
    if (!data) {
      return {
        chipRepos: [],
        otherRepoKeys: new Set<string>(),
        readyRepos: [],
        skippedRepos: [],
      };
    }
    const ready = data.repos.filter((r) => !r.skipReason);
    const skipped = data.repos.filter((r) => Boolean(r.skipReason));
    const chips = ready.slice(0, MAX_CHIP_REPOS);
    const others = new Set<string>(ready.slice(MAX_CHIP_REPOS).map((r) => r.repoKey));
    return { chipRepos: chips, otherRepoKeys: others, readyRepos: ready, skippedRepos: skipped };
  }, [data]);

  const filteredStreaks = useMemo(() => {
    if (!data) return undefined;
    if (sourceMode === "diff" && repoFilter === "ALL") {
      return data.streaks;
    }
    const active = new Set<UtcDay>();
    for (const d of data.days) {
      const { counted, pending } = countsForFilter(d, repoFilter, otherRepoKeys);
      const hasLocal = counted + pending > 0;
      const hasGh = d.github > 0;
      if (
        (sourceMode === "local" && hasLocal) ||
        (sourceMode === "github" && hasGh) ||
        (sourceMode === "diff" && (hasLocal || hasGh))
      ) {
        active.add(d.day);
      }
    }
    return computeStreaks(active, data.today);
  }, [data, sourceMode, repoFilter, otherRepoKeys]);

  if (!data || !filteredStreaks) {
    return (
      <div class="activity-tab">
        <div class="identity-card">
          <div class="identity-muted">
            {progress
              ? `Scanning ${String(progress.completed)}/${String(progress.total)}: ${progress.repoName}`
              : "Loading Activity Map…"}
          </div>
          {error && <div class="identity-error">{error}</div>}
          <div class="identity-actions">
            <button
              type="button"
              class="btn-secondary"
              onClick={() => {
                vscode.postMessage({ type: "activity.refresh" });
              }}
            >
              Refresh
            </button>
          </div>
        </div>
      </div>
    );
  }

  const activeDay = selectedDay ?? data.today;
  const activeEntry = dayMap.get(activeDay);

  return (
    <div class="activity-tab">
      <div class="identity-card">
        <div class="activity-stats">
          <span>
            Current streak: <strong>{filteredStreaks.current}d</strong>
          </span>
          <span>
            Longest: <strong>{filteredStreaks.longest}d</strong>
            {filteredStreaks.longestEnd ? ` (${filteredStreaks.longestEnd})` : ""}
          </span>
          <span>
            Active days: <strong>{filteredStreaks.activeDays}</strong>
          </span>
        </div>
        <div class="activity-stats">
          <span>Repos scanned: {readyRepos.length}</span>
          {skippedRepos.length > 0 && (
            <button
              type="button"
              class="link-btn"
              onClick={() => {
                setShowSkipped((v) => !v);
              }}
            >
              Skipped: {skippedRepos.length}
            </button>
          )}
        </div>
        {readyRepos.length === 0 && (
          <div class="identity-muted">
            No repositories scanned yet. Open a workspace folder, configure scan roots, or click Add Repo.
          </div>
        )}
        {showSkipped && skippedRepos.length > 0 && (
          <ul class="identity-checklist">
            {skippedRepos.map((r) => (
              <li key={r.repoKey} class="identity-check">
                <span>{r.name}:</span>
                <span class="identity-check-detail">{r.skipReason}</span>
              </li>
            ))}
          </ul>
        )}
        <div class="identity-muted">
          Counting commits authored as:{" "}
          {data.authorEmails.length > 0 ? data.authorEmails.join(", ") : "(none)"}
        </div>
        {data.githubError && <div class="identity-error">{data.githubError}</div>}
        {error && <div class="identity-error">{error}</div>}
      </div>

      <div class="identity-card">
        <div class="activity-toolbar">
          <div class="source-toggle" role="group" aria-label="Activity source">
            {(["local", "github", "diff"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                class={`chip-btn${sourceMode === mode ? " chip-btn--active" : ""}`}
                onClick={() => {
                  setSourceMode(mode);
                }}
              >
                {mode === "local" ? "Local" : mode === "github" ? "GitHub" : "Differences"}
              </button>
            ))}
          </div>
          <div class="activity-actions">
            <button
              type="button"
              class="btn-secondary btn-compact"
              onClick={() => {
                vscode.postMessage({ type: "activity.refresh" });
              }}
            >
              Refresh
            </button>
            <button
              type="button"
              class="btn-secondary btn-compact"
              onClick={() => {
                vscode.postMessage({ type: "activity.addRepo" });
              }}
            >
              Add Repo
            </button>
            <button
              type="button"
              class="btn-secondary btn-compact"
              onClick={() => {
                vscode.postMessage({ type: "activity.checkEligibility" });
              }}
            >
              Check eligibility
            </button>
          </div>
        </div>

        <div class="repo-chips">
          <button
            type="button"
            class={`chip-btn${repoFilter === "ALL" ? " chip-btn--active" : ""}`}
            onClick={() => {
              setRepoFilter("ALL");
            }}
          >
            All
          </button>
          {chipRepos.map((r) => (
            <button
              key={r.repoKey}
              type="button"
              class={`chip-btn${repoFilter === r.repoKey ? " chip-btn--active" : ""}`}
              onClick={() => {
                setRepoFilter(r.repoKey);
              }}
            >
              {r.name}
            </button>
          ))}
          {otherRepoKeys.size > 0 && (
            <button
              type="button"
              class={`chip-btn${repoFilter === "OTHER" ? " chip-btn--active" : ""}`}
              onClick={() => {
                setRepoFilter("OTHER");
              }}
            >
              Other ({otherRepoKeys.size})
            </button>
          )}
        </div>

        <ActivityGrid
          windowStart={data.windowStart}
          today={data.today}
          dayMap={dayMap}
          sourceMode={sourceMode}
          selectedRepoFilter={repoFilter}
          otherRepoKeys={otherRepoKeys}
          selectedDay={activeDay}
          githubAvailable={data.githubAvailable}
          onSelectDay={(d) => {
            setSelectedDay(d);
          }}
        />

        <div class="activity-legend" aria-label="Activity legend">
          {sourceMode === "diff" ? (
            <>
              <span class="activity-legend-item">
                <span class="act-cell act-cell--diff-both activity-legend-swatch" aria-hidden="true" />
                Both
              </span>
              <span class="activity-legend-item">
                <span class="act-cell act-cell--diff-counted activity-legend-swatch" aria-hidden="true" />
                Counted
              </span>
              <span class="activity-legend-item">
                <span class="act-cell act-cell--diff-pending activity-legend-swatch" aria-hidden="true" />
                Pending
              </span>
              <span class="activity-legend-item">
                <span class="act-cell act-cell--diff-gh activity-legend-swatch" aria-hidden="true" />
                GitHub
              </span>
            </>
          ) : (
            <>
              <span>Less</span>
              <span class="act-cell act-cell--l0 activity-legend-swatch" aria-hidden="true" />
              <span class="act-cell act-cell--l1 activity-legend-swatch" aria-hidden="true" />
              <span class="act-cell act-cell--l2 activity-legend-swatch" aria-hidden="true" />
              <span class="act-cell act-cell--l3 activity-legend-swatch" aria-hidden="true" />
              <span class="act-cell act-cell--l4 activity-legend-swatch" aria-hidden="true" />
              <span>More</span>
            </>
          )}
        </div>

        <div class="identity-muted">
          Days are UTC, like GitHub. GitHub also counts issues, pull requests and reviews; local
          numbers are commits only.
        </div>
      </div>

      <div class="identity-card">
        <div class="identity-header">
          <strong>{activeDay}</strong>
          <span class="verdict-badge">{activeEntry?.dayClass ?? "NONE"}</span>
          <button
            type="button"
            class="btn-primary btn-compact"
            onClick={() => {
              onUseDate(activeDay);
            }}
          >
            Use this date
          </button>
          <button
            type="button"
            class="btn-secondary btn-compact"
            onClick={() => {
              onPlanBulk(activeDay);
            }}
          >
            Plan Bulk from here
          </button>
        </div>
        <div class="identity-muted">
          Counted: {activeEntry?.counted ?? 0} · Pending: {activeEntry?.pending ?? 0}
          {data.githubAvailable ? ` · GitHub: ${String(activeEntry?.github ?? 0)}` : ""}
        </div>
        {activeEntry && Object.keys(activeEntry.byRepo).length > 0 && (
          <ul class="identity-checklist">
            {Object.entries(activeEntry.byRepo).map(([key, counts]) => {
              const repoName = data.repos.find((r) => r.repoKey === key)?.name ?? key;
              return (
                <li key={key} class="identity-check">
                  <span>{repoName}:</span>
                  <span class="identity-check-detail">
                    {counts.counted} counted, {counts.pending} pending
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
