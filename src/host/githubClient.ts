import type {
  GhAccount,
  GhCalendar,
  GhEmail,
  GhRepoFacts,
  ProviderId,
  Result,
} from "../core/types";
import { runExecutable } from "./runner";

const DEFAULT_ORIGIN = "https://api.github.com";
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const LOGIN_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const REPO_SEGMENT_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const CALENDAR_QUERY =
  "query($login:String!,$from:DateTime!,$to:DateTime!){user(login:$login){contributionsCollection(from:$from,to:$to){contributionCalendar{totalContributions weeks{contributionDays{date contributionCount}}}}}}";

export type GitHubClientErrorCode =
  | "UNAUTHENTICATED"
  | "SSO_REQUIRED"
  | "RATE_LIMITED"
  | "FORBIDDEN"
  | "SCOPE_MISSING"
  | "NOT_FOUND"
  | "NETWORK"
  | "TIMEOUT"
  | "BAD_RESPONSE";

export interface GitHubClientError {
  readonly code: GitHubClientErrorCode;
  readonly message: string;
  readonly status?: number;
  readonly retryAfterSeconds?: number;
}

export interface GitHubClient {
  getViewer(): Promise<Result<GhAccount, GitHubClientError>>;
  getViewerEmails(): Promise<Result<readonly GhEmail[], GitHubClientError>>;
  getRepo(owner: string, name: string): Promise<Result<GhRepoFacts, GitHubClientError>>;
  getContributionCalendar(
    login: string,
    fromIso: string,
    toIso: string,
  ): Promise<Result<GhCalendar, GitHubClientError>>;
}

export interface PublicProbe {
  getUser(login: string): Promise<Result<GhAccount, GitHubClientError>>;
  commitAuthorByEmail(
    owner: string,
    name: string,
    email: string,
  ): Promise<Result<boolean, GitHubClientError>>;
}

