import type { BulkPreviewResult } from "../../shared/protocol";

interface BulkPreviewProps {
  readonly preview: BulkPreviewResult | undefined;
  readonly onReroll: () => void;
}

export function BulkPreview({ preview, onReroll }: BulkPreviewProps) {
  if (!preview) {
    return <div class="identity-muted">Select files and click Preview to compute commit slots.</div>;
  }

  if (!preview.ok) {
    return <div class="identity-error">{preview.message}</div>;
  }

  return (
    <div class="bulk-preview">
      <div class="identity-header">
        <strong>
          {preview.totalCommits} commit(s) across {preview.usedDays} day(s)
        </strong>
        <button type="button" class="btn-secondary btn-compact" onClick={onReroll}>
          Re-roll times
        </button>
      </div>
      {preview.warnings.length > 0 && (
        <div class="banner banner-info">{preview.warnings.join(", ")}</div>
      )}
      <ul class="bulk-preview-list">
        {preview.rows.map((r) => (
          <li key={`${r.repoKey}:${r.path}`} class="bulk-preview-row">
            <span class="bulk-preview-day">{r.day}</span>
            <span class="bulk-preview-repo">{r.repoName}</span>
            <span class="bulk-preview-path">{r.path}</span>
            <span class="bulk-preview-msg">{r.subject}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
