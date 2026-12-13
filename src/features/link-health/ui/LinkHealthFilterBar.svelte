<script lang="ts">
  import type { FilterCategory } from "../model/types.ts";
  import type { TranslateFn } from "./linkHealthViewHelpers.ts";

  interface Props {
    activeFilter: FilterCategory;
    totalCount: number;
    refCount: number;
    linkCount: number;
    embedAvCount: number;
    convertibleCount: number;
    filteredCount: number;
    busy: boolean;
    t: TranslateFn;
    onSelectFilter: (category: FilterCategory) => void;
    onUnlinkAll: () => void;
    onCopyReport: () => void;
  }

  let {
    activeFilter,
    totalCount,
    refCount,
    linkCount,
    embedAvCount,
    convertibleCount,
    filteredCount,
    busy,
    t,
    onSelectFilter,
    onUnlinkAll,
    onCopyReport,
  }: Props = $props();
</script>

<div class="link-health__filters" role="tablist">
  <button
    type="button"
    class="link-health__pill"
    class:link-health__pill--active={activeFilter === "all"}
    onclick={() => onSelectFilter("all")}
  >
    {t("linkHealth.filter.all")} ({totalCount})
  </button>
  <button
    type="button"
    class="link-health__pill"
    class:link-health__pill--active={activeFilter === "ref"}
    onclick={() => onSelectFilter("ref")}
  >
    {t("linkHealth.filter.ref")} ({refCount})
  </button>
  <button
    type="button"
    class="link-health__pill"
    class:link-health__pill--active={activeFilter === "link"}
    onclick={() => onSelectFilter("link")}
  >
    {t("linkHealth.filter.link")} ({linkCount})
  </button>
  <button
    type="button"
    class="link-health__pill"
    class:link-health__pill--active={activeFilter === "embed-av"}
    onclick={() => onSelectFilter("embed-av")}
  >
    {t("linkHealth.filter.embedAv")} ({embedAvCount})
  </button>
</div>

<div class="link-health__toolbar">
  <button
    type="button"
    class="b3-button b3-button--outline omnikit-btn-primary-soft link-health__tool-btn"
    disabled={busy || convertibleCount === 0}
    onclick={onUnlinkAll}
  >
    {t("linkHealth.action.unlinkAll")} ({convertibleCount})
  </button>
  <button
    type="button"
    class="b3-button b3-button--outline omnikit-btn-subtle link-health__tool-btn"
    disabled={busy || filteredCount === 0}
    onclick={onCopyReport}
  >
    {t("linkHealth.action.copyReport")}
  </button>
</div>

<style>
  .link-health__filters {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .link-health__pill {
    appearance: none;
    font-family: inherit;
    border: 1px solid var(--b3-border-color);
    background: var(--b3-theme-surface);
    color: var(--b3-theme-on-surface);
    border-radius: 999px;
    padding: 3px 10px;
    font-size: 11.5px;
    line-height: 1.35;
    cursor: pointer;
    transition: var(--b3-transition, all 0.16s cubic-bezier(0, 0, 0.2, 1));
  }
  .link-health__pill:hover:not(.link-health__pill--active) {
    background: var(--b3-list-hover);
    color: var(--b3-theme-on-background);
  }
  .link-health__pill:focus-visible {
    outline: 2px solid var(--b3-theme-primary-light, var(--b3-theme-primary));
    outline-offset: -1px;
  }
  .link-health__pill--active {
    background: var(--b3-theme-primary-lightest, color-mix(in srgb, var(--b3-theme-primary) 14%, transparent));
    border-color: var(--b3-theme-primary);
    color: var(--b3-theme-primary);
    font-weight: 600;
  }
  .link-health__toolbar {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .link-health__tool-btn {
    flex: 1 1 auto;
    min-height: 28px;
    font-size: 12px;
    padding: 4px 10px;
  }
</style>
