<script lang="ts">
  import { onMount, untrack } from "svelte";
  import type { Plugin } from "siyuan";
  import { describeError } from "../../../core/host/describeError.ts";
  import { KernelClient } from "../../../core/host/KernelClient.ts";
  import {
    resolveRuleDisplayStatuses,
    type ResolvedRuleStatus,
  } from "../services/BlockMetaResolver.ts";
  import {
    getOrCreateAutoSortRuleStore,
    type AutoSortRule,
  } from "../store/AutoSortRuleStore.ts";

  interface Props {
    plugin: Plugin;
    t: (key: string, values?: Record<string, string | number>) => string;
    globalSaving?: boolean;
  }

  let { plugin, t, globalSaving = false }: Props = $props();

  const ruleStore = untrack(() => getOrCreateAutoSortRuleStore(plugin));
  const kernel = new KernelClient();

  let rules = $state<AutoSortRule[]>([]);
  let ruleStatuses = $state<Record<string, ResolvedRuleStatus>>({});
  let initialLoading = $state(true);
  let statusLoading = $state(false);
  let actionBusy = $state(false);
  let rulesError = $state("");
  let rulesNotice = $state("");
  let lookupAbort: AbortController | undefined;
  let forceRefreshPending = false;

  let controlsDisabled = $derived(initialLoading || statusLoading || actionBusy || globalSaving);

  let missingRuleIDs = $derived(
    rules
      .map(r => r.blockID)
      .filter(id => ruleStatuses[id]?.exists === false && !ruleStatuses[id]?.unavailable),
  );

  async function refreshStatuses(
    targetRules: readonly AutoSortRule[],
    options?: { forceReloadAll?: boolean },
  ): Promise<void> {
    lookupAbort?.abort();
    lookupAbort = undefined;
    if (options?.forceReloadAll) {
      forceRefreshPending = true;
      rulesError = "";
      rulesNotice = "";
    }

    if (targetRules.length === 0) {
      forceRefreshPending = false;
      ruleStatuses = {};
      statusLoading = false;
      return;
    }

    const forceAll = forceRefreshPending;
    const preserved: Record<string, ResolvedRuleStatus> = {};
    const rulesToQuery: AutoSortRule[] = [];

    for (const rule of targetRules) {
      const cached = !forceAll ? ruleStatuses[rule.blockID] : undefined;
      if (cached && cached.exists === true && cached.rootID === rule.rootID) {
        preserved[rule.blockID] = cached;
      } else {
        rulesToQuery.push(rule);
      }
    }

    if (rulesToQuery.length === 0) {
      ruleStatuses = preserved;
      statusLoading = false;
      return;
    }

    const controller = new AbortController();
    lookupAbort = controller;
    statusLoading = true;
    try {
      const resolvedMap = await resolveRuleDisplayStatuses(kernel, rulesToQuery, controller.signal);
      if (controller.signal.aborted) return;
      forceRefreshPending = false;
      const merged: Record<string, ResolvedRuleStatus> = { ...preserved };
      for (const [id, info] of resolvedMap) {
        merged[id] = info;
      }
      ruleStatuses = merged;
    } catch (cause) {
      if (!controller.signal.aborted) {
        forceRefreshPending = false;
        rulesError = `${t("feature.childDocSorter.rules.loadFailed")} ${describeError(cause)}`;
      }
    } finally {
      if (lookupAbort === controller) {
        lookupAbort = undefined;
        statusLoading = false;
      }
    }
  }

  async function removeRule(blockID: string): Promise<void> {
    if (controlsDisabled) return;
    actionBusy = true;
    rulesError = "";
    rulesNotice = "";
    try {
      await ruleStore.remove(blockID);
      rulesNotice = t("feature.childDocSorter.rules.removed");
    } catch (cause) {
      rulesError = `${t("feature.childDocSorter.rules.removeFailed")} ${describeError(cause)}`;
    } finally {
      actionBusy = false;
    }
  }

  async function pruneMissingRules(): Promise<void> {
    if (controlsDisabled || missingRuleIDs.length === 0) return;
    actionBusy = true;
    rulesError = "";
    rulesNotice = "";
    try {
      const count = await ruleStore.removeMany(missingRuleIDs);
      rulesNotice = t("feature.childDocSorter.rules.pruned", { count });
    } catch (cause) {
      rulesError = `${t("feature.childDocSorter.rules.removeFailed")} ${describeError(cause)}`;
    } finally {
      actionBusy = false;
    }
  }

  onMount(() => {
    let disposed = false;
    let unsubRules: (() => void) | undefined;
    let mountSettleTimer: ReturnType<typeof setTimeout> | undefined;
    let mountWindowUntil = 0;

    const schedulePostMountRefresh = (delayMs: number) => {
      if (mountSettleTimer !== undefined) {
        clearTimeout(mountSettleTimer);
      }
      mountSettleTimer = setTimeout(() => {
        mountSettleTimer = undefined;
        if (!disposed && rules.length > 0) {
          void refreshStatuses(rules, { forceReloadAll: true });
        }
      }, delayMs);
    };

    const onWsMain = (event: CustomEvent<any> | any) => {
      if (disposed || rules.length === 0) return;
      const detail = event?.detail ?? event;
      const cmd = detail?.cmd ?? detail?.data?.cmd;
      if (cmd === "unmount") {
        if (mountSettleTimer !== undefined) {
          clearTimeout(mountSettleTimer);
          mountSettleTimer = undefined;
        }
        mountWindowUntil = 0;
        void refreshStatuses(rules, { forceReloadAll: true });
        return;
      }
      if (cmd === "mount") {
        // SiYuan broadcasts `mount` before async `indexBox` finishes populating `blocktrees`/SQLite;
        // wait for `databaseIndexCommit` (with a 500ms fallback for empty/encrypted boxes) to avoid false-missing flash.
        mountWindowUntil = Date.now() + 8000;
        schedulePostMountRefresh(500);
        return;
      }
      if (cmd === "databaseIndexCommit" && Date.now() <= mountWindowUntil) {
        schedulePostMountRefresh(120);
      }
    };
    plugin.eventBus?.on?.("ws-main" as any, onWsMain);

    void (async () => {
      try {
        await ruleStore.init();
        if (disposed) return;
        unsubRules = ruleStore.subscribe(updated => {
          rules = [...updated];
          void refreshStatuses(rules);
        });
      } catch (cause) {
        if (!disposed) {
          rulesError = `${t("feature.childDocSorter.rules.loadFailed")} ${describeError(cause)}`;
        }
      } finally {
        if (!disposed) {
          initialLoading = false;
        }
      }
    })();

    return () => {
      disposed = true;
      if (mountSettleTimer !== undefined) {
        clearTimeout(mountSettleTimer);
        mountSettleTimer = undefined;
      }
      lookupAbort?.abort();
      plugin.eventBus?.off?.("ws-main" as any, onWsMain);
      unsubRules?.();
    };
  });
