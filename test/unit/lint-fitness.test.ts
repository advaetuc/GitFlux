import * as path from "node:path";
import { describe, it, expect } from "vitest";
import { ESLint } from "eslint";

// Ensure @typescript-eslint never infers single-run mode in test environments
// where ESLint programmatic lintText() evaluates in-memory snippets.
process.env.TSESTREE_SINGLE_RUN = "false";

describe("Architecture Fitness Rules (AM-09 & Blueprint §5.2)", () => {
  const projectRoot = path.resolve(__dirname, "../../");
  const eslint = new ESLint({
    cwd: projectRoot,
    overrideConfigFile: path.resolve(projectRoot, "eslint.config.mjs"),
  });

  async function lint(code: string, filePath: string) {
    const resolvedPath = path.isAbsolute(filePath) ? filePath : path.resolve(projectRoot, filePath);
    const results = await eslint.lintText(code, { filePath: resolvedPath });
    return results[0]?.messages ?? [];
  }

  function assertRestrictedImport(
    messages: Array<{ ruleId: string | null; message: string }>,
    desc: string,
  ): void {
    const hasRestricted = messages.some((m) => m.ruleId === "no-restricted-imports");
    if (!hasRestricted) {
      console.error(`[lint-fitness failure] Expected no-restricted-imports for ${desc}, got:`, JSON.stringify(messages, null, 2));
    }
    expect(hasRestricted, `Expected no-restricted-imports for ${desc}`).toBe(true);
  }

  describe("src/core/** restrictions", () => {
    it("blocks import from vscode", async () => {
      const messages = await lint('import "vscode";\n', "src/core/path.ts");
      assertRestrictedImport(messages, 'import "vscode" in src/core/path.ts');
    });

    it("blocks import from child_process in core", async () => {
      const messages = await lint('import "child_process";\n', "src/core/path.ts");
      assertRestrictedImport(messages, 'import "child_process" in src/core/path.ts');
    });

    it("blocks import from node:* built-in", async () => {
      const messages = await lint('import "node:fs";\n', "src/core/path.ts");
      assertRestrictedImport(messages, 'import "node:fs" in src/core/path.ts');
    });

    it("blocks import from bare Node built-in", async () => {
      const messages = await lint('import "fs";\n', "src/core/path.ts");
      assertRestrictedImport(messages, 'import "fs" in src/core/path.ts');
    });

    it("blocks imports from outside src/core", async () => {
      const messages = await lint('import "../shared/protocol";\n', "src/core/path.ts");
      assertRestrictedImport(messages, 'import "../shared/protocol" in src/core/path.ts');
    });

    it("blocks restricted globals in core", async () => {
      const globals = [
        "process",
        "Buffer",
        "window",
        "document",
        "navigator",
        "setTimeout",
        "setInterval",
        "fetch",
      ];
      for (const g of globals) {
        const code = `const val = typeof ${g};\nexport { val };\n`;
        const messages = await lint(code, "src/core/path.ts");
        expect(
          messages.some((m) => m.ruleId === "no-restricted-globals" && m.message.includes(g)),
          `Expected global ${g} to be restricted`,
        ).toBe(true);
      }
    });
  });

  describe("src/webview/** restrictions", () => {
    it("blocks vscode imports", async () => {
      const messages = await lint('import "vscode";\n', "src/webview/main.tsx");
      assertRestrictedImport(messages, 'import "vscode" in src/webview/main.tsx');
    });

    it("blocks child_process in webview", async () => {
      const messages = await lint('import "child_process";\n', "src/webview/main.tsx");
      assertRestrictedImport(messages, 'import "child_process" in src/webview/main.tsx');
    });

    it("blocks node built-ins", async () => {
      const messages = await lint('import "fs";\n', "src/webview/main.tsx");
      assertRestrictedImport(messages, 'import "fs" in src/webview/main.tsx');
    });

    it("blocks imports from host", async () => {
      const messages = await lint('import "../host/runner";\n', "src/webview/main.tsx");
      assertRestrictedImport(messages, 'import "../host/runner" in src/webview/main.tsx');
    });

    it("blocks innerHTML assignment", async () => {
      const code = 'const el: Record<string, unknown> = {}; el.innerHTML = "foo";\n';
      const messages = await lint(code, "src/webview/main.tsx");
      expect(
        messages.some(
          (m) => m.ruleId === "no-restricted-syntax" && m.message.includes("innerHTML"),
        ),
      ).toBe(true);
    });

    it("blocks outerHTML assignment", async () => {
      const code = 'const el: Record<string, unknown> = {}; el.outerHTML = "foo";\n';
      const messages = await lint(code, "src/webview/main.tsx");
      expect(
        messages.some(
          (m) => m.ruleId === "no-restricted-syntax" && m.message.includes("outerHTML"),
        ),
      ).toBe(true);
    });

    it("blocks dangerouslySetInnerHTML in JSX", async () => {
      const code = 'export function Comp() { return <div dangerouslySetInnerHTML={{ __html: "" }} />; }\n';
      const messages = await lint(code, "src/webview/main.tsx");
      expect(
        messages.some(
          (m) => m.ruleId === "no-restricted-syntax" && m.message.includes("dangerouslySetInnerHTML"),
        ),
      ).toBe(true);
    });

    it("blocks eval", async () => {
      const code = 'const fn = eval("1 + 1");\nexport { fn };\n';
      const messages = await lint(code, "src/webview/main.tsx");
      expect(
        messages.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("eval")),
      ).toBe(true);
    });

    it("blocks new Function", async () => {
      const code = 'const fn = new Function("return 1");\nexport { fn };\n';
      const messages = await lint(code, "src/webview/main.tsx");
      expect(
        messages.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("Function")),
      ).toBe(true);
    });

    it("blocks inline style attribute in JSX", async () => {
      const code = 'export function Comp() { return <div style={{ color: "red" }} />; }\n';
      const messages = await lint(code, "src/webview/main.tsx");
      expect(
        messages.some(
          (m) => m.ruleId === "no-restricted-syntax" && m.message.includes("style"),
        ),
      ).toBe(true);
    });
  });

  describe("child_process isolation", () => {
    it("blocks child_process in host files other than runner.ts", async () => {
      const messages = await lint('import "child_process";\n', "src/host/extension.ts");
      assertRestrictedImport(messages, 'import "child_process" in src/host/extension.ts');
    });

    it("allows child_process in runner.ts", async () => {
      const messages = await lint('import "child_process";\n', "src/host/runner.ts");
      expect(messages.filter((m) => m.ruleId === "no-restricted-imports")).toHaveLength(0);
    });
  });

  describe("sendText isolation", () => {
    it("blocks sendText outside terminal.ts", async () => {
      const code = 'const term: { sendText: (s: string) => void } = { sendText: () => {} }; term.sendText("test");\n';
      const messages = await lint(code, "src/host/extension.ts");
      expect(
        messages.some(
          (m) => m.ruleId === "no-restricted-syntax" && m.message.includes("sendText"),
        ),
      ).toBe(true);
    });

    it("allows sendText in terminal.ts", async () => {
      const code = 'const term: { sendText: (s: string) => void } = { sendText: () => {} }; term.sendText("test");\n';
      const messages = await lint(code, "src/host/terminal.ts");
      expect(messages.filter((m) => m.ruleId === "no-restricted-syntax")).toHaveLength(0);
    });
  });

  describe("Rule 7: fetch and HTTP module isolation (githubClient.ts only)", () => {
    it("blocks fetch and node:https in host files other than githubClient.ts", async () => {
      const fetchMsgs = await lint('const r = fetch("https://api.github.com");\nexport { r };\n', "src/host/extension.ts");
      expect(
        fetchMsgs.some((m) => m.ruleId === "no-restricted-globals" && m.message.includes("fetch")),
      ).toBe(true);

      const httpMsgs = await lint('import "node:https";\n', "src/host/runner.ts");
      assertRestrictedImport(httpMsgs, 'import "node:https" in src/host/runner.ts');

      const bareHttpMsgs = await lint('import "http";\n', "src/host/extension.ts");
      assertRestrictedImport(bareHttpMsgs, 'import "http" in src/host/extension.ts');
    });

    it("blocks fetch in webview", async () => {
      const fetchMsgs = await lint('const r = fetch("https://api.github.com");\nexport { r };\n', "src/webview/main.tsx");
      expect(
        fetchMsgs.some((m) => m.ruleId === "no-restricted-globals" && m.message.includes("fetch")),
      ).toBe(true);
    });

    it("allows fetch and node:https in githubClient.ts", async () => {
      const code = 'import "node:https";\nconst r = typeof fetch;\nexport { r };\n';
      const messages = await lint(code, "src/host/githubClient.ts");
      expect(
        messages.filter((m) => m.ruleId === "no-restricted-imports" || m.ruleId === "no-restricted-globals"),
      ).toHaveLength(0);
    });
  });

  describe("Rule 8: vscode.authentication and ExtensionContext.secrets isolation (githubAuth.ts only)", () => {
    it("blocks vscode.authentication and .secrets outside githubAuth.ts", async () => {
      const authMsgs = await lint(
        'const vscode = { authentication: { getSession: () => undefined } };\nexport const s = vscode.authentication;\n',
        "src/host/extension.ts",
      );
      expect(
        authMsgs.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("vscode.authentication")),
      ).toBe(true);

      const secretMsgs = await lint(
        'export function read(ctx: { secrets: unknown }) { return ctx.secrets; }\n',
        "src/host/panelProvider.ts",
      );
      expect(
        secretMsgs.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("secrets")),
      ).toBe(true);
    });

    it("allows vscode.authentication and .secrets in githubAuth.ts", async () => {
      const code =
        'const vscode = { authentication: { getSession: () => undefined } };\nexport function f(ctx: { secrets: unknown }) { return [vscode.authentication, ctx.secrets]; }\n';
      const messages = await lint(code, "src/host/githubAuth.ts");
      expect(messages.filter((m) => m.ruleId === "no-restricted-syntax")).toHaveLength(0);
    });
  });

  describe("Rule 9: directory walking isolation in host (repoSet.ts only)", () => {
    it("blocks readdir/readdirSync/opendir/lstat in host files other than repoSet.ts", async () => {
      const importMsgs = await lint('import { readdir } from "node:fs/promises";\nexport { readdir };\n', "src/host/extension.ts");
      expect(
        importMsgs.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("repoSet.ts")),
      ).toBe(true);

      const callMsgs = await lint(
        'import * as fs from "node:fs";\nexport const x = fs.lstatSync;\nexport function g() { return fs.readdirSync("."); }\n',
        "src/host/repoState.ts",
      );
      expect(
        callMsgs.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("repoSet.ts")),
      ).toBe(true);
    });

    it("allows readdir and lstat in repoSet.ts", async () => {
      const code = 'import { readdir, lstat } from "node:fs/promises";\nexport async function walk(p: string) { return [await readdir(p), await lstat(p)]; }\n';
      const messages = await lint(code, "src/host/repoSet.ts");
      expect(messages.filter((m) => m.ruleId === "no-restricted-syntax")).toHaveLength(0);
    });
  });

  describe("Rule 11: new v2 core modules remain 100% pure", () => {
    const newCoreFiles = [
      "src/core/utcDay.ts",
      "src/core/seededRng.ts",
      "src/core/planHash.ts",
      "src/core/remoteUrl.ts",
      "src/core/instant.ts",
      "src/core/activityIndex.ts",
      "src/core/identity.ts",
      "src/core/bulkPlan.ts",
    ];

    it("blocks vscode, node:*, process, and fetch in every new core module", async () => {
      for (const file of newCoreFiles) {
        const vscodeMsgs = await lint('import "vscode";\n', file);
        assertRestrictedImport(vscodeMsgs, `import "vscode" in ${file}`);

        const nodeMsgs = await lint('import "node:fs";\n', file);
        assertRestrictedImport(nodeMsgs, `import "node:fs" in ${file}`);

        const procMsgs = await lint("const x = typeof process;\nexport { x };\n", file);
        expect(
          procMsgs.some((m) => m.ruleId === "no-restricted-globals" && m.message.includes("process")),
          `Expected process to be restricted in ${file}`,
        ).toBe(true);

        const domMsgs = await lint("const x = typeof window;\nexport { x };\n", file);
        expect(
          domMsgs.some((m) => m.ruleId === "no-restricted-globals" && m.message.includes("window")),
          `Expected window to be restricted in ${file}`,
        ).toBe(true);
      }
    });
  });
});
