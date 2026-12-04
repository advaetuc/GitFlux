import type {
  BulkCommit,
  BulkItem,
  BulkPlan,
  BulkPlanError,
  BulkPlanInput,
  GitPath,
  Result,
  UtcDay,
} from "./types";
import { pickInstantInUtcDay } from "./instant";
import { normalizeMessage } from "./message";
import { fnv1a32 } from "./planHash";
import { mulberry32 } from "./seededRng";
import { resolveTimestamp } from "./timestamp";
import { addDays, dayDiff, utcDayOf, weekdayUtc } from "./utcDay";

const ALLOWED_TOKENS = ["{file}", "{name}", "{repo}", "{day}"] as const;
const HARD_CAP_COMMITS = 400;

export interface TemplateVars {
  readonly file: string;
  readonly name: string;
  readonly repo: string;
  readonly day: UtcDay;
}

interface Slot {
  readonly day: UtcDay;
  readonly k: number;
}

/**
 * Validates a bulk commit message template.
 * Only `{file}`, `{name}`, `{repo}`, `{day}` placeholders are permitted;
 * any other `{` or `}` or blank template returns `TEMPLATE_INVALID`.
 */
export function validateMessageTemplate(template: string): Result<string, "TEMPLATE_INVALID"> {
  if (template.trim() === "") {
    return { ok: false, error: "TEMPLATE_INVALID" };
  }

  let i = 0;
  while (i < template.length) {
    const ch = template[i];
    if (ch === "{") {
      const matched = ALLOWED_TOKENS.find((tok) => template.startsWith(tok, i));
      if (!matched) {
        return { ok: false, error: "TEMPLATE_INVALID" };
      }
      i += matched.length;
    } else if (ch === "}") {
      return { ok: false, error: "TEMPLATE_INVALID" };
    } else {
      i++;
    }
  }

  return { ok: true, value: template };
}

/**
 * Renders a validated message template with the provided variables.
 */
export function renderMessageTemplate(
  template: string,
  vars: TemplateVars,
): Result<string, "TEMPLATE_INVALID"> {
  const valid = validateMessageTemplate(template);
  if (!valid.ok) {
    return valid;
  }

  const rendered = template
    .replaceAll("{file}", vars.file)
    .replaceAll("{name}", vars.name)
    .replaceAll("{repo}", vars.repo)
    .replaceAll("{day}", vars.day);

  return { ok: true, value: rendered };
}

function basenameOf(posixPath: string): string {
  const idx = posixPath.lastIndexOf("/");
  return idx >= 0 ? posixPath.slice(idx + 1) : posixPath;
}

function clampDay(day: UtcDay, minDay: UtcDay, maxDay: UtcDay): UtcDay {
  if (day < minDay) return minDay;
  if (day > maxDay) return maxDay;
  return day;
}

function assignSlots(
  items: readonly BulkItem[],
  slots: readonly Slot[],
  strategy: BulkPlanInput["strategy"],
  today: UtcDay,
  minDay: UtcDay,
): readonly Slot[] {
  if (strategy === "newest-first") {
    return slots.slice(0, items.length);
  }

  const used = new Array<boolean>(slots.length).fill(false);
  const assigned: Slot[] = [];

  for (const item of items) {
    const rawPreferred =
      item.mtimeEpochSeconds !== undefined ? utcDayOf(item.mtimeEpochSeconds) : today;
    const preferred = clampDay(rawPreferred, minDay, today);

    let bestIdx = -1;
    let bestDist = Infinity;
    let bestDay = "" as UtcDay;
    let bestK = Infinity;

    for (let idx = 0; idx < slots.length; idx++) {
      if (used[idx]) continue;
      const slot = slots[idx];
      if (!slot) continue;
      const dist = Math.abs(dayDiff(slot.day, preferred));
      const isBetter =
        dist < bestDist ||
        (dist === bestDist && slot.day > bestDay) ||
        (dist === bestDist && slot.day === bestDay && slot.k < bestK);

      if (isBetter) {
        bestIdx = idx;
        bestDist = dist;
        bestDay = slot.day;
        bestK = slot.k;
      }
    }

    used[bestIdx] = true;
    const chosen = slots[bestIdx];
    if (chosen) {
      assigned.push(chosen);
    }
  }

  return assigned;
}

/**
 * Deterministic multi-repo bulk commit planner (Backlog Spread).
 */
