// src/host/ids.ts — AM-07: Single source of IDs derived from EXTENSION_ID

export const EXTENSION_ID = "gitflux";

export const COMMAND_OPEN = `${EXTENSION_ID}.open` as const;
export const COMMAND_OPEN_FOR_SELECTION = `${EXTENSION_ID}.openForSelection` as const;
export const COMMAND_SET_TOKEN = `${EXTENSION_ID}.github.setToken` as const;
export const COMMAND_CLEAR_TOKEN = `${EXTENSION_ID}.github.clearToken` as const;
export const COMMAND_CLEAR_DATA = `${EXTENSION_ID}.clearData` as const;
export const COMMAND_REPOS_ADD = `${EXTENSION_ID}.repos.add` as const;

export const REGISTERED_COMMANDS = [
  COMMAND_OPEN,
  COMMAND_OPEN_FOR_SELECTION,
  COMMAND_SET_TOKEN,
  COMMAND_CLEAR_TOKEN,
  COMMAND_CLEAR_DATA,
  COMMAND_REPOS_ADD,
] as const;

export const VIEW_ID = `${EXTENSION_ID}.panel` as const;

export const CONFIG_SHELL = `${EXTENSION_ID}.shell` as const;
export const CONFIG_WORKING_HOURS_START = `${EXTENSION_ID}.workingHours.start` as const;
export const CONFIG_WORKING_HOURS_END = `${EXTENSION_ID}.workingHours.end` as const;
export const CONFIG_PUSH_DEFAULT_ENABLED = `${EXTENSION_ID}.push.defaultEnabled` as const;
export const CONFIG_TERMINAL_AUTO_RUN = `${EXTENSION_ID}.terminal.autoRun` as const;
export const CONFIG_GITHUB_PROVIDER = `${EXTENSION_ID}.github.provider` as const;
export const CONFIG_IDENTITY_EXTRA_EMAILS = `${EXTENSION_ID}.identity.extraEmails` as const;
export const CONFIG_IDENTITY_REQUIRE_VERIFIED = `${EXTENSION_ID}.identity.requireVerified` as const;
export const CONFIG_REPOS_SCAN_ROOTS = `${EXTENSION_ID}.repos.scanRoots` as const;
export const CONFIG_REPOS_SCAN_MAX_DEPTH = `${EXTENSION_ID}.repos.scanMaxDepth` as const;
export const CONFIG_BULK_MAX_COMMITS = `${EXTENSION_ID}.bulk.maxCommitsPerRun` as const;

export const CONFIG_KEYS = [
  CONFIG_SHELL,
  CONFIG_WORKING_HOURS_START,
  CONFIG_WORKING_HOURS_END,
  CONFIG_PUSH_DEFAULT_ENABLED,
  CONFIG_TERMINAL_AUTO_RUN,
  CONFIG_GITHUB_PROVIDER,
  CONFIG_IDENTITY_EXTRA_EMAILS,
  CONFIG_IDENTITY_REQUIRE_VERIFIED,
  CONFIG_REPOS_SCAN_ROOTS,
  CONFIG_REPOS_SCAN_MAX_DEPTH,
  CONFIG_BULK_MAX_COMMITS,
] as const;

export const OUTPUT_CHANNEL_NAME = "Commit With Custom Date";
