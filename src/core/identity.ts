import type {
  CommitIdentity,
  GhAccount,
  GhEmail,
  GhRepoFacts,
  GitHubRemote,
  IdentityCheck,
  IdentityReport,
  IdentityVerdict,
} from "./types";
import { classifyEmail } from "./warnings";

const NOREPLY_DOMAIN = "@users.noreply.github.com";

export interface ParsedNoreply {
  readonly id?: number;
  readonly login: string;
}

/**
 * Parses a GitHub noreply email address:
 * - `<id>+<login>@users.noreply.github.com`
 * - `<login>@users.noreply.github.com` (legacy)
 * Domain matching is case-insensitive.
 */
export function parseNoreply(email: string): ParsedNoreply | undefined {
  const trimmed = email.trim();
  const lower = trimmed.toLowerCase();
  if (!lower.endsWith(NOREPLY_DOMAIN)) {
    return undefined;
  }

  const localPart = trimmed.slice(0, trimmed.length - NOREPLY_DOMAIN.length);
  if (!localPart || localPart.includes("@")) {
    return undefined;
  }

  const plusIdx = localPart.indexOf("+");
  if (plusIdx === -1) {
    return { login: localPart };
  }

  const idPart = localPart.slice(0, plusIdx);
  const loginPart = localPart.slice(plusIdx + 1);
  if (!/^\d+$/.test(idPart) || !loginPart) {
    return undefined;
  }

  return { id: Number(idPart), login: loginPart };
}

export interface EvaluateIdentityInput {
  readonly commitIdentity: CommitIdentity;
  readonly account?: GhAccount;
  readonly emails?: readonly GhEmail[];
  readonly remote?: GitHubRemote;
  readonly repoFacts?: GhRepoFacts;
  readonly currentBranch?: string;
  readonly publicAttributionFound?: boolean;
}

/**
 * Pure identity verdict engine: evaluates local commit identity against GitHub account,
 * email list, remote, and repository facts, returning a verdict and all 9 checklist items.
 */
