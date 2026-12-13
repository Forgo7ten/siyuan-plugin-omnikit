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
    class="b3-button b3-button--outline link-health__tool-btn"
    disabled={busy || convertibleCount === 0}
    onclick={onUnlinkAll}
  >
    {t("linkHealth.action.unlinkAll")} ({convertibleCount})
  </button>
  <button
    type="button"
    class="b3-button b3-button--outline link-health__tool-btn"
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
    border: 1px solid var(--b3-border-color);
    background: var(--b3-theme-surface);
    color: var(--b3-theme-on-surface);
    border-radius: 999px;
    padding: 2px 9px;
    font-size: 11.5px;
    cursor: pointer;
  }
  .link-health__pill--active {
    background: color-mix(in srgb, var(--b3-theme-primary) 14%, transparent);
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
    font-size: 12px;
    padding: 3px 8px;
  }
</style>
