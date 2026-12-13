<script lang="ts">
  import type { BrokenReferenceItem } from "../model/types.ts";
  import { kindBadgeLabel, type TranslateFn } from "./linkHealthViewHelpers.ts";

  interface Props {
    item: BrokenReferenceItem;
    converting: boolean;
    t: TranslateFn;
    onJump: (blockID: string) => void;
    onUnlink: (item: BrokenReferenceItem) => void;
  }

  let { item, converting, t, onJump, onUnlink }: Props = $props();
</script>

<li class="link-health__card">
  <div class="link-health__card-top">
    <span class="link-health__badge link-health__badge--{item.kind}">
      {kindBadgeLabel(item.kind, t)}
    </span>
    <span class="link-health__doc-path" title={item.docHPath || item.docTitle}>
      {item.docHPath || item.docTitle}
    </span>
  </div>

  <button
    type="button"
    class="link-health__jump-body"
    onclick={() => onJump(item.blockID)}
    title={t("linkHealth.action.jump")}
  >
    <span class="link-health__anchor">{item.displayAnchor}</span>
    <code class="link-health__target">{item.rawHref ?? item.targetID}</code>
  </button>

  <div class="link-health__card-actions">
    <button
      type="button"
      class="b3-button b3-button--outline link-health__action-btn"
      onclick={() => onJump(item.blockID)}
    >
      {t("linkHealth.action.jump")}
    </button>
    {#if item.convertible}
      <button
        type="button"
        class="b3-button b3-button--outline link-health__action-btn"
        disabled={converting}
        onclick={() => onUnlink(item)}
      >
        {t("linkHealth.action.unlinkSingle")}
      </button>
    {:else}
      <span class="link-health__manual-tag">{t("linkHealth.item.manualOnly")}</span>
    {/if}
  </div>
</li>

<style>
  .link-health__card {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 9px 10px;
    border-radius: 8px;
    background: var(--b3-theme-surface);
    border: 1px solid var(--b3-border-color);
  }
  .link-health__card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .link-health__badge {
    display: inline-flex;
    align-items: center;
    padding: 1px 6px;
    border-radius: 4px;
    font-size: 11px;
    font-weight: 600;
    flex-shrink: 0;
    background: color-mix(in srgb, var(--b3-theme-error) 14%, transparent);
    color: var(--b3-theme-error);
  }
  .link-health__badge--broken-embed,
  .link-health__badge--broken-av-ref {
    background: var(--b3-theme-surface-lighter);
    color: var(--b3-theme-on-surface);
  }
  .link-health__doc-path {
    font-size: 11px;
    color: var(--b3-theme-on-surface);
    opacity: 0.75;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .link-health__jump-body {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 3px;
    width: 100%;
    padding: 0;
    border: none;
    background: transparent;
    text-align: left;
    cursor: pointer;
    color: inherit;
  }
  .link-health__anchor {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--b3-theme-on-background);
    word-break: break-word;
  }
  .link-health__target {
    font-size: 11px;
    color: var(--b3-theme-on-surface);
    opacity: 0.78;
    word-break: break-all;
    font-family: var(--b3-font-family-code);
  }
  .link-health__card-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
  }
  .link-health__action-btn {
    font-size: 11.5px;
    padding: 2px 8px;
  }
  .link-health__manual-tag {
    font-size: 11px;
    color: var(--b3-theme-on-surface);
    opacity: 0.7;
  }
</style>
