import { useState } from "preact/hooks";
import type {
  BulkDraft,
  BulkPreviewResult,
  BulkRepoOption,
  BulkRunResult,
  UndoableBulkRunSummary,
} from "../../shared/protocol";
import { getVsCodeApi } from "../vscodeApi";
import { BulkPreview } from "./BulkPreview";

interface BulkTabProps {
  readonly repos: readonly BulkRepoOption[];
  readonly maxCommits: number;
  readonly undoableRuns: readonly UndoableBulkRunSummary[];
  readonly preview: BulkPreviewResult | undefined;
  readonly progress: { readonly requestId: string; readonly done: number; readonly total: number; readonly repoName: string; readonly file: string } | undefined;
  readonly runResult: BulkRunResult | undefined;
  readonly undoNotice: string | undefined;
  readonly initialLookbackDays?: number;
}

export function BulkTab({
  repos,
  maxCommits,
  undoableRuns,
  preview,
  progress,
  runResult,
  undoNotice,
  initialLookbackDays,
}: BulkTabProps) {
  const vscode = getVsCodeApi();
  const [selectedByRepo, setSelectedByRepo] = useState<Record<string, string[]>>({});
  const [lookbackDays, setLookbackDays] = useState(initialLookbackDays ?? 30);
  const [maxPerDay, setMaxPerDay] = useState(1);
  const [skipWeekends, setSkipWeekends] = useState(false);
  const [strategy, setStrategy] = useState<BulkDraft["strategy"]>("newest-first");
  const [gapSource, setGapSource] = useState<BulkDraft["gapSource"]>("both");
  const [messageTemplate, setMessageTemplate] = useState("chore({repo}): update {name}");
  const [offsetMode, setOffsetMode] = useState<"local" | "fixed">("local");
  const [fixedOffsetMinutes, setFixedOffsetMinutes] = useState(-new Date().getTimezoneOffset());
  const [seed, setSeed] = useState(1);
  const [pushAfter, setPushAfter] = useState(false);
  const [activeReqId, setActiveReqId] = useState<string | undefined>(undefined);

  const buildDraft = (seedOverride = seed): BulkDraft => ({
    selections: repos
      .map((r) => ({ repoKey: r.repoKey, paths: selectedByRepo[r.repoKey] ?? [] }))
      .filter((s) => s.paths.length > 0),
    lookbackDays,
    maxPerDay,
    skipWeekends,
    strategy,
    gapSource,
    messageTemplate,
    offsetMode,
    fixedOffsetMinutes,
    offsetMinutesByUtcDay: {},
    seed: seedOverride,
    pushAfter,
  });

  const totalSelected = Object.values(selectedByRepo).reduce((a, b) => a + b.length, 0);
  const selectedRepoCount = Object.values(selectedByRepo).filter((b) => b.length > 0).length;

  const toggleFile = (repoKey: string, filePath: string) => {
    setSelectedByRepo((prev) => {
      const cur = prev[repoKey] ?? [];
      const next = cur.includes(filePath)
        ? cur.filter((p) => p !== filePath)
        : [...cur, filePath];
      return { ...prev, [repoKey]: next };
    });
  };

  const toggleAllRepo = (repo: BulkRepoOption, selectAll: boolean) => {
    setSelectedByRepo((prev) => ({
      ...prev,
      [repo.repoKey]: selectAll ? repo.files.map((f) => f.path) : [],
    }));
  };

  const requestPreview = (nextSeed = seed) => {
    vscode.postMessage({ type: "bulk.preview", draft: buildDraft(nextSeed) });
  };

  const handleRun = () => {
    if (!preview?.ok) return;
    const reqId = `bulk-${String(Date.now())}`;
    setActiveReqId(reqId);
    vscode.postMessage({
      type: "bulk.run",
      requestId: reqId,
      expectedPlanHash: preview.planHash,
      draft: buildDraft(),
    });
  };

  return (
    <div class="bulk-tab">
      <div class="identity-card">
        <div class="identity-header">
          <strong>1. Select Files ({totalSelected}/{maxCommits} max)</strong>
          <button
            type="button"
            class="btn-secondary btn-compact"
            onClick={() => {
              vscode.postMessage({ type: "bulk.load" });
            }}
          >
            Refresh
          </button>
        </div>
        {repos.length === 0 ? (
          <div class="identity-muted">
            No changed files found in open or discovered repos. Edit or save files, or add a repository in the Activity tab.
          </div>
        ) : (
          repos.map((repo) => {
            const sel = selectedByRepo[repo.repoKey] ?? [];
            const allSelected = sel.length === repo.files.length && repo.files.length > 0;
            return (
              <div key={repo.repoKey} class="bulk-repo-group">
                <div class="bulk-repo-head">
                  <span>
                    {repo.name} ({sel.length}/{repo.files.length})
                  </span>
                  <button
                    type="button"
                    class="link-btn"
                    onClick={() => {
                      toggleAllRepo(repo, !allSelected);
                    }}
                  >
                    {allSelected ? "Clear" : "Select all"}
                  </button>
                </div>
                <div class="bulk-file-list">
                  {repo.files.map((f) => (
                    <label key={f.path} class="bulk-file-item">
                      <input
                        type="checkbox"
                        checked={sel.includes(f.path)}
                        onChange={() => {
                          toggleFile(repo.repoKey, f.path);
                        }}
                      />
                      <span>{f.path}</span>
                    </label>
                  ))}
                </div>
              </div>
            );
          })
        )}
      </div>

      <div class="identity-card">
        <div class="identity-section-title">2. Rules</div>
        <div class="bulk-rules">
          <label class="bulk-rule-row">
            <span>Lookback days</span>
            <input
              type="number"
              min={1}
              max={366}
              value={lookbackDays}
              onInput={(e) => {
                setLookbackDays(Math.max(1, Math.min(366, Number(e.currentTarget.value) || 30)));
              }}
            />
          </label>
          <label class="bulk-rule-row">
            <span>Max per day (1–3)</span>
            <input
              type="number"
              min={1}
              max={3}
              value={maxPerDay}
              onInput={(e) => {
                setMaxPerDay(Math.max(1, Math.min(3, Number(e.currentTarget.value) || 1)));
              }}
            />
          </label>
          <label class="bulk-rule-row">
            <span>Strategy</span>
            <select
              value={strategy}
              onChange={(e) => {
                setStrategy(e.currentTarget.value as BulkDraft["strategy"]);
              }}
            >
              <option value="newest-first">Newest free day first</option>
              <option value="mtime-nearest">Nearest to file mtime</option>
            </select>
          </label>
          <label class="bulk-rule-row">
            <span>Gap source</span>
            <select
              value={gapSource}
              onChange={(e) => {
                setGapSource(e.currentTarget.value as BulkDraft["gapSource"]);
              }}
            >
              <option value="both">Local + GitHub</option>
              <option value="github">GitHub only</option>
              <option value="local">Local only</option>
            </select>
          </label>
          <label class="bulk-rule-row">
            <span>Template</span>
            <input
              type="text"
              maxLength={200}
              value={messageTemplate}
              onInput={(e) => {
                setMessageTemplate(e.currentTarget.value);
              }}
            />
          </label>
          <label class="bulk-rule-row">
            <span>Timezone</span>
            <select
              value={offsetMode}
              onChange={(e) => {
                const mode = e.currentTarget.value as "local" | "fixed";
                setOffsetMode(mode);
                if (mode === "local") setFixedOffsetMinutes(-new Date().getTimezoneOffset());
              }}
            >
              <option value="local">Local</option>
              <option value="fixed">Fixed UTC offset</option>
            </select>
          </label>
          {offsetMode === "fixed" && (
            <label class="bulk-rule-row">
              <span>Offset (minutes)</span>
              <input
                type="number"
                min={-720}
                max={840}
                value={fixedOffsetMinutes}
                onInput={(e) => {
                  setFixedOffsetMinutes(Number(e.currentTarget.value) || 0);
                }}
              />
            </label>
          )}
          <label class="bulk-file-item">
            <input
              type="checkbox"
              checked={skipWeekends}
              onChange={() => {
                setSkipWeekends((v) => !v);
              }}
            />
            <span>Skip UTC weekends</span>
          </label>
          <label class="bulk-file-item">
            <input
              type="checkbox"
              checked={pushAfter}
              onChange={() => {
                setPushAfter((v) => !v);
              }}
            />
            <span>Push each repo after batch</span>
          </label>
        </div>
        <div class="identity-actions">
          <button
            type="button"
            class="btn-secondary"
            disabled={totalSelected === 0}
            onClick={() => {
              requestPreview();
            }}
          >
            Preview Plan
          </button>
        </div>
      </div>

      <div class="identity-card">
        <div class="identity-section-title">3. Preview &amp; Run</div>
        <BulkPreview
          preview={preview}
          onReroll={() => {
            const nextSeed = ((seed + 1) >>> 0) || 1;
            setSeed(nextSeed);
            requestPreview(nextSeed);
          }}
        />
        <div class="identity-actions">
          <button
            type="button"
            class="btn-primary"
            disabled={!preview?.ok || Boolean(progress)}
            onClick={handleRun}
          >
            Create {preview?.ok ? preview.totalCommits : totalSelected} commits in{" "}
            {selectedRepoCount} repo(s)
          </button>
          {progress && activeReqId && (
            <button
              type="button"
              class="btn-secondary"
              onClick={() => {
                vscode.postMessage({ type: "bulk.cancel", requestId: activeReqId });
              }}
            >
              Cancel
            </button>
          )}
        </div>
        {progress && (
          <div class="identity-muted" aria-live="polite">
            {progress.done}/{progress.total}: {progress.repoName} — {progress.file}
          </div>
        )}
        {runResult && (
          <div class={runResult.ok ? "identity-muted" : "identity-error"}>
            {runResult.ok
              ? `Created ${String(runResult.completed)}/${String(runResult.total)} commits.`
              : `${runResult.message} (${String(runResult.completed)}/${String(runResult.total)} done)`}
          </div>
        )}
      </div>

      {undoableRuns.length > 0 && (
        <div class="identity-card">
          <div class="identity-section-title">Recent Undoable Runs</div>
          {undoNotice && <div class="identity-muted">{undoNotice}</div>}
          {undoableRuns.map((u) => (
            <div key={u.runId} class="identity-header">
              <span class="identity-muted">
                {u.totalCommits} commits ({u.repoNames.join(", ")})
              </span>
              <button
                type="button"
                class="btn-secondary btn-compact"
                onClick={() => {
                  vscode.postMessage({ type: "bulk.undo", runId: u.runId });
                }}
              >
                Undo this run
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
