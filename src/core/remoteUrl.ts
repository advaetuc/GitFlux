import type { GitHubRemote } from "./types";

const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

function parseOwnerRepo(rawPath: string): { owner: string; name: string } | undefined {
  let clean = rawPath.replace(/^\/+/, "").replace(/\/+$/, "");
  if (clean.endsWith(".git")) {
    clean = clean.slice(0, -4).replace(/\/+$/, "");
  }
  const parts = clean.split("/");
  if (parts.length !== 2) {
    return undefined;
  }
  const [owner, name] = parts;
  if (!owner || !name) {
    return undefined;
  }
  if (owner === "." || owner === ".." || name === "." || name === "..") {
    return undefined;
  }
  if (!SEGMENT_RE.test(owner) || !SEGMENT_RE.test(name)) {
    return undefined;
  }
  return { owner, name };
}

/**
 * Parses a Git remote URL pointing to `github.com`.
 * Supports `https://github.com/owner/repo(.git)`, `ssh://git@github.com/owner/repo(.git)`,
 * and SCP-style `git@github.com:owner/repo(.git)`.
 * Strips embedded credentials and trailing slashes; returns `undefined` for non-github.com hosts or malformed inputs.
 */
export function parseGitHubRemote(url: string): GitHubRemote | undefined {
  const trimmed = url.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return undefined;
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith("https://") || lower.startsWith("ssh://")) {
    const protocol: "https" | "ssh" = lower.startsWith("https://") ? "https" : "ssh";
    const rest = trimmed.slice(protocol.length + 3);
    const slashIdx = rest.indexOf("/");
    if (slashIdx <= 0) {
      return undefined;
    }
    const authority = rest.slice(0, slashIdx);
    const pathPart = rest.slice(slashIdx + 1);

    // Strip embedded credentials (user[:pass]@host)
    const atIdx = authority.lastIndexOf("@");
    const hostPort = atIdx >= 0 ? authority.slice(atIdx + 1) : authority;
    if (!hostPort) {
      return undefined;
    }
    const colonIdx = hostPort.indexOf(":");
    const host = (colonIdx >= 0 ? hostPort.slice(0, colonIdx) : hostPort).toLowerCase();
    if (colonIdx >= 0) {
      const portStr = hostPort.slice(colonIdx + 1);
      if (!/^\d+$/.test(portStr)) {
        return undefined;
      }
    }
    if (host !== "github.com") {
      return undefined;
    }

    const parsed = parseOwnerRepo(pathPart);
    if (!parsed) {
      return undefined;
    }
    return { owner: parsed.owner, name: parsed.name, protocol };
  }

  // SCP-like syntax: [user@]github.com:owner/repo(.git)
  if (!trimmed.includes("://")) {
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) {
      return undefined;
    }
    const authority = trimmed.slice(0, colonIdx);
    const pathPart = trimmed.slice(colonIdx + 1);
    const atIdx = authority.lastIndexOf("@");
    const host = (atIdx >= 0 ? authority.slice(atIdx + 1) : authority).toLowerCase();
    if (host !== "github.com") {
      return undefined;
    }
    const parsed = parseOwnerRepo(pathPart);
    if (!parsed) {
      return undefined;
    }
    return { owner: parsed.owner, name: parsed.name, protocol: "ssh" };
  }

  return undefined;
}
