import type { IdentityStatusReport } from "../../shared/protocol";

interface ConfirmPillProps {
  readonly report: IdentityStatusReport | undefined;
  readonly onOpenIdentity: () => void;
}

function pillBadgeText(report: IdentityStatusReport): string {
  if (report.verdict === "VERIFIED") return "Verified";
  if (report.confirmed) return "Confirmed";
  if (report.verdict === "LIKELY") return "Likely";
  if (report.verdict === "MISMATCH") return "Mismatch";
  return "Unverified";
}

function pillToneClass(report: IdentityStatusReport): string {
  if (report.verdict === "VERIFIED" || report.confirmed) return "confirm-pill--ok";
  if (report.verdict === "MISMATCH") return "confirm-pill--err";
  return "confirm-pill--warn";
}

export function ConfirmPill({ report, onOpenIdentity }: ConfirmPillProps) {
  if (!report) {
    return null;
  }

  const email = report.commitIdentity.email || "no email configured";
  const badge = pillBadgeText(report);
  const tone = pillToneClass(report);

  return (
    <button
      type="button"
      class={`confirm-pill ${tone}`}
      onClick={onOpenIdentity}
      title="Open Identity Check"
    >
      <span class="confirm-pill-email">Committing as {email}</span>
      <span class="confirm-pill-badge">{badge}</span>
    </button>
  );
}
