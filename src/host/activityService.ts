import type {
  ActivityData,
  ActivityDayEntry,
  ActivityRepo,
  GhRepoFacts,
  UtcDay,
} from "../core/types";
import { buildLocalDays, computeStreaks, mergeSources } from "../core/activityIndex";
import { addDays, parseUtcDay, utcDayOf, weekdayUtc } from "../core/utcDay";
import { scanReposActivity } from "./activityScanner";
import type { GitHubAuthService, ProviderSetting } from "./githubAuth";
import {
  GhCliGitHubClient,
  HttpGitHubClient,
  redactSecrets,
  type GitHubClient,
} from "./githubClient";
import { readEffectiveCommitIdentity } from "./identityService";
import { discoverRepos } from "./repoSet";
import type { StateStore } from "./stateStore";

const ELIGIBILITY_CACHE_TTL_MS = 10 * 60 * 1000;
const ELIGIBILITY_CAP = 50;
const ELIGIBILITY_CONCURRENCY = 2;

const eligibilityCache = new Map<string, { facts: GhRepoFacts; expiresAt: number }>();

export function clearEligibilityCache(): void {
  eligibilityCache.clear();
}

export interface BuildActivityDataOptions {
  readonly gitPath?: string;
  readonly workspaceRoots: readonly string[];
  readonly scanRoots: readonly string[];
  readonly pinnedRoots: readonly string[];
  readonly scanMaxDepth?: number;
  readonly extraEmails: readonly string[];
  readonly providerSetting: ProviderSetting;
  readonly authService: GitHubAuthService;
  readonly stateStore: StateStore;
  readonly globalStoragePath: string;
  readonly nowEpochSeconds?: number;
  readonly baseUrlOverride?: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: (completed: number, total: number, repoName: string) => void;
}

export function computeGridWindowStart(today: UtcDay): UtcDay {
  // 53x7 Sunday-first grid: today's week Sunday minus 52 weeks
  const wd = weekdayUtc(today);
  const currentWeekSunday = addDays(today, -wd);
  return addDays(currentWeekSunday, -52 * 7);
}

async function resolveActiveClient(
  providerSetting: ProviderSetting,
  authService: GitHubAuthService,
  globalStoragePath: string,
  baseUrlOverride?: string,
): Promise<GitHubClient | undefined> {
  const auth = await authService.resolveSilent(providerSetting);
  if (auth.provider === "vscode" || auth.provider === "pat") {
    return new HttpGitHubClient({
      token: auth.token,
      provider: auth.provider,
      ...(baseUrlOverride ? { baseUrl: baseUrlOverride } : {}),
    });
  }
  if (auth.provider === "ghcli") {
    return new GhCliGitHubClient(globalStoragePath);
  }
  return undefined;
}

