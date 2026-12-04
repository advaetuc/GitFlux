import type { WebviewToHost, CommitDraft, BulkDraft } from "../shared/protocol";
import type { LocalDateTime, ShellSetting } from "../core/types";
import { parseUtcDay } from "../core/utcDay";

const ALLOWED_TABS = new Set<string>(["commit", "bulk", "identity", "activity"]);
const ALLOWED_PROVIDERS = new Set<string>(["auto", "vscode", "ghcli", "pat", "off"]);
const ALLOWED_STRATEGIES = new Set<string>(["newest-first", "mtime-nearest"]);
const ALLOWED_GAP_SOURCES = new Set<string>(["both", "github", "local"]);
const CLAIMED_LOGIN_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const ALLOWED_SHELLS: readonly ShellSetting[] = [
  "auto",
  "bash",
  "zsh",
  "sh",
  "fish",
  "pwsh",
  "powershell",
  "cmd",
];

function isInteger(val: unknown): val is number {
  return typeof val === "number" && Number.isInteger(val) && Number.isFinite(val);
}

function isStringWithMax(val: unknown, maxLen: number): val is string {
  return typeof val === "string" && val.length <= maxLen;
}

function isLocalDateTime(val: unknown): val is LocalDateTime {
  if (!val || typeof val !== "object") return false;
  const o = val as Record<string, unknown>;
  return (
    isInteger(o["year"]) &&
    isInteger(o["month"]) &&
    isInteger(o["day"]) &&
    isInteger(o["hour"]) &&
    isInteger(o["minute"]) &&
    isInteger(o["second"])
  );
}

function isCommitDraft(val: unknown): val is CommitDraft {
  if (!val || typeof val !== "object") return false;
  const o = val as Record<string, unknown>;

  // repoId: string <= 255
  if (!isStringWithMax(o["repoId"], 255)) return false;

  // revision: finite integer
  if (!isInteger(o["revision"])) return false;

  // paths: Array <= 20000, each string <= 4096
  const paths = o["paths"];
  if (!Array.isArray(paths) || paths.length > 20000) return false;
  for (const p of paths) {
    if (!isStringWithMax(p, 4096)) return false;
  }

  // message: subject <= 500, body <= 8192
  const msg = o["message"];
  if (!msg || typeof msg !== "object") return false;
  const m = msg as Record<string, unknown>;
  if (!isStringWithMax(m["subject"], 500)) return false;
  if (!isStringWithMax(m["body"], 8192)) return false;

  // when: local (LocalDateTime), offsetMinutes (finite integer)
  const when = o["when"];
  if (!when || typeof when !== "object") return false;
  const w = when as Record<string, unknown>;
  if (!isInteger(w["offsetMinutes"])) return false;
  if (!isLocalDateTime(w["local"])) return false;

  // push: enabled (boolean), remote (string <= 255)
  const push = o["push"];
  if (!push || typeof push !== "object") return false;
  const p = push as Record<string, unknown>;
  if (typeof p["enabled"] !== "boolean") return false;
  if (!isStringWithMax(p["remote"], 255)) return false;

  // shell: in allowed enum
  const shell = o["shell"];
  if (typeof shell !== "string" || !ALLOWED_SHELLS.includes(shell as ShellSetting)) {
    return false;
  }

  return true;
}

