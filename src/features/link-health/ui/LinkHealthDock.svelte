<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { getAllEditor } from "siyuan";
  import type { FeatureContext } from "../../../core/framework/FeatureContext.ts";
  import { isAbortError } from "../../../core/feedback/UiFeedback.ts";
  import { KernelClient } from "../../../core/host/KernelClient.ts";
  import { listEditorsSafe } from "../../../core/host/ProtyleAdapter.ts";
  import { describeError } from "../../../core/host/describeError.ts";
  import type { LinkHealthConfig, LinkHealthScope } from "../model/settings.ts";
  import type { BrokenReferenceItem, FilterCategory, NotebookSummary, ScanRequest, WorkspaceNotebookNotice } from "../model/types.ts";
  import { removeConvertedItems } from "../policy/dom.ts";
  import { buildScanReportMeta, formatLinkHealthMarkdownReport, formatScanReportScopeLabel, resolveScanTargetState, type ScanReportMeta } from "../policy/report.ts";
  import { linkHealthCoordinatorFor } from "../services/LinkHealthCoordinator.ts";
  import { LinkHealthScanner, MissingTargetDocumentError } from "../services/LinkHealthScanner.ts";
  import { PlainTextUnlinker } from "../services/PlainTextUnlinker.ts";
  import { openCopyableReportDialog, openUnlinkBatchConfirmDialog, type DialogLifecycleScope } from "./LinkHealthDialogs.ts";
  import LinkHealthFilterBar from "./LinkHealthFilterBar.svelte";
  import LinkHealthHeaderControls from "./LinkHealthHeaderControls.svelte";
  import LinkHealthResultCard from "./LinkHealthResultCard.svelte";
  import {
    buildLinkHealthReportLabels,
    formatBatchUnlinkNotification,
    formatSingleUnlinkNotification,
    formatWorkspaceNotebookNotice,
    jumpToLinkHealthBlock,
    matchesLinkHealthCategory,
    resolveCurrentActiveDocumentRootID,
    type TranslateFn,
  } from "./linkHealthViewHelpers.ts";

  let { context, t }: { context: FeatureContext; t: TranslateFn } = $props();

  const kernel = new KernelClient();
  const listOpenEditors = () => listEditorsSafe(getAllEditor, context.logger);
  const scanner = new LinkHealthScanner({ kernel, listOpenEditors });
  const unlinker = new PlainTextUnlinker({ kernel, listOpenEditors });
  const coordinator = untrack(() => linkHealthCoordinatorFor(context.plugin));
  const settingsStore = untrack(() => context.settings.store<LinkHealthConfig>("link-health"));

  let selectedScope = $state<LinkHealthScope>(untrack(() => settingsStore.snapshot().defaultScope));
  let selectedNotebookID = $state("");
  let pinnedDocumentRootID = $state<string | undefined>(undefined);
  let lockedDocumentTitle = $state<string | undefined>(undefined);
  let lastScanMeta = $state<ScanReportMeta | undefined>(undefined);
  let notebooks = $state<NotebookSummary[]>([]);
  let items = $state<BrokenReferenceItem[]>([]);
  let notice = $state<WorkspaceNotebookNotice>({ closedCount: 0, encryptedCount: 0 });
  let activeFilter = $state<FilterCategory>("all");
  let scanning = $state(false);
  let converting = $state(false);
  let hasScanned = $state(false);
  let statusMessage = $state("");
  let statusIsError = $state(false);

  let unmounted = false;
  let lastHandledRequestId = 0;
  let scanAbort: AbortController | undefined;
  let convertAbort: AbortController | undefined;
  const dockDisposers = new Set<() => void>();

  const dockScope: DialogLifecycleScope = {
    get active() {
      return !unmounted;
    },
    own(dispose: () => void) {
      dockDisposers.add(dispose);
      return () => dockDisposers.delete(dispose);
    },
  };

  let refCount = $derived(items.filter(item => item.kind === "broken-ref").length);
  let linkCount = $derived(items.filter(item => item.kind === "broken-link" || item.kind === "malformed-link").length);
  let embedAvCount = $derived(items.filter(item => item.kind === "broken-embed" || item.kind === "broken-av-ref").length);
  let filteredItems = $derived(items.filter(item => matchesLinkHealthCategory(item.kind, activeFilter)));
  let convertibleFilteredItems = $derived(filteredItems.filter(item => item.convertible));
  let workspaceNoticeText = $derived(formatWorkspaceNotebookNotice(notice, t));

  async function preloadNotebooks(): Promise<void> {
    try {
      const listed = await scanner.listNotebooks();
      if (unmounted) return;
      const openList = listed.notebooks.filter(nb => !nb.closed);
      notebooks = openList;
      notice = listed.notice;
      if (!selectedNotebookID && openList[0]) selectedNotebookID = openList[0].id;
    } catch {
      // Concrete scan errors surface when user starts a scan
    }
  }

  async function runScan(explicitRequest?: ScanRequest): Promise<void> {
    if (converting) return;
    scanAbort?.abort();
    const controller = new AbortController();
    scanAbort = controller;

    const resolved = resolveScanTargetState({
      selectedScope,
      pinnedDocumentRootID,
      explicitRequest,
      resolveActiveDocumentRootID: resolveCurrentActiveDocumentRootID,
    });
    selectedScope = resolved.scope;
    pinnedDocumentRootID = resolved.pinnedDocumentRootID;
    if (explicitRequest?.notebookID) selectedNotebookID = explicitRequest.notebookID;
    if (selectedScope !== "document" || !pinnedDocumentRootID) {
      lockedDocumentTitle = undefined;
    }

    const request: ScanRequest = {
      scope: selectedScope,
      rootID: resolved.rootID,
      notebookID: selectedScope === "notebook" ? (explicitRequest?.notebookID ?? selectedNotebookID) : undefined,
    };

    scanning = true;
    statusMessage = "";
    statusIsError = false;

    try {
      const result = await scanner.scan(request, controller.signal);
      if (controller.signal.aborted || unmounted) return;
      notebooks = [...result.notebooks];
      if (result.targetNotebookID) selectedNotebookID = result.targetNotebookID;
      else if (!selectedNotebookID && result.notebooks[0]) selectedNotebookID = result.notebooks[0].id;
      lockedDocumentTitle = result.targetDocTitle;
      lastScanMeta = buildScanReportMeta(result);
      items = [...result.items];
      notice = result.notice;
      hasScanned = true;
      coordinator.setLastResult(result);
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error) || unmounted) return;
      statusMessage =
        error instanceof MissingTargetDocumentError
          ? t("linkHealth.error.noActiveDocument")
          : t("linkHealth.error.scanFailed", { reason: describeError(error) });
      statusIsError = true;
    } finally {
      if (scanAbort === controller) scanning = false;
    }
  }

  function applyConvertedRemoval(convertedKeys: ReadonlySet<string>): void {
    if (convertedKeys.size === 0) return;
    items = removeConvertedItems(items, convertedKeys);
    const prev = coordinator.getLastResult();
    if (prev) coordinator.setLastResult({ ...prev, items });
  }

  async function unlinkSingleItem(item: BrokenReferenceItem): Promise<void> {
    if (!item.convertible || scanning || converting) return;
    convertAbort?.abort();
    const controller = new AbortController();
    convertAbort = controller;
    converting = true;

    try {
      const summary = await unlinker.convertToPlainText([item], controller.signal);
      if (controller.signal.aborted || unmounted) return;
      applyConvertedRemoval(summary.convertedKeys);
      const notification = formatSingleUnlinkNotification(summary, t);
      if (notification) context.feedback.notify(notification.message, notification.level);
    } finally {
      if (convertAbort === controller) converting = false;
    }
  }

  async function unlinkAllFiltered(): Promise<void> {
    const targets = [...convertibleFilteredItems];
    if (targets.length === 0 || scanning || converting) return;

    const confirmed = await openUnlinkBatchConfirmDialog(dockScope, {
      title: t("linkHealth.unlink.confirmTitle"),
      message: t("linkHealth.unlink.confirmMessage", { count: targets.length }),
      confirmText: t("common.confirm"),
      cancelText: t("common.cancel"),
    });
    if (!confirmed || unmounted) return;

    convertAbort?.abort();
    const controller = new AbortController();
    convertAbort = controller;
    converting = true;

    try {
      const summary = await unlinker.convertToPlainText(targets, controller.signal);
      if (controller.signal.aborted || unmounted) return;
      applyConvertedRemoval(summary.convertedKeys);
      const notification = formatBatchUnlinkNotification(summary, t);
      if (notification) context.feedback.notify(notification.message, notification.level);
    } finally {
      if (convertAbort === controller) converting = false;
    }
  }

  async function copyReport(): Promise<void> {
    if (filteredItems.length === 0 || !lastScanMeta) return;
    const scopeText = formatScanReportScopeLabel(lastScanMeta, t);
    const markdown = formatLinkHealthMarkdownReport(
      filteredItems,
      buildLinkHealthReportLabels(scopeText, filteredItems.length, t),
    );
    const copied = await context.feedback.copyable(markdown, t("linkHealth.report.copied"));
    if (!copied && !unmounted) {
      openCopyableReportDialog(dockScope, {
        title: t("linkHealth.report.dialogTitle"),
        hintText: t("linkHealth.report.dialogHint"),
        content: markdown,
      });
    }
  }

  onMount(() => {
    const unsubscribeTrigger = coordinator.subscribe(trigger => {
      if (trigger.requestId <= lastHandledRequestId) return;
      lastHandledRequestId = trigger.requestId;
      coordinator.markHandled(trigger.requestId);
      void runScan(trigger.request);
    });

    const pending = coordinator.consumePendingTrigger(lastHandledRequestId);
    if (pending) {
      lastHandledRequestId = pending.requestId;
      void runScan(pending.request);
    } else {
      const cached = coordinator.getLastResult();
      if (cached) {
        selectedScope = cached.scope;
        if (cached.targetNotebookID) selectedNotebookID = cached.targetNotebookID;
        lockedDocumentTitle = cached.targetDocTitle;
        lastScanMeta = buildScanReportMeta(cached);
        notebooks = [...cached.notebooks];
        items = [...cached.items];
        notice = cached.notice;
        hasScanned = true;
      } else {
        void preloadNotebooks();
      }
    }

    return () => {
      unmounted = true;
      unsubscribeTrigger();
      for (const dispose of [...dockDisposers]) dispose();
      dockDisposers.clear();
      scanAbort?.abort();
      convertAbort?.abort();
    };
  });
