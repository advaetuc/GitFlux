import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as esbuild from "esbuild";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { h, render } from "preact";
import type { ActivityData } from "../../src/shared/protocol";
import type { UtcDay } from "../../src/core/types";

interface MockNode {
  nodeType: number;
  tagName?: string;
  data?: string;
  childNodes: MockNode[];
  parentNode: MockNode | null;
  style: Record<string, string>;
  attributes: Map<string, string>;
  appendChild(child: MockNode): MockNode;
  insertBefore(child: MockNode, ref: MockNode | null): MockNode;
  removeChild(child: MockNode): MockNode;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  addEventListener(): void;
  removeEventListener(): void;
}

function createMockNode(nodeType: number, tagName?: string, data?: string): MockNode {
  const node: MockNode = {
    nodeType,
    ...(tagName ? { tagName } : {}),
    ...(data !== undefined ? { data } : {}),
    childNodes: [],
    parentNode: null,
    style: {},
    attributes: new Map<string, string>(),
    appendChild(child: MockNode) {
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    },
    insertBefore(child: MockNode, ref: MockNode | null) {
      child.parentNode = this;
      const idx = ref ? this.childNodes.indexOf(ref) : -1;
      if (idx === -1) {
        this.childNodes.push(child);
      } else {
        this.childNodes.splice(idx, 0, child);
      }
      return child;
    },
    removeChild(child: MockNode) {
      const idx = this.childNodes.indexOf(child);
      if (idx !== -1) this.childNodes.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    setAttribute(name: string, value: string) {
      this.attributes.set(name, value);
    },
    removeAttribute(name: string) {
      this.attributes.delete(name);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return node;
}

function collectText(node: MockNode): string {
  if (node.nodeType === 3) return node.data ?? "";
  return node.childNodes.map(collectText).join("");
}

describe("ActivityTab render safety", () => {
  let tmpDir: string;
  let ActivityTab: (props: {
    data: ActivityData | undefined;
    progress: { completed: number; total: number; repoName: string } | undefined;
    error: string | undefined;
    onUseDate: (day: UtcDay) => void;
    onPlanBulk: (day: UtcDay) => void;
  }) => ReturnType<typeof h>;

  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevAcquire = (globalThis as Record<string, unknown>).acquireVsCodeApi;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-activity-tab-"));
    const outFile = path.join(tmpDir, "ActivityTab.mjs");
    esbuild.buildSync({
      entryPoints: [path.resolve("src/webview/components/ActivityTab.tsx")],
      outfile: outFile,
      bundle: true,
      format: "esm",
      platform: "neutral",
      mainFields: ["module", "main"],
      tsconfig: path.resolve("tsconfig.webview.json"),
      jsx: "automatic",
      jsxImportSource: "preact",
      external: ["preact", "preact/*"],
    });

    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => createMockNode(1, tag.toUpperCase()),
      createElementNS: (_ns: string, tag: string) => createMockNode(1, tag.toUpperCase()),
      createTextNode: (text: string) => createMockNode(3, undefined, String(text)),
      createComment: (text: string) => createMockNode(8, undefined, String(text)),
    };
    (globalThis as Record<string, unknown>).acquireVsCodeApi = () => ({
      postMessage: () => {},
      getState: () => undefined,
      setState: () => {},
    });

    const mod = (await import(pathToFileURL(outFile).href)) as {
      ActivityTab: typeof ActivityTab;
    };
    ActivityTab = mod.ActivityTab;
  });

  afterAll(() => {
    if (prevDocument === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = prevDocument;
    }
    if (prevAcquire === undefined) {
      delete (globalThis as Record<string, unknown>).acquireVsCodeApi;
    } else {
      (globalThis as Record<string, unknown>).acquireVsCodeApi = prevAcquire;
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("renders without throwing when data is undefined", () => {
    const container = createMockNode(1, "DIV");
    expect(() => {
      render(
        h(ActivityTab, {
          data: undefined,
          progress: undefined,
          error: undefined,
          onUseDate: () => {},
          onPlanBulk: () => {},
        }),
        container as unknown as Element,
      );
    }).not.toThrow();
    expect(collectText(container)).toContain("Loading Activity Map");
    render(null, container as unknown as Element);
  });

  it("renders populated ActivityData without hook or TDZ errors", () => {
    const container = createMockNode(1, "DIV");
    const today = "2026-12-04" as UtcDay;
    const yesterday = "2026-12-03" as UtcDay;
    const sampleData: ActivityData = {
      windowStart: yesterday,
      today,
      authorEmails: ["dev@example.com"],
      repos: [
        {
          repoKey: "repo-1",
          name: "GitFlux",
          rootPath: "/tmp/GitFlux",
          origin: "workspace",
          counted: 3,
          pending: 0,
          hints: [],
        },
      ],
      days: [
        {
          day: yesterday,
          counted: 1,
          pending: 0,
          github: 1,
          dayClass: "BOTH",
          byRepo: { "repo-1": { counted: 1, pending: 0 } },
        },
        {
          day: today,
          counted: 2,
          pending: 0,
          github: 2,
          dayClass: "BOTH",
          byRepo: { "repo-1": { counted: 2, pending: 0 } },
        },
      ],
      streaks: {
        current: 2,
        longest: 2,
        activeDays: 2,
      },
      githubAvailable: true,
    };

    expect(() => {
      render(
        h(ActivityTab, {
          data: sampleData,
          progress: undefined,
          error: undefined,
          onUseDate: () => {},
          onPlanBulk: () => {},
        }),
        container as unknown as Element,
      );
    }).not.toThrow();

    const text = collectText(container);
    expect(text).toContain("Current streak: 2d");
    expect(text).toContain("GitFlux");
    render(null, container as unknown as Element);
  });
});
