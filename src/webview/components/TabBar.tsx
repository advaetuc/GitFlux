import { useRef } from "preact/hooks";
import type { Tab } from "../../shared/protocol";

interface TabBarProps {
  readonly activeTab: Tab;
  readonly onSelectTab: (tab: Tab) => void;
}

const TABS: readonly { readonly id: Tab; readonly label: string }[] = [
  { id: "commit", label: "Commit" },
  { id: "bulk", label: "Bulk" },
  { id: "identity", label: "Identity" },
  { id: "activity", label: "Activity" },
];

export function TabBar({ activeTab, onSelectTab }: TabBarProps) {
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (e: KeyboardEvent, idx: number) => {
    let nextIdx: number | undefined;
    if (e.key === "ArrowRight") {
      nextIdx = (idx + 1) % TABS.length;
    } else if (e.key === "ArrowLeft") {
      nextIdx = (idx - 1 + TABS.length) % TABS.length;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = TABS.length - 1;
    }
    if (nextIdx !== undefined) {
      e.preventDefault();
      const next = TABS[nextIdx];
      if (next) {
        onSelectTab(next.id);
        btnRefs.current[nextIdx]?.focus();
      }
    }
  };

  return (
    <div class="tab-bar" role="tablist" aria-label="GitFlux Views">
      {TABS.map((t, idx) => {
        const selected = activeTab === t.id;
        return (
          <button
            key={t.id}
            ref={(el) => {
              btnRefs.current[idx] = el;
            }}
            id={`tab-${t.id}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`panel-${t.id}`}
            tabIndex={selected ? 0 : -1}
            class={`tab-btn${selected ? " tab-btn--active" : ""}`}
            onClick={() => {
              onSelectTab(t.id);
            }}
            onKeyDown={(e) => {
              handleKeyDown(e as unknown as KeyboardEvent, idx);
            }}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}
