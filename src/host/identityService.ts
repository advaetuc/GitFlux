import type {
  CommitIdentity,
  GhAccount,
  GhEmail,
  GhRepoFacts,
  GitHubRemote,
  IdentityReport,
  IdentitySource,
} from "../core/types";
import { evaluateIdentity } from "../core/identity";
import { parseGitHubRemote } from "../core/remoteUrl";
import { readGit } from "./runner";
import {
  GhCliGitHubClient,
  HttpGitHubClient,
  redactSecrets,
  type GitHubClient,
  type GitHubClientError,
} from "./githubClient";
import type { GitHubAuthService, ProviderSetting } from "./githubAuth";
import type { StateStore } from "./stateStore";

export interface IdentityStatusReport extends IdentityReport {
  readonly commitIdentity: CommitIdentity;
  readonly account?: GhAccount;
  readonly remote?: GitHubRemote;
  readonly currentBranch?: string;
  readonly confirmed: boolean;
  readonly providerError?: string;
  readonly hasStoredToken: boolean;
}

const IDENT_RE = /^(.*?)\s+<([^>]*)>\s+\d+\s+[+-]\d{4}$/;

export function parseGitAuthorIdent(raw: string): { name: string; email: string } | undefined {
  const match = IDENT_RE.exec(raw.trim());
  if (!match) return undefined;
  return {
    name: (match[1] ?? "").trim(),
    email: (match[2] ?? "").trim(),
  };
}

function classifyConfigOrigin(origin: string): IdentitySource {
  const lower = origin.toLowerCase();
  if (lower.startsWith("command line") || lower.startsWith("env")) {
    return "env";
  }
  if (lower.includes(".git/config") || lower.includes(".git\\config") || lower.includes(".git/worktrees")) {
    return "local";
  }
  if (lower.includes("/etc/gitconfig") || lower.includes("programdata\\git\\config")) {
    return "system";
  }
  if (lower.startsWith("file:")) {
    return "global";
  }
  return "unknown";
}

export async function readEffectiveCommitIdentity(
  gitPath: string,
  repoRoot: string,
): Promise<CommitIdentity> {
  const identRes = await readGit(gitPath, repoRoot, ["var", "GIT_AUTHOR_IDENT"]);
  const parsedIdent = identRes.ok ? parseGitAuthorIdent(identRes.value) : undefined;

  // Read email config origin (--show-origin --get-regexp)
  const regexpRes = await readGit(gitPath, repoRoot, [
    "config",
    "--show-origin",
    "--get-regexp",
    "^(author|user)\\.email$",
  ]);

  let source: IdentitySource = "unknown";
  let origin: string | undefined;
  let configEmail = "";

  if (regexpRes.ok && regexpRes.value.trim().length > 0) {
    const lines = regexpRes.value.trim().split(/\r?\n/);
    // Prefer author.email if present, otherwise last user.email entry
    let chosenLine = lines[lines.length - 1] ?? "";
    const authorLine = [...lines].reverse().find((l) => l.includes("\tauthor.email "));
    if (authorLine) {
      chosenLine = authorLine;
    }
    const tabIdx = chosenLine.indexOf("\t");
    if (tabIdx > 0) {
      origin = chosenLine.slice(0, tabIdx);
      source = classifyConfigOrigin(origin);
      const valPart = chosenLine.slice(tabIdx + 1);
      const spaceIdx = valPart.indexOf(" ");
      configEmail = spaceIdx >= 0 ? valPart.slice(spaceIdx + 1).trim() : "";
    }
  } else {
    const emailOriginRes = await readGit(gitPath, repoRoot, [
      "config",
      "--show-origin",
      "--get",
      "user.email",
    ]);
    if (emailOriginRes.ok && emailOriginRes.value.trim().length > 0) {
      const line = emailOriginRes.value.trim();
      const tabIdx = line.indexOf("\t");
      if (tabIdx > 0) {
        origin = line.slice(0, tabIdx);
        source = classifyConfigOrigin(origin);
        configEmail = line.slice(tabIdx + 1).trim();
      }
    }
  }

  const name = parsedIdent?.name ?? "";
  const email = parsedIdent?.email ?? configEmail;

  return origin !== undefined
    ? { name, email, source, origin }
    : { name, email, source };
}

