import { useState } from "preact/hooks";
import type { IdentityStatusReport } from "../../shared/protocol";
import { getVsCodeApi } from "../vscodeApi";

interface IdentityTabProps {
  readonly report: IdentityStatusReport | undefined;
}

function statusSymbol(status: "pass" | "warn" | "fail" | "info"): string {
  switch (status) {
    case "pass":
      return "✓";
    case "warn":
      return "!";
    case "fail":
      return "✕";
    case "info":
      return "·";
  }
}

export function IdentityTab({ report }: IdentityTabProps) {
  const vscode = getVsCodeApi();
  const [copiedFix, setCopiedFix] = useState(false);

  if (!report) {
    return (
      <div class="identity-tab">
        <div class="identity-card">
          <div class="identity-muted">Loading commit identity…</div>
          <button
            type="button"
            class="btn-secondary"
            onClick={() => {
              vscode.postMessage({ type: "identity.refresh" });
            }}
          >
            Refresh
          </button>
        </div>
      </div>
    );
  }

  const handleCopyFix = () => {
    if (!report.suggestedFix) return;
    void navigator.clipboard.writeText(report.suggestedFix).then(() => {
      setCopiedFix(true);
      setTimeout(() => {
        setCopiedFix(false);
      }, 2000);
    });
  };

  return (
    <div class="identity-tab">
      <div class="identity-card">
        <div class="identity-header">
          <span class={`verdict-badge verdict-badge--${report.verdict.toLowerCase()}`}>
            {report.verdict}
          </span>
          {report.confirmed && <span class="verdict-badge verdict-badge--confirmed">CONFIRMED</span>}
          <button
            type="button"
            class="btn-secondary btn-compact"
            onClick={() => {
              vscode.postMessage({ type: "identity.refresh" });
            }}
          >
            Refresh
          </button>
        </div>

        <div class="identity-row">
          <span class="identity-label">Git author:</span>
          <span class="identity-value">
            {report.commitIdentity.name || "(unset)"} &lt;{report.commitIdentity.email || "(unset)"}&gt;
          </span>
        </div>
        <div class="identity-row">
          <span class="identity-label">Source:</span>
          <span class="identity-value">
            {report.commitIdentity.source}
            {report.commitIdentity.origin ? ` (${report.commitIdentity.origin})` : ""}
          </span>
        </div>
        <div class="identity-row">
          <span class="identity-label">GitHub account:</span>
          <span class="identity-value">
            {report.account
              ? `${report.account.login} (${report.account.provider})`
              : "Not signed in"}
          </span>
        </div>
        {report.remote && (
          <div class="identity-row">
            <span class="identity-label">Remote:</span>
            <span class="identity-value">
              {report.remote.owner}/{report.remote.name}
            </span>
          </div>
        )}
        {report.providerError && (
          <div class="identity-error">{report.providerError}</div>
        )}
      </div>

      <div class="identity-card">
        <div class="identity-section-title">Verification Checklist</div>
        <ul class="identity-checklist">
          {report.checks.map((chk) => (
            <li key={chk.id} class={`identity-check identity-check--${chk.status}`}>
              <span class="identity-check-icon">{statusSymbol(chk.status)}</span>
              <span class="identity-check-label">{chk.label}</span>
              {chk.detail && <span class="identity-check-detail"> — {chk.detail}</span>}
            </li>
          ))}
        </ul>
      </div>

      <div class="identity-card">
        <div class="identity-section-title">Actions</div>
        <div class="identity-actions">
          <button
            type="button"
            class="btn-primary"
            onClick={() => {
              vscode.postMessage({ type: "identity.signIn" });
            }}
          >
            Verify with GitHub
          </button>
          <button
            type="button"
            class="btn-secondary"
            onClick={() => {
              vscode.postMessage({ type: "identity.signIn", forceNew: true });
            }}
          >
            Switch account
          </button>
          <button
            type="button"
            class="btn-secondary"
            onClick={() => {
              vscode.postMessage({ type: "identity.useProvider", provider: "ghcli" });
            }}
          >
            Use GitHub CLI
          </button>
          <button
            type="button"
            class="btn-secondary"
            onClick={() => {
              vscode.postMessage({ type: "identity.setToken" });
            }}
          >
            Use a token…
          </button>
          {report.hasStoredToken && (
            <button
              type="button"
              class="btn-secondary"
              onClick={() => {
                vscode.postMessage({ type: "identity.clearToken" });
              }}
            >
              Clear token
            </button>
          )}
          <button
            type="button"
            class="btn-secondary"
            onClick={() => {
              vscode.postMessage({ type: "identity.confirm", confirmed: !report.confirmed });
            }}
          >
            {report.confirmed ? "Clear confirmation" : "Mark as confirmed"}
          </button>
          {report.suggestedFix && (
            <button type="button" class="btn-secondary" onClick={handleCopyFix}>
              {copiedFix ? "Copied fix" : "Copy suggested fix"}
            </button>
          )}
        </div>

        <div class="identity-probe">
          <button
            type="button"
            class="btn-secondary"
            onClick={() => {
              vscode.postMessage({ type: "identity.publicProbe" });
            }}
          >
            Check public attribution
          </button>
          <div class="identity-muted">This sends your commit email to api.github.com.</div>
        </div>

        <div class="identity-muted">
          Note: Fine-grained PATs may only return public contribution counts.
        </div>
      </div>
    </div>
  );
}
