import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as esbuild from "esbuild";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { h, render } from "preact";
import type { ActivityData, Tab } from "../../src/shared/protocol";
import type { UtcDay } from "../../src/core/types";

interface MockNode {
  nodeType: number;
  tagName?: string;
  data?: string;
  childNodes: MockNode[];
  parentNode: MockNode | null;
  style: Record<string, string>;
  attributes: Map<string, string>;
  listeners: Map<string, Array<(e: unknown) => void>>;
  focused: boolean;
  onclick: null;
  onkeydown: null;
  focus(): void;
  contains(target: MockNode): boolean;
  readonly firstChild: MockNode | null;
  readonly nextSibling: MockNode | null;
  appendChild(child: MockNode): MockNode;
  insertBefore(child: MockNode, ref: MockNode | null): MockNode;
  removeChild(child: MockNode): MockNode;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, fn: (e: unknown) => void): void;
  removeEventListener(type: string, fn: (e: unknown) => void): void;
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
    listeners: new Map<string, Array<(e: unknown) => void>>(),
    focused: false,
    onclick: null,
    onkeydown: null,
    focus() {
      this.focused = true;
    },
    contains(target: MockNode) {
      if (target === this) return true;
      return this.childNodes.some((c) => c.contains(target));
    },
    get firstChild() {
      return this.childNodes[0] ?? null;
    },
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
    },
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
      this.attributes.set(name, String(value));
    },
    removeAttribute(name: string) {
      this.attributes.delete(name);
    },
    addEventListener(type: string, fn: (e: unknown) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    },
    removeEventListener(type: string, fn: (e: unknown) => void) {
      const list = this.listeners.get(type);
      if (!list) return;
      this.listeners.set(
        type,
        list.filter((f) => f !== fn),
      );
    },
  };
  return node;
}

function collectNodes(node: MockNode, pred: (n: MockNode) => boolean, out: MockNode[] = []): MockNode[] {
  if (pred(node)) out.push(node);
  for (const c of node.childNodes) {
    collectNodes(c, pred, out);
  }
  return out;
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
  let TabBar: (props: {
    activeTab: Tab;
    onSelectTab: (tab: Tab) => void;
  }) => ReturnType<typeof h>;

  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevAcquire = (globalThis as Record<string, unknown>).acquireVsCodeApi;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-activity-tab-"));
    const outFile = path.join(tmpDir, "ActivityTab.mjs");
    const tabBarOut = path.join(tmpDir, "TabBar.mjs");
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
    esbuild.buildSync({
      entryPoints: [path.resolve("src/webview/components/TabBar.tsx")],
      outfile: tabBarOut,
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
    const tabMod = (await import(pathToFileURL(tabBarOut).href)) as {
      TabBar: typeof TabBar;
    };
    ActivityTab = mod.ActivityTab;
    TabBar = tabMod.TabBar;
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

  it("renders populated ActivityData without hook or TDZ errors", async () => {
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
    expect(text).toContain("Less");
    expect(text).toContain("More");

    // Every rendered active heatmap cell has a non-empty aria-label and today carries act-cell--today
    const activeCells = collectNodes(
      container,
      (n) => n.tagName === "BUTTON" && (n.attributes.get("class") ?? "").includes("act-cell"),
    );
    expect(activeCells.length).toBeGreaterThan(0);
    for (const cell of activeCells) {
      expect((cell.attributes.get("aria-label") ?? "").length).toBeGreaterThan(0);
    }
    const todayCells = activeCells.filter((n) =>
      (n.attributes.get("class") ?? "").includes("act-cell--today"),
    );
    expect(todayCells).toHaveLength(1);
    expect(todayCells[0]?.attributes.get("aria-label")).toContain("(Today)");

    // Switch to Differences mode and verify diff legend renders
    const diffBtn = collectNodes(
      container,
      (n) => n.tagName === "BUTTON" && collectText(n) === "Differences",
    )[0];
    expect(diffBtn).toBeDefined();
    for (const fn of diffBtn?.listeners.get("click") ?? []) {
      fn.call(diffBtn, { type: "click" });
    }
    // Flush Preact state re-render
    await new Promise((r) => setTimeout(r, 20));
    const diffText = collectText(container);
    expect(diffText).toContain("Both");
    expect(diffText).toContain("Counted");
    expect(diffText).toContain("Pending");

    render(null, container as unknown as Element);
  });

  it("renders loading progress when data is undefined and progress is provided", () => {
    const container = createMockNode(1, "DIV");
    render(
      h(ActivityTab, {
        data: undefined,
        progress: { completed: 2, total: 5, repoName: "GitFlux" },
        error: undefined,
        onUseDate: () => {},
        onPlanBulk: () => {},
      }),
      container as unknown as Element,
    );
    expect(collectText(container)).toContain("Scanning 2/5: GitFlux");
    render(null, container as unknown as Element);
  });

  it("TabBar sets ARIA attributes and moves focus + selection on ArrowRight/ArrowLeft/Home/End (AM-32)", () => {
    const container = createMockNode(1, "DIV");
    const selected: Tab[] = [];
    render(
      h(TabBar, {
        activeTab: "commit",
        onSelectTab: (tab) => {
          selected.push(tab);
        },
      }),
      container as unknown as Element,
    );

    const tablist = collectNodes(container, (n) => n.attributes.get("role") === "tablist")[0];
    expect(tablist).toBeDefined();
    const tabs = collectNodes(container, (n) => n.attributes.get("role") === "tab");
    expect(tabs).toHaveLength(4);
    expect(tabs[0]?.attributes.get("aria-selected")).toBe("true");
    expect(tabs[0]?.attributes.get("aria-controls")).toBe("panel-commit");
    expect(tabs[0]?.attributes.get("id")).toBe("tab-commit");

    const fireKey = (node: MockNode | undefined, key: string) => {
      for (const fn of node?.listeners.get("keydown") ?? []) {
        fn.call(node, { type: "keydown", key, preventDefault: () => {} });
      }
    };

    fireKey(tabs[0], "ArrowRight");
    expect(selected).toEqual(["bulk"]);
    expect(tabs[1]?.focused).toBe(true);

    fireKey(tabs[1], "ArrowLeft");
    expect(selected).toEqual(["bulk", "commit"]);
    expect(tabs[0]?.focused).toBe(true);

    fireKey(tabs[0], "End");
    expect(selected).toEqual(["bulk", "commit", "activity"]);
    expect(tabs[3]?.focused).toBe(true);

    fireKey(tabs[3], "Home");
    expect(selected).toEqual(["bulk", "commit", "activity", "commit"]);

    render(null, container as unknown as Element);
  });
});