export function evaluateIdentity(input: EvaluateIdentityInput): IdentityReport {
  const { commitIdentity, account, emails, remote, repoFacts, currentBranch, publicAttributionFound } =
    input;
  const email = commitIdentity.email.trim();
  const emailLower = email.toLowerCase();
  const emailClass = classifyEmail(email);
  const noreply = email ? parseNoreply(email) : undefined;
  const signedIn = account !== undefined && account.provider !== "none";

  // 1. EMAIL_PRESENT
  const emailPresentCheck: IdentityCheck =
    emailClass === "ok"
      ? { id: "EMAIL_PRESENT", status: "pass", label: "Commit email configured", detail: email }
      : emailClass === "generic"
        ? {
            id: "EMAIL_PRESENT",
            status: "warn",
            label: "Commit email uses a generic/local domain",
            detail: email,
          }
        : { id: "EMAIL_PRESENT", status: "fail", label: "Commit email is missing" };

  // 2. EMAIL_LINKED
  let emailLinkedCheck: IdentityCheck;
  if (emailClass === "missing") {
    emailLinkedCheck = {
      id: "EMAIL_LINKED",
      status: "fail",
      label: "Email cannot be linked (missing)",
    };
  } else if (noreply !== undefined) {
    if (signedIn) {
      const loginMatches = noreply.login.toLowerCase() === account.login.toLowerCase();
      const idMatches = noreply.id === undefined || noreply.id === account.id;
      emailLinkedCheck =
        loginMatches && idMatches
          ? {
              id: "EMAIL_LINKED",
              status: "pass",
              label: "Noreply email matches signed-in GitHub account",
              detail: account.login,
            }
          : {
              id: "EMAIL_LINKED",
              status: "fail",
              label: "Noreply email belongs to a different GitHub account",
              detail: noreply.login,
            };
    } else if (publicAttributionFound === true) {
      emailLinkedCheck = {
        id: "EMAIL_LINKED",
        status: "pass",
        label: "Public commit attribution confirmed",
      };
    } else {
      emailLinkedCheck = {
        id: "EMAIL_LINKED",
        status: "info",
        label: "Sign in to verify noreply ownership",
      };
    }
  } else if (emails !== undefined) {
    const matched = emails.find((e) => e.email.trim().toLowerCase() === emailLower);
    if (matched && matched.verified) {
      emailLinkedCheck = {
        id: "EMAIL_LINKED",
        status: "pass",
        label: "Email is verified on GitHub account",
      };
    } else if (matched) {
      emailLinkedCheck = {
        id: "EMAIL_LINKED",
        status: "warn",
        label: "Email is on GitHub account but unverified",
      };
    } else {
      emailLinkedCheck = {
        id: "EMAIL_LINKED",
        status: "fail",
        label: "Commit email is not linked to signed-in GitHub account",
      };
    }
  } else if (publicAttributionFound === true) {
    emailLinkedCheck = {
      id: "EMAIL_LINKED",
      status: "pass",
      label: "Public commit attribution confirmed",
    };
  } else {
    emailLinkedCheck = {
      id: "EMAIL_LINKED",
      status: "info",
      label: "Email linkage not verified offline",
    };
  }

  // 3. EMAIL_PRIVACY
  const emailPrivacyCheck: IdentityCheck =
    noreply !== undefined
      ? { id: "EMAIL_PRIVACY", status: "pass", label: "Using GitHub noreply email" }
      : {
          id: "EMAIL_PRIVACY",
          status: "info",
          label: "Using non-noreply email (address is recorded in commits)",
        };

  // 4. ACCOUNT_SIGNED_IN
  const accountCheck: IdentityCheck = signedIn
    ? {
        id: "ACCOUNT_SIGNED_IN",
        status: "pass",
        label: "Signed in to GitHub",
        detail: `${account.login} (${account.provider})`,
      }
    : {
        id: "ACCOUNT_SIGNED_IN",
        status: "info",
        label: "Not signed in to GitHub",
      };

  // 5. REMOTE_GITHUB
  const remoteCheck: IdentityCheck =
    remote !== undefined
      ? {
          id: "REMOTE_GITHUB",
          status: "pass",
          label: "GitHub remote detected",
          detail: `${remote.owner}/${remote.name}`,
        }
      : {
          id: "REMOTE_GITHUB",
          status: "warn",
          label: "No GitHub remote detected",
        };

  // 6. REPO_PUSH_ACCESS
  const pushAccessCheck: IdentityCheck =
    repoFacts !== undefined
      ? repoFacts.pushAccess
        ? { id: "REPO_PUSH_ACCESS", status: "pass", label: "Push access confirmed" }
        : { id: "REPO_PUSH_ACCESS", status: "warn", label: "No push access to repository" }
      : { id: "REPO_PUSH_ACCESS", status: "info", label: "Repository permissions not checked" };

  // 7. REPO_IS_FORK
  const forkCheck: IdentityCheck =
    repoFacts !== undefined
      ? repoFacts.isFork
        ? {
            id: "REPO_IS_FORK",
            status: "warn",
            label: "Repository is a fork (contributions require upstream merge)",
          }
        : { id: "REPO_IS_FORK", status: "pass", label: "Repository is not a fork" }
      : { id: "REPO_IS_FORK", status: "info", label: "Fork status not checked" };

  // 8. REPO_ARCHIVED
  const archivedCheck: IdentityCheck =
    repoFacts !== undefined
      ? repoFacts.archived
        ? { id: "REPO_ARCHIVED", status: "fail", label: "Repository is archived" }
        : { id: "REPO_ARCHIVED", status: "pass", label: "Repository is active" }
      : { id: "REPO_ARCHIVED", status: "info", label: "Archive status not checked" };

  // 9. BRANCH_IS_DEFAULT
  const branchCheck: IdentityCheck =
    repoFacts !== undefined && currentBranch !== undefined
      ? currentBranch === repoFacts.defaultBranch
        ? {
            id: "BRANCH_IS_DEFAULT",
            status: "pass",
            label: "On default branch",
            detail: repoFacts.defaultBranch,
          }
        : {
            id: "BRANCH_IS_DEFAULT",
            status: "warn",
            label: `Not on default branch (${repoFacts.defaultBranch})`,
            detail: currentBranch,
          }
      : { id: "BRANCH_IS_DEFAULT", status: "info", label: "Default branch not checked" };

  const checks: readonly IdentityCheck[] = [
    emailPresentCheck,
    emailLinkedCheck,
    emailPrivacyCheck,
    accountCheck,
    remoteCheck,
    pushAccessCheck,
    forkCheck,
    archivedCheck,
    branchCheck,
  ];

  const hasMismatch =
    emailPresentCheck.status === "fail" ||
    emailLinkedCheck.status === "fail" ||
    archivedCheck.status === "fail";

  const hasRepoOrBranchWarn =
    pushAccessCheck.status === "warn" ||
    forkCheck.status === "warn" ||
    branchCheck.status === "warn";

  let verdict: IdentityVerdict;
  if (hasMismatch) {
    verdict = "MISMATCH";
  } else if (
    emailPresentCheck.status === "pass" &&
    emailLinkedCheck.status === "pass" &&
    !hasRepoOrBranchWarn
  ) {
    verdict = "VERIFIED";
  } else if (
    emailPresentCheck.status === "pass" &&
    (emailLinkedCheck.status === "pass" ||
      emailLinkedCheck.status === "warn" ||
      noreply !== undefined)
  ) {
    verdict = "LIKELY";
  } else {
    verdict = "UNVERIFIED";
  }

  let suggestedFix: string | undefined;
  if (emailPresentCheck.status !== "pass" || emailLinkedCheck.status === "fail") {
    if (signedIn) {
      suggestedFix = `git config user.email "${String(account.id)}+${account.login}${NOREPLY_DOMAIN}"`;
    } else {
      suggestedFix = 'git config user.email "you@example.com"';
    }
  }

  return suggestedFix !== undefined
    ? { verdict, checks, suggestedFix }
    : { verdict, checks };
}
