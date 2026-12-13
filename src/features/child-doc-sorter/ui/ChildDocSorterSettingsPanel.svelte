<script lang="ts">
  import { onMount, untrack } from "svelte";
  import type { Plugin } from "siyuan";
  import type { FeaturePhase } from "../../../core/framework/BaseFeature.ts";
  import { describeError } from "../../../core/host/describeError.ts";
  import type { JsonStore } from "../../../core/store/JsonStore.ts";
  import { SettingsConflictError, isSettingsConflictError } from "../../../core/store/SettingsConflictError.ts";
  import type { RegisterDraftParticipant } from "../../../ui/settings/DraftParticipant.ts";
  import {
    CHILD_DOC_SORTER_ID,
    defaultChildDocSorterConfig,
    parseChildDocSorterConfig,
    type ChildDocSorterConfig,
  } from "../policy/settings.ts";
  import AutoSortRulesSection from "./AutoSortRulesSection.svelte";

  interface Props {
    store: JsonStore<ChildDocSorterConfig>;
    plugin?: Plugin;
    runtimePhase: FeaturePhase | "configured";
    t: (key: string, values?: Record<string, string | number>) => string;
    registerDraft?: RegisterDraftParticipant;
    globalSaving?: boolean;
  }

  let { store, plugin, runtimePhase, t, registerDraft, globalSaving = false }: Props = $props();

  const sameConfig = (left: ChildDocSorterConfig, right: ChildDocSorterConfig): boolean =>
    left.unreferencedPosition === right.unreferencedPosition &&
    left.sameNotebookOnly === right.sameNotebookOnly &&
    left.autoEnableCustomSortMode === right.autoEnableCustomSortMode;

  const initial = untrack(() => ({ ...store.snapshot() }));

  let baseline = $state<ChildDocSorterConfig>({ ...initial });
  let draft = $state<ChildDocSorterConfig>({ ...initial });
  let busy = $state(false);
  let conflict = $state(false);
  let readOnly = $state(untrack(() => store.needsRecovery));
  let error = $state("");
  let notice = $state("");
  let dirty = $derived(!sameConfig(draft, baseline));

  function adopt(value: Readonly<ChildDocSorterConfig>): void {
    baseline = { ...value };
    draft = { ...value };
    conflict = false;
    error = "";
    notice = "";
  }

  function validateDraft(): void {
    parseChildDocSorterConfig($state.snapshot(draft));
  }

  function resetDraft(): void {
    draft = defaultChildDocSorterConfig();
    error = "";
    notice = "";
  }

  async function saveDraft(): Promise<void> {
    if (readOnly || conflict || !dirty) return;
    error = "";
    notice = "";
    try {
      const next = parseChildDocSorterConfig($state.snapshot(draft));
      const expected: ChildDocSorterConfig = { ...baseline };
      await store.update(current => {
        if (!sameConfig(current, expected)) {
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
      else if (!sameConfig(value, baseline)) conflict = true;
    });
    const unregister = registerDraft?.({
      id: CHILD_DOC_SORTER_ID,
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

<div class="omnikit-child-doc-sorter-settings">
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
  {/if}
  {#if runtimePhase !== "enabled" && runtimePhase !== "configured"}
    <div class="notice">{t("settings.disabledButEditable")}</div>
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
        {t("settings.discardReload")}
      </button>
    </div>
  {/if}

  <label class="row">
    <div>
      <strong>{t("feature.childDocSorter.settings.unreferencedPosition")}</strong>
      <div class="b3-label__text">{t("feature.childDocSorter.settings.unreferencedPositionHelp")}</div>
    </div>
    <select
      class="b3-select"
      bind:value={draft.unreferencedPosition}
      disabled={readOnly || busy || globalSaving}
    >
      <option value="bottom">{t("feature.childDocSorter.settings.positionBottom")}</option>
      <option value="top">{t("feature.childDocSorter.settings.positionTop")}</option>
    </select>
  </label>

  <label class="row">
    <div>
      <strong>{t("feature.childDocSorter.settings.sameNotebookOnly")}</strong>
      <div class="b3-label__text">{t("feature.childDocSorter.settings.sameNotebookOnlyHelp")}</div>
    </div>
    <input
      class="b3-switch"
      type="checkbox"
      bind:checked={draft.sameNotebookOnly}
      disabled={readOnly || busy || globalSaving}
    />
  </label>

  <label class="row">
    <div>
      <strong>{t("feature.childDocSorter.settings.autoEnableCustomSortMode")}</strong>
      <div class="b3-label__text">{t("feature.childDocSorter.settings.autoEnableCustomSortModeHelp")}</div>
    </div>
    <input
      class="b3-switch"
      type="checkbox"
      bind:checked={draft.autoEnableCustomSortMode}
      disabled={readOnly || busy || globalSaving}
    />
  </label>

  {#if error}<div class="notice notice--error" role="alert">{error}</div>{/if}
  {#if notice}<div class="notice">{notice}</div>{/if}

  {#if plugin}
    <AutoSortRulesSection {plugin} {t} {globalSaving} />
  {/if}
</div>

<style lang="scss">
  .omnikit-child-doc-sorter-settings {
    display: grid;
    gap: 8px;
  }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 0.6rem 0;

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

  .row + .row {
    border-top: 1px solid color-mix(in srgb, var(--b3-border-color) 75%, transparent);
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
    color: var(--b3-theme-on-surface-light);

    .b3-button {
      min-height: 28px;
      padding: 3px 12px;
      font-size: 12px;
    }
  }

  .notice--error {
    color: var(--b3-card-error-color, var(--b3-theme-error));
    border-inline-start: 3px solid var(--b3-theme-error);
    background: var(--b3-card-error-background);
  }
</style>
