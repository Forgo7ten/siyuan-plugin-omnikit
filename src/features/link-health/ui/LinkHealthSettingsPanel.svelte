<script lang="ts">
  import { onMount, untrack } from "svelte";
  import type { FeaturePhase } from "../../../core/framework/BaseFeature.ts";
  import { describeError } from "../../../core/host/describeError.ts";
  import type { JsonStore } from "../../../core/store/JsonStore.ts";
  import { SettingsConflictError, isSettingsConflictError } from "../../../core/store/SettingsConflictError.ts";
  import type { RegisterDraftParticipant } from "../../../ui/settings/DraftParticipant.ts";
  import {
    defaultLinkHealthConfig,
    parseLinkHealthConfig,
    type LinkHealthConfig,
  } from "../model/settings.ts";

  interface Props {
    store: JsonStore<LinkHealthConfig>;
    runtimePhase: FeaturePhase | "configured";
    t: (key: string, values?: Record<string, string | number>) => string;
    registerDraft?: RegisterDraftParticipant;
    globalSaving?: boolean;
  }

  let { store, runtimePhase, t, registerDraft, globalSaving = false }: Props = $props();
  const copy = (value: LinkHealthConfig): LinkHealthConfig => structuredClone(value);
  const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);
  const initial = untrack(() => copy(store.snapshot()));

  let baseline = $state(copy(initial));
  let draft = $state(copy(initial));
  let busy = $state(false);
  let conflict = $state(false);
  let readOnly = $state(untrack(() => store.needsRecovery));
  let error = $state("");
  let notice = $state("");
  let dirty = $derived(!same($state.snapshot(draft), $state.snapshot(baseline)));

  function adopt(value: Readonly<LinkHealthConfig>): void {
    const next = copy(value as LinkHealthConfig);
    baseline = next;
    draft = copy(next);
    conflict = false;
    error = "";
    notice = "";
  }

  function validateDraft(): void {
    parseLinkHealthConfig($state.snapshot(draft));
  }

  function resetDraft(): void {
    draft = defaultLinkHealthConfig();
    error = "";
    notice = "";
  }

  async function saveDraft(): Promise<void> {
    if (readOnly || conflict || !dirty) return;
    error = "";
    notice = "";
    try {
      const next = parseLinkHealthConfig($state.snapshot(draft));
      const expected = copy($state.snapshot(baseline));
      await store.update(current => {
        if (!same(current, expected)) {
          throw new SettingsConflictError(t("settings.concurrentChange"));
        }
        Object.assign(current, next);
      });
      adopt(store.snapshot());
    } catch (cause) {
      error = describeError(cause);
      if (isSettingsConflictError(cause)) conflict = true;
      throw cause;
    }
  }

  onMount(() => {
    const unsubscribe = store.subscribe(value => {
      readOnly = store.needsRecovery;
      if (!dirty) adopt(value);
      else if (!same(value, $state.snapshot(baseline))) conflict = true;
    });
    const unregister = registerDraft?.({
      id: "link-health",
      isDirty: () => dirty,
      validate: validateDraft,
      save: saveDraft,
      resetToDefaults: resetDraft,
      isReadOnly: () => readOnly,
      hasConflict: () => conflict,
    });
    return () => {
      unregister?.();
      unsubscribe();
    };
  });

  async function recoverSettings(): Promise<void> {
    if (busy || globalSaving) return;
    busy = true;
    error = "";
    try {
      await store.recoverWithBackup();
      readOnly = false;
      adopt(store.snapshot());
      notice = t("recovery.settingsOk");
    } catch (cause) {
      error = `${t("recovery.settingsFailed")} ${describeError(cause)}`;
    } finally {
      busy = false;
    }
  }
</script>

<div class="omnikit-link-health-settings">
  {#if readOnly}
    <div class="notice notice--error" role="alert">
      <strong>{t("recovery.settingsWarning")}</strong>
      <button
        type="button"
        class="b3-button b3-button--outline"
        disabled={busy || globalSaving}
        onclick={recoverSettings}
      >
        {t("recovery.settingsButton")}
      </button>
    </div>
  {:else if runtimePhase !== "enabled" && runtimePhase !== "unsupported" && runtimePhase !== "configured"}
    <p class="hint">{t("settings.featureDisabledNote")}</p>
  {/if}

  {#if conflict}
    <div class="notice notice--error" role="alert">
      <span>{t("settings.concurrentChange")}</span>
      <button
        type="button"
        class="b3-button b3-button--outline"
        disabled={busy || globalSaving}
        onclick={() => adopt(store.snapshot())}
      >
        {t("settings.reload")}
      </button>
    </div>
  {/if}

  {#if error}
    <p class="status status--error" role="alert">{error}</p>
  {:else if notice}
    <p class="status">{notice}</p>
  {/if}

  <label class="setting-row">
    <span class="setting-row__text">
      <span class="setting-row__title">{t("feature.linkHealth.settings.defaultScope")}</span>
      <small>{t("feature.linkHealth.settings.defaultScopeHelp")}</small>
    </span>
    <select
      class="b3-select"
      bind:value={draft.defaultScope}
      disabled={readOnly || busy || globalSaving}
    >
      <option value="workspace">{t("linkHealth.scope.workspace")}</option>
      <option value="document">{t("linkHealth.scope.document")}</option>
      <option value="notebook">{t("linkHealth.scope.notebook")}</option>
    </select>
  </label>
</div>

<style>
  .omnikit-link-health-settings {
    display: grid;
    gap: 12px;
  }
  .notice {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    justify-content: space-between;
    padding: 10px 12px;
    border-radius: 6px;
    background: var(--b3-theme-surface);
  }
  .notice--error {
    border: 1px solid var(--b3-theme-error);
  }
  .hint,
  .status {
    margin: 0;
    font-size: 12px;
    color: var(--b3-theme-on-surface);
  }
  .status--error {
    color: var(--b3-theme-error);
  }
  .setting-row {
    display: flex;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
    padding: 8px 0;
  }
  .setting-row__text {
    display: grid;
    gap: 2px;
  }
  .setting-row__title {
    font-weight: 500;
  }
  .setting-row small {
    color: var(--b3-theme-on-surface);
    opacity: 0.78;
  }
</style>