export function planBulk(input: BulkPlanInput): Result<BulkPlan, BulkPlanError> {
  if (input.items.length === 0) {
    return {
      ok: false,
      error: { code: "EMPTY_ITEMS", message: "No files selected for bulk planning." },
    };
  }

  if (
    !Number.isInteger(input.lookbackDays) ||
    input.lookbackDays < 1 ||
    !Number.isInteger(input.maxPerDay) ||
    input.maxPerDay < 1 ||
    input.maxPerDay > 3 ||
    !Number.isInteger(input.maxCommits) ||
    input.maxCommits < 1 ||
    input.maxCommits > HARD_CAP_COMMITS
  ) {
    return {
      ok: false,
      error: { code: "INVALID_CONFIG", message: "Invalid bulk planning configuration." },
    };
  }

  if (input.items.length > input.maxCommits) {
    return {
      ok: false,
      error: {
        code: "TOO_MANY_COMMITS",
        message: `Selected ${String(input.items.length)} items, exceeding limit of ${String(input.maxCommits)}.`,
      },
    };
  }

  const templateCheck = validateMessageTemplate(input.messageTemplate);
  if (!templateCheck.ok) {
    return {
      ok: false,
      error: { code: "TEMPLATE_INVALID", message: "Invalid commit message template." },
    };
  }

  const freeDays: UtcDay[] = [];
  for (let delta = 0; delta < input.lookbackDays; delta++) {
    const day = addDays(input.today, -delta);
    if (input.occupied.has(day)) {
      continue;
    }
    if (input.skipWeekends) {
      const wd = weekdayUtc(day);
      if (wd === 0 || wd === 6) {
        continue;
      }
    }
    freeDays.push(day);
  }

  const slots: Slot[] = [];
  for (let k = 1; k <= input.maxPerDay; k++) {
    for (const day of freeDays) {
      slots.push({ day, k });
    }
  }

  if (slots.length < input.items.length) {
    return {
      ok: false,
      error: {
        code: "INSUFFICIENT_SLOTS",
        message: `Need ${String(input.items.length)} slots but only ${String(slots.length)} available.`,
      },
    };
  }

  const minDay = addDays(input.today, -(input.lookbackDays - 1));
  const assignedSlots = assignSlots(input.items, slots, input.strategy, input.today, minDay);

  const rng = mulberry32(input.seed);
  const unsortedCommits: BulkCommit[] = [];
  const usedDaySet = new Set<UtcDay>();

  for (let i = 0; i < input.items.length; i++) {
    const item = input.items[i];
    const slot = assignedSlots[i];
    if (!item || !slot) continue;

    const instant = pickInstantInUtcDay(slot.day, input.offsetMinutes, input.window, rng);
    if (!instant.ok) {
      return {
        ok: false,
        error: {
          code: "NO_OVERLAP",
          message: "Working-hours window has no overlap with the UTC day.",
        },
      };
    }

    const ts = resolveTimestamp(instant.value.local, input.offsetMinutes);
    if (!ts.ok) {
      return {
        ok: false,
        error: {
          code: "INVALID_CONFIG",
          message: `Timestamp resolution failed: ${ts.error}`,
        },
      };
    }

    const rendered = input.messageTemplate
      .replaceAll("{file}", item.path)
      .replaceAll("{name}", basenameOf(item.path))
      .replaceAll("{repo}", item.repoName)
      .replaceAll("{day}", slot.day);

    const msgRes = normalizeMessage(rendered, "");
    if (!msgRes.ok) {
      return {
        ok: false,
        error: {
          code: "MESSAGE_REJECTED",
          message: `Rendered message rejected: ${msgRes.error}`,
        },
      };
    }

    const paths: readonly GitPath[] = item.oldPath ? [item.oldPath, item.path] : [item.path];
    const untrackedPaths: readonly GitPath[] = item.untracked ? [item.path] : [];

    usedDaySet.add(slot.day);
    unsortedCommits.push({
      repoKey: item.repoKey,
      repoRoot: item.repoRoot,
      paths,
      untrackedPaths,
      day: slot.day,
      timestamp: ts.value,
      message: msgRes.value,
      itemIndex: i,
    });
  }

  const repoRank = new Map<string, number>();
  input.repoOrder.forEach((key, idx) => {
    repoRank.set(key, idx);
  });

  const commits = [...unsortedCommits].sort((a, b) => {
    const ra = repoRank.get(a.repoKey) ?? Number.MAX_SAFE_INTEGER;
    const rb = repoRank.get(b.repoKey) ?? Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    if (a.timestamp.epochSeconds !== b.timestamp.epochSeconds) {
      return a.timestamp.epochSeconds - b.timestamp.epochSeconds;
    }
    return a.itemIndex - b.itemIndex;
  });

  const canonical = JSON.stringify({
    seed: input.seed,
    strategy: input.strategy,
    offsetMinutes: input.offsetMinutes,
    commits: commits.map((c) => ({
      repoKey: c.repoKey,
      paths: c.paths,
      iso: c.timestamp.iso,
      paragraphs: c.message.paragraphs,
    })),
  });

  return {
    ok: true,
    value: {
      commits,
      planHash: fnv1a32(canonical),
      seed: input.seed,
      strategy: input.strategy,
      totalCommits: commits.length,
      usedDays: usedDaySet.size,
    },
  };
}
