import type { Plugin } from "siyuan";
import { isAbortError } from "../../core/feedback/UiFeedback.ts";
import { BaseFeature } from "../../core/framework/BaseFeature.ts";
import type { FeatureContext, FeatureMetadata } from "../../core/framework/FeatureContext.ts";
import type { FeatureScope } from "../../core/framework/FeatureScope.ts";
import type { KernelClient } from "../../core/host/KernelClient.ts";
import {
  flushProtyleTransactions,
  listEditorsSafe,
  resolveEditorRootID,
} from "../../core/host/ProtyleAdapter.ts";
import { describeError } from "../../core/host/describeError.ts";
import { createRuntimeId } from "../../core/host/id.ts";
import type { SettingsManager } from "../../core/store/SettingsManager.ts";
import { translate } from "../../i18n/translate.ts";
import { registerChildDocSorterMenus } from "./actions/menuContributions.ts";
import { formatManualOutcomeNotice } from "./actions/outcomeNotice.ts";
import { CHILD_DOC_SORTER_ID, type ChildDocSorterConfig } from "./policy/settings.ts";
import { isValidBlockID } from "./policy/menuGate.ts";
import { AutoSortWatcher } from "./runtime/AutoSortWatcher.ts";
import { resolveBlocksMeta } from "./services/BlockMetaResolver.ts";
import {
  ChildDocOrganizerService,
  DocumentBusyError,
  DocumentNotFoundError,
  type OrganizeScopeSpec,
} from "./services/ChildDocOrganizerService.ts";
import {
  getOrCreateAutoSortRuleStore,
  type AutoSortRuleStore,
  type AutoSortTargetKind,
} from "./store/AutoSortRuleStore.ts";

export interface ChildDocSorterDeps {
  kernel: KernelClient;
  ruleStore?: AutoSortRuleStore;
  debounceMs?: number;
  getGlobalFileTreeSort?: () => number | undefined;
  getOpenEditors?: () => unknown[];
}

export class ChildDocSorterFeature extends BaseFeature {
  static readonly ID = CHILD_DOC_SORTER_ID;

  private readonly kernel: KernelClient;
  private readonly injectedRuleStore?: AutoSortRuleStore;
  private readonly debounceMs?: number;
  private readonly getGlobalFileTreeSort?: () => number | undefined;
  private readonly getOpenEditors: () => unknown[];

  constructor(
    private readonly plugin: Plugin,
    private readonly settingsManager: SettingsManager,
    deps: ChildDocSorterDeps,
  ) {
    const meta: FeatureMetadata = {
      id: CHILD_DOC_SORTER_ID,
      title: translate(plugin.i18n as Record<string, unknown>, "feature.childDocSorter.title"),
      description: translate(plugin.i18n as Record<string, unknown>, "feature.childDocSorter.description"),
      category: "document",
      icon: "iconSort",
      defaultEnabled: true,
      frontends: ["all"],
      minimumAppVersion: "3.8.4",
    };
    super(meta);
    this.kernel = deps.kernel;
    this.injectedRuleStore = deps.ruleStore;
    this.debounceMs = deps.debounceMs;
    this.getGlobalFileTreeSort = deps.getGlobalFileTreeSort;
    this.getOpenEditors = deps.getOpenEditors ?? (() => []);
  }

  private t = (key: string, values?: Record<string, string | number>): string => {
    return translate(this.plugin.i18n as Record<string, unknown>, key, values);
  };

  private config(): ChildDocSorterConfig {
    return this.settingsManager.getFeature<ChildDocSorterConfig>(CHILD_DOC_SORTER_ID);
  }

  private async flushMatchingOpenEditors(targetDocIDs: readonly string[]): Promise<void> {
    if (targetDocIDs.length === 0) return;
    const targetSet = new Set(targetDocIDs);
    const editors = listEditorsSafe(this.getOpenEditors);
    for (const editor of editors) {
      const rootID = resolveEditorRootID(editor);
      if (rootID && targetSet.has(rootID)) {
        try {
          await flushProtyleTransactions(editor);
        } catch {
          // Non-fatal if host editor does not expose pending transaction flushing.
        }
      }
    }
  }