</script>

<section class="link-health">
  <LinkHealthHeaderControls
    {selectedScope}
    {selectedNotebookID}
    {lockedDocumentTitle}
    {notebooks}
    {hasScanned}
    totalCount={items.length}
    {scanning}
    {converting}
    {workspaceNoticeText}
    {statusMessage}
    {statusIsError}
    {t}
    onScan={() => runScan()}
    onScopeChange={nextScope => {
      selectedScope = nextScope;
      pinnedDocumentRootID = undefined;
      lockedDocumentTitle = undefined;
    }}
    onNotebookChange={nextNotebookID => {
      selectedNotebookID = nextNotebookID;
    }}
  />

  {#if hasScanned && items.length > 0}
    <LinkHealthFilterBar
      {activeFilter}
      totalCount={items.length}
      {refCount}
      {linkCount}
      {embedAvCount}
      convertibleCount={convertibleFilteredItems.length}
      filteredCount={filteredItems.length}
      busy={scanning || converting}
      {t}
      onSelectFilter={cat => (activeFilter = cat)}
      onUnlinkAll={() => unlinkAllFiltered()}
      onCopyReport={() => copyReport()}
    />
  {/if}

  {#if scanning}
    <div class="link-health__loading">
      <span class="link-health__spinner" aria-hidden="true"></span>
      <span>{t("linkHealth.state.scanning")}</span>
    </div>
  {:else if !hasScanned}
    <div class="link-health__empty-card">
      <p class="link-health__empty-text">{t("linkHealth.state.idle")}</p>
    </div>
  {:else if items.length === 0}
    <div class="link-health__empty-card link-health__empty-card--healthy">
      <p class="link-health__empty-text">{t("linkHealth.state.healthy")}</p>
    </div>
  {:else if filteredItems.length === 0}
    <div class="link-health__empty-card">
      <p class="link-health__empty-text">{t("linkHealth.state.filterEmpty")}</p>
    </div>
  {:else}
    <ul class="link-health__list">
      {#each filteredItems as item (item.key)}
        <LinkHealthResultCard
          {item}
          {converting}
          {t}
          onJump={blockID => jumpToLinkHealthBlock(context.plugin.app, blockID)}
          onUnlink={target => unlinkSingleItem(target)}
        />
      {/each}
    </ul>
  {/if}
</section>

<style>
  .link-health {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 2px;
  }
  .link-health__loading {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 24px 12px;
    color: var(--b3-theme-on-surface);
    font-size: 13px;
  }
  .link-health__empty-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 28px 16px;
    border: 1px dashed var(--b3-theme-surface-lighter);
    border-radius: 8px;
    color: var(--b3-theme-on-surface);
    opacity: 0.78;
    text-align: center;
  }
  .link-health__empty-card--healthy {
    border-style: solid;
    border-color: color-mix(in srgb, var(--b3-theme-primary) 25%, transparent);
    opacity: 1;
  }
  .link-health__empty-text {
    margin: 0;
    font-size: 12.5px;
  }
  .link-health__list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .link-health__spinner {
    display: inline-block;
    width: 12px;
    height: 12px;
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: 50%;
    animation: link-health-spin 0.75s linear infinite;
  }
  @keyframes link-health-spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