function isBulkDraft(val: unknown): val is BulkDraft {
  if (!val || typeof val !== "object") return false;
  const o = val as Record<string, unknown>;

  const selections = o["selections"];
  if (!Array.isArray(selections) || selections.length > 50) return false;
  for (const sel of selections) {
    if (!sel || typeof sel !== "object") return false;
    const s = sel as Record<string, unknown>;
    if (!isStringWithMax(s["repoKey"], 4096) || !Array.isArray(s["paths"]) || s["paths"].length > 1000) {
      return false;
    }
    for (const p of s["paths"]) {
      if (!isStringWithMax(p, 4096)) return false;
    }
  }

  if (!isInteger(o["lookbackDays"]) || o["lookbackDays"] < 1 || o["lookbackDays"] > 366) return false;
  if (!isInteger(o["maxPerDay"]) || o["maxPerDay"] < 1 || o["maxPerDay"] > 3) return false;
  if (typeof o["skipWeekends"] !== "boolean") return false;
  if (typeof o["strategy"] !== "string" || !ALLOWED_STRATEGIES.has(o["strategy"])) return false;
  if (typeof o["gapSource"] !== "string" || !ALLOWED_GAP_SOURCES.has(o["gapSource"])) return false;
  if (!isStringWithMax(o["messageTemplate"], 200)) return false;
  if (o["offsetMode"] !== "local" && o["offsetMode"] !== "fixed") return false;
  if (!isInteger(o["fixedOffsetMinutes"]) || o["fixedOffsetMinutes"] < -720 || o["fixedOffsetMinutes"] > 840) {
    return false;
  }

  const byDay = o["offsetMinutesByUtcDay"];
  if (!byDay || typeof byDay !== "object" || Array.isArray(byDay)) return false;
  const entries = Object.entries(byDay as Record<string, unknown>);
  if (entries.length > 366) return false;
  for (const [dayKey, off] of entries) {
    if (!parseUtcDay(dayKey).ok) return false;
    if (!isInteger(off) || off < -720 || off > 840) return false;
  }

  if (!isInteger(o["seed"]) || o["seed"] < 0 || o["seed"] > 0xffffffff) return false;
  if (typeof o["pushAfter"] !== "boolean") return false;

  return true;
}

/**
 * Strict type-guard validating messages received from the webview (§7.2).
 * Never throws on any input.
 * Enforces size limits and checks all numeric fields are finite integers.
 */
export function isWebviewToHost(raw: unknown): raw is WebviewToHost {
  if (!raw || typeof raw !== "object") {
    return false;
  }

  const msg = raw as Record<string, unknown>;
  if ("token" in msg) {
    return false;
  }
  const type = msg["type"];
  if (typeof type !== "string") {
    return false;
  }

  switch (type) {
    case "ready": {
      return isInteger(msg["protocolVersion"]);
    }
    case "selectRepo": {
      return isStringWithMax(msg["repoId"], 255);
    }
    case "initRepository": {
      return true;
    }
    case "cancel": {
      return isStringWithMax(msg["requestId"], 64);
    }
    case "copy":
    case "sendToTerminal":
    case "run":
    case "amendHead": {
      if (!isStringWithMax(msg["requestId"], 64)) {
        return false;
      }
      return isCommitDraft(msg["draft"]);
    }
    case "tab": {
      return typeof msg["tab"] === "string" && ALLOWED_TABS.has(msg["tab"]);
    }
    case "identity.refresh":
    case "identity.setToken":
    case "identity.clearToken":
    case "identity.publicProbe": {
      return !("token" in msg);
    }
    case "identity.signIn": {
      if ("token" in msg) return false;
      return msg["forceNew"] === undefined || typeof msg["forceNew"] === "boolean";
    }
    case "identity.useProvider": {
      return (
        !("token" in msg) &&
        typeof msg["provider"] === "string" &&
        ALLOWED_PROVIDERS.has(msg["provider"])
      );
    }
    case "identity.confirm": {
      if (typeof msg["confirmed"] !== "boolean") return false;
      const login = msg["claimedLogin"];
      return login === undefined || (typeof login === "string" && CLAIMED_LOGIN_RE.test(login));
    }
    case "activity.refresh":
    case "activity.checkEligibility":
    case "activity.addRepo": {
      return true;
    }
    case "activity.removeRepo": {
      return isStringWithMax(msg["repoKey"], 4096) && msg["repoKey"].length > 0;
    }
    case "bulk.load": {
      return true;
    }
    case "bulk.preview": {
      return isBulkDraft(msg["draft"]);
    }
    case "bulk.run": {
      return (
        isStringWithMax(msg["requestId"], 64) &&
        isStringWithMax(msg["expectedPlanHash"], 16) &&
        isBulkDraft(msg["draft"])
      );
    }
    case "bulk.undo": {
      return isStringWithMax(msg["runId"], 64) && msg["runId"].length > 0;
    }
    case "bulk.cancel": {
      return isStringWithMax(msg["requestId"], 64);
    }
    default:
      return false;
  }
}
