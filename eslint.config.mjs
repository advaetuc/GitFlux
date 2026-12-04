// @ts-check
import tseslint from "typescript-eslint";
import { builtinModules } from "node:module";

const bareBuiltins = builtinModules.filter((m) => !m.startsWith("_") && m !== "child_process");
const nodePrefixed = bareBuiltins.map((m) => `node:${m}`);
const bareBuiltinPaths = bareBuiltins.map((m) => ({
  name: m,
  message: "core must not import Node built-ins.",
}));

const childProcessPaths = [
  { name: "child_process", message: "child_process may only be imported in runner.ts." },
  { name: "node:child_process", message: "child_process may only be imported in runner.ts." },
];
const childProcessPatterns = [
  {
    group: ["child_process", "node:child_process", "child_process/**", "node:child_process/**"],
    message: "child_process may only be imported in runner.ts.",
  },
];

const httpPaths = [
  { name: "http", message: "HTTP modules may only be imported in githubClient.ts." },
  { name: "https", message: "HTTP modules may only be imported in githubClient.ts." },
  { name: "node:http", message: "HTTP modules may only be imported in githubClient.ts." },
  { name: "node:https", message: "HTTP modules may only be imported in githubClient.ts." },
];
const httpPatterns = [
  {
    group: ["http", "https", "node:http", "node:https", "http/**", "https/**", "node:http/**", "node:https/**"],
    message: "HTTP modules may only be imported in githubClient.ts.",
  },
];

const banSendText = {
  selector: "CallExpression[callee.property.name='sendText']",
  message: "sendText may only be called in terminal.ts.",
};
const banAuth = {
  selector: "MemberExpression[object.name='vscode'][property.name='authentication']",
  message: "vscode.authentication may only be used in githubAuth.ts.",
};
const banSecrets = {
  selector: "MemberExpression[property.name='secrets']",
  message: "ExtensionContext.secrets may only be used in githubAuth.ts.",
};
const banDirWalk = [
  {
    selector: "CallExpression[callee.name=/^(readdir|readdirSync|opendir|lstat)$/]",
    message: "Directory walking (readdir/opendir/lstat) in host is restricted to repoSet.ts.",
  },
  {
    selector: "CallExpression[callee.property.name=/^(readdir|readdirSync|opendir|lstat)$/]",
    message: "Directory walking (readdir/opendir/lstat) in host is restricted to repoSet.ts.",
  },
  {
    selector: "ImportSpecifier[imported.name=/^(readdir|readdirSync|opendir|lstat)$/]",
    message: "Directory walking (readdir/opendir/lstat) in host is restricted to repoSet.ts.",
  },
];

const banFetchGlobal = { name: "fetch", message: "fetch may only be used in githubClient.ts." };