  protected override async onEnable(ctx: FeatureContext, scope: FeatureScope): Promise<void> {
    const ruleStore = this.injectedRuleStore ?? getOrCreateAutoSortRuleStore(this.plugin);
    await ruleStore.init();
    if (!scope.active) return;

    const organizer = new ChildDocOrganizerService(
      this.kernel,
      () => this.config(),
      ctx.logger,
      {
        getGlobalFileTreeSort: this.getGlobalFileTreeSort,
        flushOpenEditors: docIDs => this.flushMatchingOpenEditors(docIDs),
      },
    );

    const watcher = new AutoSortWatcher(scope, ruleStore, organizer, {
      kernel: this.kernel,
      logger: ctx.logger,
      debounceMs: this.debounceMs,
      getOpenEditors: this.getOpenEditors,
    });

    const bus = ctx.plugin.eventBus;
    bus.on("ws-main" as any, watcher.handleWsMain);
    bus.on("loaded-protyle-static" as any, watcher.observeEditor);
    bus.on("loaded-protyle-dynamic" as any, watcher.observeEditor);
    bus.on("destroy-protyle" as any, watcher.unobserveEditor);
    scope.own(() => {
      bus.off("ws-main" as any, watcher.handleWsMain);
      bus.off("loaded-protyle-static" as any, watcher.observeEditor);
      bus.off("loaded-protyle-dynamic" as any, watcher.observeEditor);
      bus.off("destroy-protyle" as any, watcher.unobserveEditor);
    });

    watcher.observeOpenEditors();
    void watcher.warmUpRuleAvMappings();

    const runWithStatus = async <T>(work: () => Promise<T>): Promise<T | undefined> => {
      const taskID = createRuntimeId("child-doc-sort");
      ctx.statusBar?.update(taskID, this.t("childDocSorter.statusRunning"));
      try {
        return await work();
      } catch (error) {
        if (!scope.active || isAbortError(error)) return undefined;
        if (error instanceof DocumentBusyError) {
          ctx.feedback.notify(this.t("childDocSorter.alreadyRunning"), "info");
          return undefined;
        }
        const msg = error instanceof DocumentNotFoundError
          ? this.t("childDocSorter.docNotFound")
          : this.t("childDocSorter.failed", { reason: describeError(error) });
        ctx.feedback.notify(msg, "error");
        ctx.logger.error("子文档排序操作失败", error);
        return undefined;
      } finally {
        ctx.statusBar?.clear(taskID);
      }
    };

    const runManualSingleDoc = async (
      docID: string,
      move: boolean,
      targetScope: OrganizeScopeSpec,
    ): Promise<void> => {
      // Only update watcher's full-document AV map when both the manual run AND the active auto rule
      // cover the entire document; partial block/AV manual runs must never overwrite `scopedAvIDsByDoc`.
      const shouldSyncDocAvMap =
        targetScope.type === "document" && ruleStore.get(docID)?.targetKind === "document";
      const summary = await runWithStatus(() =>
        organizer.organizeDocument(docID, {
          move,
          scope: targetScope,
          mode: "manual",
          signal: scope.signal,
          ...(shouldSyncDocAvMap ? { onDiscoveredAvIDs: watcher.recordDiscoveredAvIDs } : {}),
        }),
      );
      if (summary && scope.active) {
        ctx.feedback.notify(formatManualOutcomeNotice(this.t, summary, { move }), "info");
      }
    };

    const toggleAutoBinding = async (params: {
      blockID: string;
      rootID: string;
      notebookID?: string;
      targetKind: AutoSortTargetKind;
      avID?: string;
    }): Promise<void> => {
      const removing = ruleStore.has(params.blockID);
      try {
        if (removing) {
          await ruleStore.remove(params.blockID);
          const remainingChildRules = params.targetKind === "document"
            ? ruleStore.countChildRulesInRoot(params.rootID)
            : 0;
          const msg = remainingChildRules > 0
            ? this.t("childDocSorter.autoDisabledRemainingBlocks", { count: remainingChildRules })
            : this.t("childDocSorter.autoDisabled");
          ctx.feedback.notify(msg, "info");
          return;
        }
        let notebookID = isValidBlockID(params.notebookID) ? params.notebookID : undefined;
        if (!notebookID) {
          const metaMap = await resolveBlocksMeta(this.kernel, [params.rootID], {
            signal: scope.signal,
            logger: ctx.logger,
          }).catch(() => undefined);
          const box = metaMap?.get(params.rootID)?.box;
          if (isValidBlockID(box)) notebookID = box;
        }
        await ruleStore.upsert({
          ...params,
          ...(notebookID ? { notebookID } : {}),
        });
        ctx.feedback.notify(this.t("childDocSorter.autoEnabled"), "info");
        await this.flushMatchingOpenEditors([params.rootID]);
        watcher.scheduleRoot(params.rootID, 50);
      } catch (error) {
        if (!scope.active || isAbortError(error)) return;
        const prefixKey = removing
          ? "feature.childDocSorter.rules.removeFailed"
          : "childDocSorter.autoSaveFailed";
        ctx.feedback.notify(`${this.t(prefixKey)} ${describeError(error)}`, "error");
      }
    };

    registerChildDocSorterMenus(ctx.menus, scope, {
      t: this.t,
      ruleStore,
      runManualSingleDoc,
      toggleAutoBinding,
    });
  }
}