export async function buildActivityData(
  options: BuildActivityDataOptions,
): Promise<ActivityData> {
  const gitPath = options.gitPath ?? "git";
  const nowEpoch = options.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  const today = utcDayOf(nowEpoch);
  const windowStart = computeGridWindowStart(today);

  const trustedSet = new Set<string>(options.stateStore.getTrustedRepos());
  const repos = await discoverRepos({
    workspaceRoots: options.workspaceRoots,
    scanRoots: options.scanRoots,
    pinnedRoots: options.pinnedRoots,
    ...(options.scanMaxDepth !== undefined ? { scanMaxDepth: options.scanMaxDepth } : {}),
    gitPath,
    ...(options.signal ? { signal: options.signal } : {}),
    trustedRepos: trustedSet,
  });

  const emailSet = new Set<string>();
  for (const extra of options.extraEmails) {
    const clean = extra.trim().toLowerCase();
    if (clean) emailSet.add(clean);
  }

  for (const r of repos) {
    if (r.status !== "ready") continue;
    const id = await readEffectiveCommitIdentity(gitPath, r.rootPath);
    if (id.email.trim()) {
      emailSet.add(id.email.trim().toLowerCase());
    }
  }

  const githubMap = new Map<UtcDay, number>();
  let githubAvailable = false;
  let githubLogin: string | undefined;
  let githubError: string | undefined;

  const client = await resolveActiveClient(
    options.providerSetting,
    options.authService,
    options.globalStoragePath,
    options.baseUrlOverride,
  );

  if (client) {
    const viewerRes = await client.getViewer();
    if (viewerRes.ok) {
      githubLogin = viewerRes.value.login;
      emailSet.add(`${String(viewerRes.value.id)}+${viewerRes.value.login.toLowerCase()}@users.noreply.github.com`);
      emailSet.add(`${viewerRes.value.login.toLowerCase()}@users.noreply.github.com`);

      const emailsRes = await client.getViewerEmails();
      if (emailsRes.ok) {
        for (const e of emailsRes.value) {
          if (e.verified) {
            emailSet.add(e.email.trim().toLowerCase());
          }
        }
      }

      const maxCalFrom = addDays(today, -364);
      const calFrom = windowStart < maxCalFrom ? maxCalFrom : windowStart;
      const calRes = await client.getContributionCalendar(
        viewerRes.value.login,
        `${calFrom}T00:00:00Z`,
        `${today}T23:59:59Z`,
      );
      if (calRes.ok) {
        githubAvailable = true;
        for (const [dayStr, count] of Object.entries(calRes.value.days)) {
          const parsed = parseUtcDay(dayStr);
          if (parsed.ok) {
            githubMap.set(parsed.value, count);
          }
        }
      } else {
        githubError = redactSecrets(calRes.error.message);
      }
    } else {
      githubError = redactSecrets(viewerRes.error.message);
    }
  }

  const authorEmails = Array.from(emailSet).sort();
  const scanRes = await scanReposActivity({
    repos,
    authorEmails,
    windowStart,
    today,
    gitPath,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
  });

  const localDays = buildLocalDays(scanRes.commits, { start: windowStart, end: today });
  const merged = mergeSources(localDays, githubMap, today);

  const activeDays = new Set<UtcDay>();
  const days: ActivityDayEntry[] = [];
  for (const [day, dayClass] of merged.entries()) {
    if (dayClass !== "NONE") {
      activeDays.add(day);
    }
    const loc = localDays.get(day);
    days.push({
      day,
      counted: loc?.counted ?? 0,
      pending: loc?.pending ?? 0,
      github: githubMap.get(day) ?? 0,
      dayClass,
      byRepo: loc?.byRepo ?? {},
    });
  }
  days.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));

  const streaks = computeStreaks(activeDays, today);
  const activityRepos: ActivityRepo[] = scanRes.repoSummaries.map((s) => ({
    repoKey: s.repoKey,
    name: s.name,
    rootPath: s.rootPath,
    origin: s.origin,
    counted: s.counted,
    pending: s.pending,
    ...(s.remote !== undefined ? { remote: s.remote } : {}),
    hints: s.hints,
    ...(s.skipReason !== undefined ? { skipReason: s.skipReason } : {}),
  }));

  return {
    windowStart,
    today,
    authorEmails,
    repos: activityRepos,
    days,
    streaks,
    githubAvailable,
    ...(githubLogin !== undefined ? { githubLogin } : {}),
    ...(githubError !== undefined ? { githubError } : {}),
  };
}

export async function checkReposEligibility(options: {
  readonly repos: readonly ActivityRepo[];
  readonly providerSetting: ProviderSetting;
  readonly authService: GitHubAuthService;
  readonly globalStoragePath: string;
  readonly baseUrlOverride?: string;
}): Promise<readonly ActivityRepo[]> {
  const client = await resolveActiveClient(
    options.providerSetting,
    options.authService,
    options.globalStoragePath,
    options.baseUrlOverride,
  );
  if (!client) {
    return options.repos;
  }

  const targets = options.repos.filter((r) => r.remote !== undefined).slice(0, ELIGIBILITY_CAP);
  const factsByKey = new Map<string, GhRepoFacts>();
  let nextIdx = 0;

  async function worker(): Promise<void> {
    while (nextIdx < targets.length) {
      const repo = targets[nextIdx++];
      if (!repo?.remote || !client) continue;
      const slug = `${repo.remote.owner}/${repo.remote.name}`;
      const cached = eligibilityCache.get(slug);
      if (cached && Date.now() < cached.expiresAt) {
        factsByKey.set(repo.repoKey, cached.facts);
        continue;
      }
      const res = await client.getRepo(repo.remote.owner, repo.remote.name);
      if (res.ok) {
        eligibilityCache.set(slug, {
          facts: res.value,
          expiresAt: Date.now() + ELIGIBILITY_CACHE_TTL_MS,
        });
        factsByKey.set(repo.repoKey, res.value);
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(ELIGIBILITY_CONCURRENCY, Math.max(1, targets.length)) }, () =>
      worker(),
    ),
  );

  return options.repos.map((repo) => {
    const facts = factsByKey.get(repo.repoKey);
    if (!facts) return repo;
    const hintSet = new Set<string>(repo.hints);
    if (facts.isFork) hintSet.add("FORK");
    if (facts.archived) hintSet.add("ARCHIVED");
    if (facts.isPrivate) hintSet.add("PRIVATE");
    return {
      ...repo,
      hints: Array.from(hintSet),
    };
  });
}