export function buildConfirmationKey(login: string | undefined, email: string): string {
  const cleanLogin = login && login.trim().length > 0 ? login.trim().toLowerCase() : "none";
  return `${cleanLogin}|${email.trim().toLowerCase()}`;
}

export interface InspectIdentityOptions {
  readonly gitPath: string;
  readonly repoRoot: string;
  readonly remoteUrls: readonly string[];
  readonly currentBranch?: string;
  readonly providerSetting: ProviderSetting;
  readonly authService: GitHubAuthService;
  readonly stateStore: StateStore;
  readonly globalStoragePath: string;
  readonly runPublicProbe?: boolean;
  readonly baseUrlOverride?: string;
}

export async function inspectIdentity(
  opts: InspectIdentityOptions,
): Promise<IdentityStatusReport> {
  const commitIdentity = await readEffectiveCommitIdentity(opts.gitPath, opts.repoRoot);
  const hasStoredToken = await opts.authService.hasStoredToken();

  let remote: GitHubRemote | undefined;
  for (const url of opts.remoteUrls) {
    const parsed = parseGitHubRemote(url);
    if (parsed) {
      remote = parsed;
      break;
    }
  }

  let account: GhAccount | undefined;
  let emails: readonly GhEmail[] | undefined;
  let repoFacts: GhRepoFacts | undefined;
  let publicAttributionFound: boolean | undefined;
  let providerError: string | undefined;

  const auth = await opts.authService.resolveSilent(opts.providerSetting);
  let client: GitHubClient | undefined;

  if (auth.provider === "vscode" || auth.provider === "pat") {
    client = new HttpGitHubClient({
      token: auth.token,
      provider: auth.provider,
      ...(opts.baseUrlOverride ? { baseUrl: opts.baseUrlOverride } : {}),
    });
  } else if (auth.provider === "ghcli") {
    client = new GhCliGitHubClient(opts.globalStoragePath);
  }

  if (client) {
    const viewerRes = await client.getViewer();
    if (viewerRes.ok) {
      account = viewerRes.value;
      const emailsRes = await client.getViewerEmails();
      if (emailsRes.ok) {
        emails = emailsRes.value;
      } else {
        providerError = formatClientError(emailsRes.error);
      }
      if (remote) {
        const repoRes = await client.getRepo(remote.owner, remote.name);
        if (repoRes.ok) {
          repoFacts = repoRes.value;
        }
      }
    } else {
      providerError = formatClientError(viewerRes.error);
    }
  } else if (opts.runPublicProbe && remote && commitIdentity.email.trim().length > 0) {
    const probe = new HttpGitHubClient({
      ...(opts.baseUrlOverride ? { baseUrl: opts.baseUrlOverride } : {}),
    });
    const probeRes = await probe.commitAuthorByEmail(
      remote.owner,
      remote.name,
      commitIdentity.email.trim(),
    );
    if (probeRes.ok) {
      publicAttributionFound = probeRes.value;
    } else {
      providerError = formatClientError(probeRes.error);
    }
  } else if (opts.providerSetting === "ghcli") {
    providerError = "GitHub CLI (gh) not found or not logged in to github.com.";
  } else if (opts.providerSetting === "pat") {
    providerError = "No GitHub token stored.";
  }

  const report = evaluateIdentity({
    commitIdentity,
    ...(account !== undefined ? { account } : {}),
    ...(emails !== undefined ? { emails } : {}),
    ...(remote !== undefined ? { remote } : {}),
    ...(repoFacts !== undefined ? { repoFacts } : {}),
    ...(opts.currentBranch !== undefined ? { currentBranch: opts.currentBranch } : {}),
    ...(publicAttributionFound !== undefined ? { publicAttributionFound } : {}),
  });

  const confirmKey = buildConfirmationKey(account?.login, commitIdentity.email);
  const confirmed = opts.stateStore.isIdentityConfirmed(confirmKey);

  return {
    ...report,
    commitIdentity,
    ...(account !== undefined ? { account } : {}),
    ...(remote !== undefined ? { remote } : {}),
    ...(opts.currentBranch !== undefined ? { currentBranch: opts.currentBranch } : {}),
    confirmed,
    ...(providerError !== undefined ? { providerError } : {}),
    hasStoredToken,
  };
}

function formatClientError(err: GitHubClientError): string {
  return redactSecrets(err.message);
}