/**
 * Strips GitHub token patterns and Bearer headers from any log or error string.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(/Authorization:\s*(?:Bearer|token)\s+[^\s"']+/gi, (m) => {
      const colonIdx = m.indexOf(":");
      return `${m.slice(0, colonIdx + 1)} [REDACTED]`;
    })
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, "$1[REDACTED]@")
    .replace(/github_pat_[A-Za-z0-9_]{10,}/g, "[REDACTED]")
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{10,}\b/g, "[REDACTED]");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAccountPayload(data: unknown, provider: ProviderId): GhAccount | undefined {
  if (!isRecord(data)) return undefined;
  const login = data["login"];
  const id = data["id"];
  const name = data["name"];
  if (typeof login !== "string" || !LOGIN_RE.test(login)) return undefined;
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) return undefined;
  if (typeof name === "string" && name.length > 0) {
    return { login, id, name, provider };
  }
  return { login, id, provider };
}

function parseEmailsPayload(data: unknown): readonly GhEmail[] | undefined {
  if (!Array.isArray(data)) return undefined;
  const out: GhEmail[] = [];
  for (const item of data) {
    if (!isRecord(item)) return undefined;
    const email = item["email"];
    const primary = item["primary"];
    const verified = item["verified"];
    const visibility = item["visibility"];
    if (typeof email !== "string" || typeof primary !== "boolean" || typeof verified !== "boolean") {
      return undefined;
    }
    if (visibility === "public" || visibility === "private" || visibility === null) {
      out.push({ email, primary, verified, visibility });
    } else {
      out.push({ email, primary, verified });
    }
  }
  return out;
}

function parseRepoPayload(
  data: unknown,
  fallbackOwner: string,
  fallbackName: string,
): GhRepoFacts | undefined {
  if (!isRecord(data)) return undefined;
  const defaultBranch = data["default_branch"];
  const isFork = data["fork"];
  const archived = data["archived"];
  const isPrivate = data["private"];
  if (
    typeof defaultBranch !== "string" ||
    typeof isFork !== "boolean" ||
    typeof archived !== "boolean"
  ) {
    return undefined;
  }

  let owner = fallbackOwner;
  const ownerObj = data["owner"];
  if (isRecord(ownerObj) && typeof ownerObj["login"] === "string") {
    owner = ownerObj["login"];
  }
  const name = typeof data["name"] === "string" ? data["name"] : fallbackName;

  let pushAccess = false;
  const permissions = data["permissions"];
  if (isRecord(permissions) && typeof permissions["push"] === "boolean") {
    pushAccess = permissions["push"];
  }

  return typeof isPrivate === "boolean"
    ? { owner, name, defaultBranch, pushAccess, isFork, archived, isPrivate }
    : { owner, name, defaultBranch, pushAccess, isFork, archived };
}

function parseCalendarPayload(data: unknown): GhCalendar | undefined {
  if (!isRecord(data)) return undefined;
  const dataRoot = data["data"];
  if (!isRecord(dataRoot)) return undefined;
  const user = dataRoot["user"];
  if (!isRecord(user)) return undefined;
  const contrib = user["contributionsCollection"];
  if (!isRecord(contrib)) return undefined;
  const cal = contrib["contributionCalendar"];
  if (!isRecord(cal)) return undefined;

  const totalContributions = cal["totalContributions"];
  const weeks = cal["weeks"];
  if (typeof totalContributions !== "number" || !Array.isArray(weeks)) {
    return undefined;
  }

  const days: Record<string, number> = {};
  for (const w of weeks) {
    if (!isRecord(w) || !Array.isArray(w["contributionDays"])) return undefined;
    for (const d of w["contributionDays"]) {
      if (!isRecord(d)) return undefined;
      const date = d["date"];
      const count = d["contributionCount"];
      if (typeof date !== "string" || typeof count !== "number") return undefined;
      days[date] = count;
    }
  }

  return { totalContributions, days };
}

function parseSearchCommitsFound(data: unknown): boolean | undefined {
  if (!isRecord(data)) return undefined;
  const totalCount = data["total_count"];
  if (typeof totalCount !== "number") return undefined;
  return totalCount > 0;
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function readBodyWithCap(response: Response, maxBytes: number): Promise<Result<string, GitHubClientError>> {
  const tooLarge = badResp<string>("Response exceeded 2 MB size limit.");
  const clHeader = response.headers.get("content-length");
  if (clHeader !== null) {
    const declared = Number(clHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return tooLarge;
    }
  }

  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      return tooLarge;
    }
    return { ok: true, value: buf.toString("utf8") };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return tooLarge;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return { ok: true, value: Buffer.concat(chunks, total).toString("utf8") };
}

function mapHttpError(status: number, headers: Headers, bodyText: string): GitHubClientError {
  const sso = headers.get("x-github-sso");
  if (status === 401) {
    return { code: "UNAUTHENTICATED", status, message: "GitHub authentication required or expired." };
  }
  if (status === 403 && sso) {
    return { code: "SSO_REQUIRED", status, message: "GitHub SSO authorization required." };
  }
  const remaining = headers.get("x-ratelimit-remaining");
  if ((status === 403 || status === 429) && remaining === "0") {
    const retryAfterHdr = headers.get("retry-after");
    const resetHdr = headers.get("x-ratelimit-reset");
    let retryAfterSeconds: number | undefined;
    if (retryAfterHdr && /^\d+$/.test(retryAfterHdr)) {
      retryAfterSeconds = Number(retryAfterHdr);
    } else if (resetHdr && /^\d+$/.test(resetHdr)) {
      const delta = Number(resetHdr) - Math.floor(Date.now() / 1000);
      retryAfterSeconds = Math.max(0, delta);
    }
    return retryAfterSeconds !== undefined
      ? {
          code: "RATE_LIMITED",
          status,
          retryAfterSeconds,
          message: "GitHub API rate limit exceeded.",
        }
      : { code: "RATE_LIMITED", status, message: "GitHub API rate limit exceeded." };
  }
  if (status === 403) {
    const lowerBody = bodyText.toLowerCase();
    if (lowerBody.includes("scope") || headers.get("x-accepted-oauth-scopes")) {
      return { code: "SCOPE_MISSING", status, message: "GitHub token is missing required scope." };
    }
    return { code: "FORBIDDEN", status, message: "GitHub API access forbidden." };
  }
  if (status === 404) {
    return { code: "NOT_FOUND", status, message: "GitHub resource not found." };
  }
  return {
    code: "BAD_RESPONSE",
    status,
    message: redactSecrets(`GitHub API returned HTTP ${String(status)}.`),
  };
}

export interface HttpGitHubClientOptions {
  readonly token?: string;
  readonly provider?: ProviderId;
  readonly version?: string;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
}

function badResp<T = never>(message: string): Result<T, GitHubClientError> {
  return { ok: false, error: { code: "BAD_RESPONSE", message } };
}

function parseOrBad<T>(
  res: Result<unknown, GitHubClientError>,
  parser: (v: unknown) => T | undefined,
  label: string,
): Result<T, GitHubClientError> {
  if (!res.ok) return res;
  if (isRecord(res.value) && Array.isArray(res.value["errors"]) && res.value["errors"].length > 0) {
    const errs: readonly unknown[] = res.value["errors"];
    const first = errs[0];
    if (isRecord(first) && typeof first["message"] === "string") {
      return badResp(redactSecrets(first["message"]));
    }
  }
  const parsed = parser(res.value);
  return parsed !== undefined ? { ok: true, value: parsed } : badResp(`Unexpected ${label} payload.`);
}

export class HttpGitHubClient implements GitHubClient, PublicProbe {
  private readonly token: string | undefined;
  private readonly provider: ProviderId;
  private readonly version: string;
  private readonly baseUrl: string;
  private readonly expectedOrigin: string;
  private readonly timeoutMs: number;

  constructor(options: HttpGitHubClientOptions = {}) {
    this.token = options.token;
    this.provider = options.provider ?? (options.token ? "pat" : "none");
    this.version = options.version ?? "0.4.0";
    this.baseUrl = (options.baseUrl ?? DEFAULT_ORIGIN).replace(/\/+$/, "");
    this.expectedOrigin = new URL(this.baseUrl).origin;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private async requestJson(
    path: string,
    init: { method: "GET" | "POST"; body?: string; allowUnauthenticated?: boolean } = { method: "GET" },
  ): Promise<Result<unknown, GitHubClientError>> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": `GitFlux/${this.version}`,
    };
    if (this.token && !init.allowUnauthenticated) {
      headers["Authorization"] = `Bearer ${this.token}`;
    }
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    const doFetch = async (targetUrl: string): Promise<Result<Response, GitHubClientError>> => {
      try {
        const res = await fetch(targetUrl, {
          method: init.method,
          headers,
          body: init.body ?? null,
          redirect: "manual",
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        return { ok: true, value: res };
      } catch (err) {
        const name = err instanceof Error ? err.name : "";
        if (name === "TimeoutError" || name === "AbortError") {
          return { ok: false, error: { code: "TIMEOUT", message: "GitHub API request timed out." } };
        }
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: { code: "NETWORK", message: redactSecrets(msg) } };
      }
    };

    const first = await doFetch(url);
    if (!first.ok) return first;

    let response = first.value;
    if (isRedirectStatus(response.status)) {
      const location = response.headers.get("location");
      if (!location) return badResp("Redirect missing Location.");
      let resolved: URL;
      try {
        resolved = new URL(location, this.baseUrl);
      } catch {
        return badResp("Invalid redirect URL.");
      }
      if (resolved.origin !== this.expectedOrigin) return badResp("Cross-origin redirect rejected.");
      const second = await doFetch(resolved.toString());
      if (!second.ok) return second;
      response = second.value;
      if (isRedirectStatus(response.status)) return badResp("Multiple redirects rejected.");
    }

    const bodyRes = await readBodyWithCap(response, MAX_BODY_BYTES);
    if (!bodyRes.ok) return bodyRes;

    if (!response.ok) {
      return { ok: false, error: mapHttpError(response.status, response.headers, bodyRes.value) };
    }

    try {
      return { ok: true, value: JSON.parse(bodyRes.value) as unknown };
    } catch {
      return badResp("Invalid JSON from GitHub API.");
    }
  }

  async getViewer(): Promise<Result<GhAccount, GitHubClientError>> {
    return parseOrBad(await this.requestJson("/user"), (v) => parseAccountPayload(v, this.provider), "/user");
  }

  async getViewerEmails(): Promise<Result<readonly GhEmail[], GitHubClientError>> {
    return parseOrBad(await this.requestJson("/user/emails"), parseEmailsPayload, "/user/emails");
  }

  async getRepo(owner: string, name: string): Promise<Result<GhRepoFacts, GitHubClientError>> {
    if (!REPO_SEGMENT_RE.test(owner) || !REPO_SEGMENT_RE.test(name)) {
      return badResp("Invalid repository owner or name.");
    }
    return parseOrBad(
      await this.requestJson(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`),
      (v) => parseRepoPayload(v, owner, name),
      "/repos",
    );
  }

  async getContributionCalendar(
    login: string,
    fromIso: string,
    toIso: string,
  ): Promise<Result<GhCalendar, GitHubClientError>> {
    if (!LOGIN_RE.test(login)) {
      return badResp("Invalid GitHub login.");
    }
    return parseOrBad(
      await this.requestJson("/graphql", {
        method: "POST",
        body: JSON.stringify({ query: CALENDAR_QUERY, variables: { login, from: fromIso, to: toIso } }),
      }),
      parseCalendarPayload,
      "GraphQL calendar",
    );
  }

  async getUser(login: string): Promise<Result<GhAccount, GitHubClientError>> {
    if (!LOGIN_RE.test(login)) {
      return badResp("Invalid GitHub login.");
    }
    return parseOrBad(
      await this.requestJson(`/users/${encodeURIComponent(login)}`, {
        method: "GET",
        allowUnauthenticated: true,
      }),
      (v) => parseAccountPayload(v, "none"),
      "/users",
    );
  }

  async commitAuthorByEmail(
    owner: string,
    name: string,
    email: string,
  ): Promise<Result<boolean, GitHubClientError>> {
    if (!REPO_SEGMENT_RE.test(owner) || !REPO_SEGMENT_RE.test(name)) {
      return badResp("Invalid repository owner or name.");
    }
    const q = encodeURIComponent(`repo:${owner}/${name} author-email:${email}`);
    return parseOrBad(
      await this.requestJson(`/search/commits?q=${q}&per_page=1`, {
        method: "GET",
        allowUnauthenticated: true,
      }),
      parseSearchCommitsFound,
      "/search/commits",
    );
  }
}

export class GhCliGitHubClient implements GitHubClient {
  private readonly cwd: string;
  private readonly envOverride: Record<string, string> | undefined;

  constructor(globalStoragePath: string, envOverride?: Record<string, string>) {
    this.cwd = globalStoragePath;
    this.envOverride = envOverride;
  }

  private async runGhApi(args: readonly string[]): Promise<Result<unknown, GitHubClientError>> {
    const res = await runExecutable(
      "gh",
      ["api", "--hostname", "github.com", ...args],
      {
        cwd: this.cwd,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        env: this.envOverride,
      },
    );

    if (!res.ok) {
      if (res.killed) {
        return { ok: false, error: { code: "TIMEOUT", message: "gh api timed out." } };
      }
      const errText = redactSecrets(res.stderr);
      if (/401|not logged into|authentication/i.test(errText)) {
        return { ok: false, error: { code: "UNAUTHENTICATED", message: "gh CLI is not authenticated." } };
      }
      if (/404|not found/i.test(errText)) {
        return { ok: false, error: { code: "NOT_FOUND", message: "GitHub resource not found." } };
      }
      if (/403|scope/i.test(errText)) {
        return { ok: false, error: { code: "FORBIDDEN", message: errText || "Forbidden." } };
      }
      return { ok: false, error: { code: "NETWORK", message: errText || "gh api failed." } };
    }

    try {
      return { ok: true, value: JSON.parse(res.stdout) as unknown };
    } catch {
      return { ok: false, error: { code: "BAD_RESPONSE", message: "Invalid JSON from gh api." } };
    }
  }

  async getViewer(): Promise<Result<GhAccount, GitHubClientError>> {
    return parseOrBad(await this.runGhApi(["user"]), (v) => parseAccountPayload(v, "ghcli"), "gh api user");
  }

  async getViewerEmails(): Promise<Result<readonly GhEmail[], GitHubClientError>> {
    return parseOrBad(await this.runGhApi(["user/emails"]), parseEmailsPayload, "gh api user/emails");
  }

  async getRepo(owner: string, name: string): Promise<Result<GhRepoFacts, GitHubClientError>> {
    if (!REPO_SEGMENT_RE.test(owner) || !REPO_SEGMENT_RE.test(name)) {
      return badResp("Invalid repository owner or name.");
    }
    return parseOrBad(
      await this.runGhApi([`repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`]),
      (v) => parseRepoPayload(v, owner, name),
      "gh api repos",
    );
  }

  async getContributionCalendar(
    login: string,
    fromIso: string,
    toIso: string,
  ): Promise<Result<GhCalendar, GitHubClientError>> {
    if (!LOGIN_RE.test(login)) {
      return badResp("Invalid GitHub login.");
    }
    return parseOrBad(
      await this.runGhApi(["graphql", "-f", `query=${CALENDAR_QUERY}`, "-F", `login=${login}`, "-F", `from=${fromIso}`, "-F", `to=${toIso}`]),
      parseCalendarPayload,
      "gh api graphql",
    );
  }
}