export default tseslint.config(
  {
    ignores: ["node_modules/**", "dist/**", "out/**", "*.mjs", "docs/**"],
  },

  // Base TypeScript config for all source and test files
  ...tseslint.configs.strictTypeChecked.map((cfg) => ({
    ...cfg,
    files: ["src/**/*.ts", "src/**/*.tsx", "test/**/*.ts"],
  })),
  {
    files: ["src/**/*.ts", "src/**/*.tsx", "test/**/*.ts"],
    languageOptions: {
      parserOptions: {
        project: ["tsconfig.json", "tsconfig.webview.json", "tsconfig.integration.json"],
        tsconfigRootDir: import.meta.dirname,
        disallowAutomaticSingleRunInference: true,
      },
    },
  },

  // ── test/**: ban sendText ──
  {
    files: ["test/**/*.ts"],
    rules: {
      "no-restricted-syntax": ["error", banSendText],
    },
  },

  // ── src/host/** and src/shared/** (excluding special gateway files) ──
  {
    files: ["src/host/**/*.ts", "src/shared/**/*.ts"],
    ignores: [
      "src/host/runner.ts",
      "src/host/terminal.ts",
      "src/host/githubClient.ts",
      "src/host/githubAuth.ts",
      "src/host/repoSet.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [...childProcessPaths, ...httpPaths],
          patterns: [...childProcessPatterns, ...httpPatterns],
        },
      ],
      "no-restricted-globals": ["error", banFetchGlobal],
      "no-restricted-syntax": ["error", banSendText, banAuth, banSecrets, ...banDirWalk],
    },
  },

  // ── src/host/runner.ts: allows child_process ──
  {
    files: ["src/host/runner.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: httpPaths,
          patterns: httpPatterns,
        },
      ],
      "no-restricted-globals": ["error", banFetchGlobal],
      "no-restricted-syntax": ["error", banSendText, banAuth, banSecrets, ...banDirWalk],
    },
  },

  // ── src/host/terminal.ts: allows sendText ──
  {
    files: ["src/host/terminal.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [...childProcessPaths, ...httpPaths],
          patterns: [...childProcessPatterns, ...httpPatterns],
        },
      ],
      "no-restricted-globals": ["error", banFetchGlobal],
      "no-restricted-syntax": ["error", banAuth, banSecrets, ...banDirWalk],
    },
  },

  // ── src/host/githubClient.ts: allows fetch and http/https ──
  {
    files: ["src/host/githubClient.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: childProcessPaths,
          patterns: childProcessPatterns,
        },
      ],
      "no-restricted-syntax": ["error", banSendText, banAuth, banSecrets, ...banDirWalk],
    },
  },

  // ── src/host/githubAuth.ts: allows vscode.authentication and .secrets ──
  {
    files: ["src/host/githubAuth.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [...childProcessPaths, ...httpPaths],
          patterns: [...childProcessPatterns, ...httpPatterns],
        },
      ],
      "no-restricted-globals": ["error", banFetchGlobal],
      "no-restricted-syntax": ["error", banSendText, ...banDirWalk],
    },
  },

  // ── src/host/repoSet.ts: allows readdir/readdirSync/opendir/lstat ──
  {
    files: ["src/host/repoSet.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [...childProcessPaths, ...httpPaths],
          patterns: [...childProcessPatterns, ...httpPatterns],
        },
      ],
      "no-restricted-globals": ["error", banFetchGlobal],
      "no-restricted-syntax": ["error", banSendText, banAuth, banSecrets],
    },
  },

  // ── src/core/** ── PURE: no vscode, no node:*, no DOM globals, no imports outside src/core ──
  {
    files: ["src/core/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "vscode", message: "core must not import vscode." },
            ...childProcessPaths,
            ...bareBuiltinPaths,
          ],
          patterns: [
            { group: ["vscode", "vscode/**"], message: "core must not import vscode." },
            ...childProcessPatterns,
            { group: ["node:*", ...nodePrefixed], message: "core must not import Node built-ins." },
            { group: ["../*", "../**"], message: "core must not import paths outside src/core." },
          ],
        },
      ],
      "no-restricted-globals": [
        "error",
        { name: "process", message: "core must not access process." },
        { name: "Buffer", message: "core must not access Buffer." },
        { name: "window", message: "core must not access window." },
        { name: "document", message: "core must not access document." },
        { name: "navigator", message: "core must not access navigator." },
        { name: "setTimeout", message: "core must not access setTimeout." },
        { name: "setInterval", message: "core must not access setInterval." },
        { name: "fetch", message: "core must not access fetch." },
      ],
      "no-restricted-syntax": ["error", banSendText, banAuth, banSecrets],
    },
  },

  // ── src/webview/** ── allow only preact, codicons, core, shared, webview ──
  {
    files: ["src/webview/**/*.ts", "src/webview/**/*.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "vscode", message: "webview must not import vscode." },
            ...childProcessPaths,
            ...bareBuiltinPaths,
          ],
          patterns: [
            { group: ["vscode", "vscode/**"], message: "webview must not import vscode." },
            ...childProcessPatterns,
            { group: ["node:*", ...nodePrefixed], message: "webview must not import Node built-ins." },
            { group: ["../host/**", "**/host/**"], message: "webview must not import host." },
          ],
        },
      ],
      "no-restricted-globals": ["error", banFetchGlobal],
      "no-restricted-syntax": [
        "error",
        banSendText,
        banAuth,
        banSecrets,
        { selector: "AssignmentExpression[left.property.name='innerHTML']", message: "innerHTML is banned in webview." },
        { selector: "AssignmentExpression[left.property.name='outerHTML']", message: "outerHTML is banned in webview." },
        { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: "dangerouslySetInnerHTML is banned." },
        { selector: "CallExpression[callee.name='eval']", message: "eval is banned." },
        { selector: "NewExpression[callee.name='Function']", message: "new Function is banned." },
        { selector: "JSXAttribute[name.name='style']", message: "Inline style attributes are banned; use CSS classes." },
      ],
    },
  },
);
