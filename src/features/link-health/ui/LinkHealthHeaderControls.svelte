<script lang="ts">
  import type { LinkHealthScope } from "../model/settings.ts";
  import type { NotebookSummary } from "../model/types.ts";
  import type { TranslateFn } from "./linkHealthViewHelpers.ts";

  interface Props {
    selectedScope: LinkHealthScope;
    selectedNotebookID: string;
    lockedDocumentTitle?: string;
    notebooks: readonly NotebookSummary[];
    hasScanned: boolean;
    totalCount: number;
    scanning: boolean;
    converting: boolean;
    workspaceNoticeText: string;
    statusMessage: string;
    statusIsError: boolean;
    t: TranslateFn;
    onScan: () => void;
    onScopeChange: (scope: LinkHealthScope) => void;
    onNotebookChange: (notebookID: string) => void;
  }

  let {
    selectedScope,
    selectedNotebookID,
    lockedDocumentTitle,
    notebooks,
    hasScanned,
    totalCount,
    scanning,
    converting,
    workspaceNoticeText,
    statusMessage,
    statusIsError,
    t,
    onScan,
    onScopeChange,
    onNotebookChange,
  }: Props = $props();
</script>

<div class="link-health__hero">
  <div class="link-health__hero-icon">
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
    </svg>
  </div>
  <div class="link-health__hero-content">
    <h2 class="link-health__hero-title">{t("linkHealth.dock.heroTitle")}</h2>
    <p class="link-health__hero-subtitle">{t("linkHealth.dock.heroSubtitle")}</p>
  </div>
</div>

<header class="link-health__header">
  <div class="link-health__title-group">
    <h3 class="link-health__title">{t("feature.linkHealth.title")}</h3>
    {#if hasScanned}
      <span class="link-health__count">{totalCount}</span>
    {/if}
  </div>
  <button
    type="button"
    class="b3-button b3-button--outline omnikit-btn-primary-soft link-health__scan-btn"
    disabled={scanning || converting}
    onclick={onScan}
  >
    {#if scanning}
      <span class="link-health__spinner" aria-hidden="true"></span>
    {/if}
    {hasScanned ? t("linkHealth.action.rescan") : t("linkHealth.action.startScan")}
  </button>
</header>

<div class="link-health__controls">
  <select
    class="b3-select link-health__select"
    aria-label={t("linkHealth.scope.label")}
    value={selectedScope}
    onchange={event => onScopeChange((event.currentTarget as HTMLSelectElement).value as LinkHealthScope)}
    disabled={scanning || converting}
  >
    <option value="document">{t("linkHealth.scope.document")}</option>
    <option value="notebook">{t("linkHealth.scope.notebook")}</option>
    <option value="workspace">{t("linkHealth.scope.workspace")}</option>
  </select>

  {#if selectedScope === "notebook"}
    <select
      class="b3-select link-health__select"
      aria-label={t("linkHealth.scope.selectNotebook")}
      value={selectedNotebookID}
      onchange={event => onNotebookChange((event.currentTarget as HTMLSelectElement).value)}
      disabled={scanning || converting || notebooks.length === 0}
    >
      {#each notebooks as nb (nb.id)}
        <option value={nb.id}>{nb.name}</option>
      {/each}
    </select>
  {:else if selectedScope === "document" && lockedDocumentTitle}
    <div class="link-health__doc-target" title={lockedDocumentTitle}>
      <svg class="link-health__doc-target-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
        <polyline points="14 2 14 8 20 8"/>
      </svg>
      <span class="link-health__doc-target-label">{t("linkHealth.scope.targetDocLabel")}</span>
      <span class="link-health__doc-target-name">{lockedDocumentTitle}</span>
    </div>
  {/if}
</div>

{#if workspaceNoticeText}
  <div class="link-health__notice" role="status">
    <span>{workspaceNoticeText}</span>
  </div>
{/if}

{#if statusMessage}
  <div class="link-health__banner" class:link-health__banner--error={statusIsError} role="alert">
    <span>{statusMessage}</span>
  </div>
{/if}

<style>
  .link-health__hero {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 52px;
    max-height: 56px;
    padding: 8px 12px;
    background: linear-gradient(
      135deg,
      color-mix(in srgb, var(--b3-theme-primary) 8%, transparent) 0%,
      color-mix(in srgb, var(--b3-theme-primary) 2%, transparent) 100%
    );
    border: 1px solid color-mix(in srgb, var(--b3-theme-primary) 15%, transparent);
    border-radius: var(--b3-border-radius, 6px);
    box-sizing: border-box;
  }
  .link-health__hero-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border-radius: var(--b3-border-radius, 6px);
    background: var(--b3-theme-primary-lightest, color-mix(in srgb, var(--b3-theme-primary) 12%, transparent));
    color: var(--b3-theme-primary);
    flex-shrink: 0;
  }
  .link-health__hero-content {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .link-health__hero-title {
    margin: 0;
    font-size: 13px;
    font-weight: 700;
    color: var(--b3-theme-on-background);
    line-height: 1.25;
  }
  .link-health__hero-subtitle {
    margin: 0;
    font-size: 11px;
    color: var(--b3-theme-on-surface);
    opacity: 0.75;
    line-height: 1.2;
  }
  .link-health__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .link-health__title-group {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .link-health__title {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
  }
  .link-health__count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 18px;
    height: 18px;
    padding: 0 6px;
    font-size: 11px;
    border-radius: 9px;
    background: var(--b3-theme-surface-lighter);
    color: var(--b3-theme-on-surface);
  }
  .link-health__scan-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 28px;
    font-size: 12px;
    padding: 4px 12px;
  }
  .link-health__controls {
    display: grid;
    gap: 6px;
  }
  .link-health__select {
    width: 100%;
    field-sizing: fixed;
    font-size: 12px;
  }
  .link-health__doc-target {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-size: 12px;
    padding: 5px 9px;
    border-radius: var(--b3-border-radius, 6px);
    background: var(--b3-theme-surface);
    border: 1px solid var(--b3-border-color);
    color: var(--b3-theme-on-surface);
  }
  .link-health__doc-target-icon {
    flex-shrink: 0;
    color: var(--b3-theme-primary);
    opacity: 0.85;
  }
  .link-health__doc-target-label {
    flex-shrink: 0;
    font-size: 11px;
    opacity: 0.7;
  }
  .link-health__doc-target-name {
    min-width: 0;
    font-weight: 500;
    color: var(--b3-theme-on-background);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .link-health__notice {
    padding: 7px 10px;
    border-radius: var(--b3-border-radius, 6px);
    background: var(--b3-theme-surface);
    border-left: 3px solid var(--b3-theme-primary);
    font-size: 11.5px;
    line-height: 1.4;
    color: var(--b3-theme-on-surface);
  }
  .link-health__banner {
    padding: 8px 10px;
    border-radius: var(--b3-border-radius, 6px);
    background: var(--b3-theme-surface);
    border: 1px solid var(--b3-border-color);
    font-size: 12px;
    color: var(--b3-theme-on-surface);
  }
  .link-health__banner--error {
    color: var(--b3-card-error-color, var(--b3-theme-error));
    background: var(--b3-card-error-background);
    border-color: color-mix(in srgb, var(--b3-theme-error) 40%, transparent);
  }
  .link-health__spinner {
    display: inline-block;
    width: 12px;
    height: 12px;
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: 50%;
    animation: link-health-header-spin 0.75s linear infinite;
  }
  @keyframes link-health-header-spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
