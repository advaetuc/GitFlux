import type { DayClass, LocalDay, Streaks, UtcDay } from "./types";
import { addDays, dayDiff, utcDayOf } from "./utcDay";

export interface LocalCommitSample {
  readonly sha: string;
  readonly epochSeconds: number;
  readonly repoKey: string;
  readonly state: "counted" | "pending";
}

export interface ActivityWindow {
  readonly start: UtcDay;
  readonly end: UtcDay;
}

export type OccupiedPolicy = "both" | "github" | "local";

/**
 * Aggregates local commits into UTC-day buckets, deduplicated by commit SHA across repos.
 * When the same SHA appears as both `counted` and `pending`, `counted` wins.
 */
export function buildLocalDays(
  commits: readonly LocalCommitSample[],
  window: ActivityWindow,
): Map<UtcDay, LocalDay> {
  const deduped = new Map<string, LocalCommitSample>();
  for (const commit of commits) {
    const existing = deduped.get(commit.sha);
    if (!existing) {
      deduped.set(commit.sha, commit);
    } else if (existing.state === "pending" && commit.state === "counted") {
      deduped.set(commit.sha, commit);
    }
  }

  const buckets = new Map<
    UtcDay,
    {
      counted: number;
      pending: number;
      byRepo: Record<string, { counted: number; pending: number }>;
    }
  >();

  for (const commit of deduped.values()) {
    const day = utcDayOf(commit.epochSeconds);
    if (day < window.start || day > window.end) {
      continue;
    }

    let bucket = buckets.get(day);
    if (!bucket) {
      bucket = { counted: 0, pending: 0, byRepo: {} };
      buckets.set(day, bucket);
    }

    let repoEntry = bucket.byRepo[commit.repoKey];
    if (!repoEntry) {
      repoEntry = { counted: 0, pending: 0 };
      bucket.byRepo[commit.repoKey] = repoEntry;
    }

    if (commit.state === "counted") {
      bucket.counted++;
      repoEntry.counted++;
    } else {
      bucket.pending++;
      repoEntry.pending++;
    }
  }

  const result = new Map<UtcDay, LocalDay>();
  for (const [day, bucket] of buckets.entries()) {
    result.set(day, {
      day,
      counted: bucket.counted,
      pending: bucket.pending,
      total: bucket.counted + bucket.pending,
      byRepo: bucket.byRepo,
    });
  }
  return result;
}

/**
 * Merges local activity and GitHub calendar counts into a per-day `DayClass` map up to `today`.
 */
export function mergeSources(
  local: ReadonlyMap<UtcDay, LocalDay>,
  github: ReadonlyMap<UtcDay, number>,
  today: UtcDay,
): Map<UtcDay, DayClass> {
  const allDays = new Set<UtcDay>();
  for (const day of local.keys()) {
    if (day <= today) allDays.add(day);
  }
  for (const day of github.keys()) {
    if (day <= today) allDays.add(day);
  }

  const merged = new Map<UtcDay, DayClass>();
  for (const day of allDays) {
    const loc = local.get(day);
    const counted = loc?.counted ?? 0;
    const pending = loc?.pending ?? 0;
    const gh = github.get(day) ?? 0;

    if (gh > 0 && (counted > 0 || pending > 0)) {
      merged.set(day, "BOTH");
    } else if (gh > 0) {
      merged.set(day, "GITHUB_ONLY");
    } else if (counted > 0) {
      merged.set(day, "LOCAL_COUNTED_ONLY");
    } else if (pending > 0) {
      merged.set(day, "LOCAL_PENDING_ONLY");
    } else {
      merged.set(day, "NONE");
    }
  }

  return merged;
}

/**
 * Computes current and longest streaks from active UTC days.
 * Applies D-5 UTC grace: if `today` is empty, current streak counts back from yesterday.
 */
export function computeStreaks(activeDays: ReadonlySet<UtcDay>, today: UtcDay): Streaks {
  const sorted = Array.from(activeDays)
    .filter((d) => d <= today)
    .sort();

  let current = 0;
  let cursor: UtcDay | undefined = activeDays.has(today)
    ? today
    : activeDays.has(addDays(today, -1))
      ? addDays(today, -1)
      : undefined;

  while (cursor !== undefined && activeDays.has(cursor)) {
    current++;
    cursor = addDays(cursor, -1);
  }

  let longest = 0;
  let longestEnd: UtcDay | undefined;
  let run = 0;
  let prev: UtcDay | undefined;

  for (const day of sorted) {
    if (prev !== undefined && dayDiff(day, prev) === 1) {
      run++;
    } else {
      run = 1;
    }
    if (run >= longest) {
      longest = run;
      longestEnd = day;
    }
    prev = day;
  }

  return longestEnd !== undefined
    ? { current, longest, longestEnd, activeDays: sorted.length }
    : { current, longest, activeDays: sorted.length };
}

/**
 * Returns the set of UTC days considered occupied under `policy` (D-7).
 */
export function occupiedDays(
  sources: ReadonlyMap<UtcDay, DayClass>,
  policy: OccupiedPolicy,
): ReadonlySet<UtcDay> {
  const occupied = new Set<UtcDay>();
  for (const [day, cls] of sources.entries()) {
    if (policy === "both") {
      if (cls !== "NONE") occupied.add(day);
    } else if (policy === "github") {
      if (cls === "BOTH" || cls === "GITHUB_ONLY") occupied.add(day);
    } else {
      if (cls === "BOTH" || cls === "LOCAL_COUNTED_ONLY" || cls === "LOCAL_PENDING_ONLY") {
        occupied.add(day);
      }
    }
  }
  return occupied;
}

/**
 * Escapes POSIX Basic Regular Expression (BRE) metacharacters `. [ ] * ^ $ \`
 * for safe use in `git log --author=<pattern>`.
 */
export function escapeBre(email: string): string {
  return email.replace(/[.\[\]*^$\\]/g, "\\$&");
}