</script>

<div class="rules-section">
  <div class="rules-header">
    <div>
      <strong>{t("feature.childDocSorter.rules.title")}</strong>
      <div class="b3-label__text">{t("feature.childDocSorter.rules.help")}</div>
    </div>
    <div class="rules-actions">
      {#if missingRuleIDs.length > 0}
        <button
          type="button"
          class="b3-button b3-button--cancel omnikit-btn-danger-hover"
          disabled={controlsDisabled}
          onclick={pruneMissingRules}
        >
          {t("feature.childDocSorter.rules.pruneMissing", { count: missingRuleIDs.length })}
        </button>
      {/if}
      <button
        type="button"
        class="b3-button b3-button--outline omnikit-btn-subtle"
        disabled={controlsDisabled}
        onclick={() => refreshStatuses(rules, { forceReloadAll: true })}
      >
        {t("feature.childDocSorter.rules.refresh")}
      </button>
    </div>
  </div>

  {#if rulesError}<div class="notice notice--error" role="alert">{rulesError}</div>{/if}
  {#if rulesNotice}<div class="notice">{rulesNotice}</div>{/if}

  {#if initialLoading}
    <div class="empty-rules b3-label__text">{t("feature.childDocSorter.rules.loading")}</div>
  {:else if rules.length === 0}
    <div class="empty-rules b3-label__text">{t("feature.childDocSorter.rules.empty")}</div>
  {:else}
    <ul class="rules-list">
      {#each rules as rule (rule.blockID)}
        {@const status = ruleStatuses[rule.blockID]}
        <li
          class="rule-item"
          class:rule-missing={status?.exists === false && !status?.unavailable}
          class:rule-unavailable={Boolean(status?.unavailable)}
        >
          <div class="rule-main">
            <span class="kind-badge">
              {t(`feature.childDocSorter.rules.kind.${rule.targetKind}`)}
            </span>
            <span class="rule-path">
              {status ? status.displayPath : rule.rootID}
            </span>
            {#if status?.blockLabel}
              <span class="block-label">{status.blockLabel}</span>
            {/if}
            {#if status?.unavailable}
              <span class="unavailable-tag">{t("feature.childDocSorter.rules.unavailable")}</span>
            {:else if status?.exists === false}
              <span class="missing-tag">{t("feature.childDocSorter.rules.missing")}</span>
            {/if}
          </div>
          <button
            type="button"
            class="b3-button b3-button--cancel omnikit-btn-danger-hover"
            disabled={controlsDisabled}
            onclick={() => removeRule(rule.blockID)}
          >
            {t("feature.childDocSorter.rules.remove")}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style lang="scss">
  .rules-section {
    margin-top: 6px;
    padding-top: 12px;
    border-top: 1px solid var(--b3-border-color);
    display: grid;
    gap: 10px;
  }

  .rules-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;

    strong {
      font-size: 0.92rem;
      font-weight: 500;
      color: var(--b3-theme-on-background);
    }

    .b3-label__text {
      margin-top: 3px;
      font-size: 0.8rem;
      line-height: 1.45;
      color: var(--b3-theme-on-surface-light);
    }
  }

  .rules-actions {
    display: flex;
    align-items: center;
    gap: 8px;

    .b3-button {
      min-height: 28px;
      padding: 3px 12px;
      font-size: 12px;
    }
  }

  .notice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    border: 1px solid var(--b3-border-color);
    border-radius: var(--b3-border-radius, 6px);
    background: color-mix(in srgb, var(--b3-theme-on-surface) 4%, var(--b3-theme-surface));
    font-size: 12.5px;
  }

  .notice--error {
    color: var(--b3-card-error-color, var(--b3-theme-error));
    border-inline-start: 3px solid var(--b3-theme-error);
    background: var(--b3-card-error-background);
  }

  .empty-rules {
    padding: 10px 12px;
    border: 1px dashed var(--b3-border-color);
    border-radius: var(--b3-border-radius, 6px);
    font-size: 0.82rem;
  }

  .rules-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 6px;
  }

  .rule-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 11px;
    border: 1px solid var(--b3-border-color);
    border-radius: var(--b3-border-radius, 6px);
    background: var(--b3-theme-background);

    .b3-button {
      min-height: 27px;
      padding: 3px 10px;
      font-size: 12px;
      flex-shrink: 0;
    }
  }

  .rule-missing {
    border-style: dashed;
    opacity: 0.85;
  }

  .rule-unavailable {
    border-style: dashed;
  }

  .rule-main {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    min-width: 0;
  }

  .kind-badge {
    font-size: 0.74rem;
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--b3-theme-surface-lighter);
    color: var(--b3-theme-on-surface);
    white-space: nowrap;
  }

  .rule-path {
    font-size: 0.85rem;
    color: var(--b3-theme-on-background);
    word-break: break-all;
  }

  .block-label {
    font-size: 0.78rem;
    padding: 1px 6px;
    border-radius: 4px;
    border: 1px solid var(--b3-border-color);
    color: var(--b3-theme-on-surface-light);
    word-break: break-all;
  }

  .unavailable-tag {
    font-size: 0.75rem;
    color: var(--b3-theme-on-surface-light);
  }

  .missing-tag {
    font-size: 0.75rem;
    color: var(--b3-theme-error);
  }
</style>
