import { isAbortError } from "../../../core/feedback/UiFeedback.ts";
import type { FeatureScope } from "../../../core/framework/FeatureScope.ts";
import type { KernelClient } from "../../../core/host/KernelClient.ts";
import type { Logger } from "../../../core/host/Logger.ts";
import { isProtyleReadOnly, listEditorsSafe, resolveWysiwygElement } from "../../../core/host/ProtyleAdapter.ts";
import { isValidBlockID } from "../policy/menuGate.ts";
import { resolveBlocksMeta } from "../services/BlockMetaResolver.ts";
import { fetchBlockDomsByIDs, scanBlockDomStream } from "../services/BlockReferenceExtractor.ts";
import type {
  ChildDocOrganizerService,
  OrganizeScopeSpec,
} from "../services/ChildDocOrganizerService.ts";
import type { AutoSortRule, AutoSortRuleStore } from "../store/AutoSortRuleStore.ts";

export const DEFAULT_AUTO_SORT_DEBOUNCE_MS = 500;

/**
 * Purely visual/non-content operations in SiYuan `transactions` that never alter
 * block references or AttributeView row/view ordering.
 */
const IGNORED_TX_ACTIONS = new Set([
  "foldHeading",
  "unfoldHeading",
  "doUpdateUpdated",
  "addFlashcards",
  "removeFlashcards",
  "setAttrViewName",
  "setAttrViewColWidth",
  "setAttrViewColsWidth",
  "setAttrViewColAlign",
  "setAttrViewColWrap",
  "setAttrViewColHidden",
  "setAttrViewColPin",
  "setAttrViewColIcon",
  "setAttrViewColDesc",
  "setAttrViewColAttributePanelVisibility",
  "setAttrViewCustomColors",
  "setAttrViewConditionalColors",
  "setAttrViewCardSize",
  "setAttrViewCardWidth",
  "setAttrViewCardLayout",
  "setAttrViewCardAspectRatio",
  "setAttrViewCardAspectRatioValue",
  "setAttrViewCoverFrom",
  "setAttrViewCoverFromAssetKeyID",
  "setAttrViewCardCoverPosition",
  "setAttrViewFitImage",
  "setAttrViewDisplayFieldName",
  "setAttrViewDisplayEmptyFields",
  "setAttrViewFillColBackgroundColor",
  "setAttrViewShowRelationIcon",
  "setAttrViewShowIcon",
  "setAttrViewWrapField",
  "hideAttrViewName",
  "foldAttrViewGroup",
  "foldAttrViewGroups",
  "syncAttrViewTableColWidth",
]);

function isDocSortModeOnlyAttrUpdate(op: any): boolean {
  if (op?.action !== "updateAttrs") return false;
  const oldAttrs = op.data?.old;
  const newAttrs = op.data?.new;
  if (!oldAttrs || typeof oldAttrs !== "object" || !newAttrs || typeof newAttrs !== "object") {
    return false;
  }
  const allKeys = new Set([...Object.keys(oldAttrs), ...Object.keys(newAttrs)]);
  let hasSortModeDiff = false;
  for (const key of allKeys) {
    if (key === "updated") continue;
    if (oldAttrs[key] === newAttrs[key]) continue;
    if (key === "custom-sy-subdoc-sort-mode") {
      hasSortModeDiff = true;
    } else {
      return false;
    }
  }
  return hasSortModeDiff;
}

function isIgnoredTxOp(op: any): boolean {
  const action = typeof op?.action === "string" ? op.action : "";
  return IGNORED_TX_ACTIONS.has(action) || isDocSortModeOnlyAttrUpdate(op);
}

function transactionsHaveRelevantOp(txList: readonly any[]): boolean {
  for (const tx of txList) {
    if (!tx || typeof tx !== "object") continue;
    const ops: any[] = Array.isArray(tx.doOperations) ? tx.doOperations : [];
    for (const op of ops) {
      if (!op || typeof op !== "object") continue;
      if (!isIgnoredTxOp(op)) {
        return true;
      }
    }
  }
  return false;
}

export interface RuleIndex {
  byBlockID: ReadonlyMap<string, AutoSortRule>;
  byRootID: ReadonlyMap<string, readonly AutoSortRule[]>;
  /**
   * Parent document IDs that have at least one `"document"` or `"block"` rule.
   * Documents that ONLY have `"av"` database rules are excluded here so ordinary paragraph typing
   * (`savedoc` / `context.rootIDs`) never triggers unnecessary background scans.
   */
  proseSensitiveRoots: ReadonlySet<string>;
  byAvID: ReadonlyMap<string, readonly AutoSortRule[]>;
  scopedAvToRoots: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * Pure classifier extracting candidate parent document `rootID`s affected by a `ws-main` event.
 * Returns an empty array in O(1) when no auto-sort rules are active or when the event is unrelated
 * (including filetree `moveDocs` / `sort` / `docSortModeChanged` broadcasts from our own organizer calls).
 */
export function matchWsMainAffectedRoots(detail: any, index: RuleIndex): string[] {
  if (index.byBlockID.size === 0 || !detail || typeof detail !== "object") {
    return [];
  }

  const cmd: unknown = detail.cmd ?? detail.data?.cmd;
  const data: any = detail.data;
  const affected = new Set<string>();
  // Legacy callers/tests that omit `proseSensitiveRoots` fall back to `byRootID`.
  const proseRoots: { has(id: string): boolean } = index.proseSensitiveRoots ?? index.byRootID;
  const avRootMap = index.scopedAvToRoots ?? (index as any).docOwnedAvToRoots;

  const addRootsForAv = (avID: unknown): void => {
    if (!isValidBlockID(avID)) return;
    const directRules = index.byAvID.get(avID);
    if (directRules) {
      for (const r of directRules) affected.add(r.rootID);
    }
    const docRoots = avRootMap?.get(avID);
    if (docRoots) {
      for (const rootID of docRoots) affected.add(rootID);
    }
  };

  switch (cmd) {
    case "transactions": {
      const txList: any[] = Array.isArray(data) ? data : [];
      let anyRelevantOp = false;

      for (const tx of txList) {
        if (!tx || typeof tx !== "object") continue;
        const ops: any[] = Array.isArray(tx.doOperations) ? tx.doOperations : [];
        let hasRelevantOp = false;

        for (const op of ops) {
          if (!op || typeof op !== "object") continue;
          if (isIgnoredTxOp(op)) continue;
          hasRelevantOp = true;
          anyRelevantOp = true;

          if (op.avID) {
            addRootsForAv(op.avID);
          }

          for (const candidateBlockID of [op.id, op.parentID, op.blockID]) {
            if (isValidBlockID(candidateBlockID)) {
              const matchedRule = index.byBlockID.get(candidateBlockID);
              if (matchedRule) affected.add(matchedRule.rootID);
              if (proseRoots.has(candidateBlockID)) affected.add(candidateBlockID);
            }
          }

          if (isValidBlockID(op.rootID) && proseRoots.has(op.rootID)) {
            affected.add(op.rootID);
          }
        }

        if (hasRelevantOp && isValidBlockID(tx.rootID) && proseRoots.has(tx.rootID)) {
          affected.add(tx.rootID);
        }
      }

      if (anyRelevantOp && Array.isArray(detail.context?.rootIDs)) {
        for (const rootID of detail.context.rootIDs) {
          if (isValidBlockID(rootID) && proseRoots.has(rootID)) {
            affected.add(rootID);
          }
        }
      }
      break;
    }

    case "savedoc": {
      const docID = data?.rootID;
      const sources = data?.sources;
      if (isValidBlockID(docID) && proseRoots.has(docID)) {
        if (!Array.isArray(sources) || sources.length === 0 || transactionsHaveRelevantOp(sources)) {
          affected.add(docID);
        }
      }
      if (Array.isArray(sources)) {
        for (const tx of sources) {
          const ops: any[] = Array.isArray(tx?.doOperations) ? tx.doOperations : [];
          for (const op of ops) {
            if (!op || typeof op !== "object" || isIgnoredTxOp(op)) continue;
            if (op.avID) {
              addRootsForAv(op.avID);
            }
            for (const candidateBlockID of [op.id, op.parentID, op.blockID]) {
              if (isValidBlockID(candidateBlockID)) {
                const matchedRule = index.byBlockID.get(candidateBlockID);
                if (matchedRule) affected.add(matchedRule.rootID);
              }
            }
          }
        }
      }
      break;
    }

    case "syncMergeResult": {
      const upserted = data?.upsertRootIDs;
      if (Array.isArray(upserted)) {
        for (const id of upserted) {
          if (isValidBlockID(id) && index.byRootID.has(id)) {
            affected.add(id);
          }
        }
      }
      break;
    }

    case "reloaddoc":
    case "reload": {
      const docID = typeof data === "string" ? data : data?.id;
      if (isValidBlockID(docID) && index.byRootID.has(docID)) {
        affected.add(docID);
      }
      break;
    }

    default:
      break;
  }

  return [...affected];
}

const AV_ID_IN_MARKDOWN_RE = /data-av-id=["'](\d{14}-[a-zA-Z0-9]{7})["']/g;

export interface AutoSortWatcherOptions {
  kernel?: KernelClient;
  logger?: Logger;
  debounceMs?: number;
  getOpenEditors?: () => unknown[];
}

export class AutoSortWatcher {
  private byBlockID = new Map<string, AutoSortRule>();
  private byRootID = new Map<string, AutoSortRule[]>();
  private proseSensitiveRoots = new Set<string>();
  private byAvID = new Map<string, AutoSortRule[]>();
  private readonly scopedAvIDsByDoc = new Map<string, Set<string>>();
  private scopedAvToRoots = new Map<string, Set<string>>();

  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private observedWysiwyg = new WeakMap<Element, MutationObserver>();
  private readonly activeObservers = new Set<MutationObserver>();
  private warmUpInFlight?: Promise<void>;
  private warmUpQueued = false;
  private mountRetryTimer?: ReturnType<typeof setTimeout>;

  private readonly kernel?: KernelClient;
  private readonly logger?: Logger;
  private readonly debounceMs: number;
  private readonly getOpenEditors?: () => unknown[];

  constructor(
    private readonly scope: FeatureScope,
    private readonly ruleStore: AutoSortRuleStore,
    private readonly organizer: ChildDocOrganizerService,
    options?: AutoSortWatcherOptions,
  ) {
    this.kernel = options?.kernel;
    this.logger = options?.logger;
    this.debounceMs = options?.debounceMs ?? DEFAULT_AUTO_SORT_DEBOUNCE_MS;
    this.getOpenEditors = options?.getOpenEditors;

    this.rebuildIndex(this.ruleStore.snapshot());
    const unsub = this.ruleStore.subscribe(rules => {
      this.rebuildIndex(rules);
      if (this.byBlockID.size > 0) {
        this.observeOpenEditors();
      } else {
        this.disconnectAllObservers();
      }
    });
    this.scope.own(unsub);
    this.scope.own(() => {
      this.clearAllTimers();
      this.disconnectAllObservers();
    });
  }

  private clearAllTimers(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    if (this.mountRetryTimer !== undefined) {
      clearTimeout(this.mountRetryTimer);
      this.mountRetryTimer = undefined;
    }
  }

  private disconnectAllObservers(): void {
    for (const obs of this.activeObservers) {
      obs.disconnect();
    }
    this.activeObservers.clear();
    this.observedWysiwyg = new WeakMap();
  }

  private rebuildIndex(rules: readonly AutoSortRule[]): void {
    const nextByBlock = new Map<string, AutoSortRule>();
    const nextByRoot = new Map<string, AutoSortRule[]>();
    const nextProseRoots = new Set<string>();
    const nextByAv = new Map<string, AutoSortRule[]>();

    for (const rule of rules) {
      nextByBlock.set(rule.blockID, rule);

      const rootList = nextByRoot.get(rule.rootID) ?? [];
      rootList.push(rule);
      nextByRoot.set(rule.rootID, rootList);

      if (rule.targetKind === "document" || rule.targetKind === "block") {
        nextProseRoots.add(rule.rootID);
      }

      if (rule.avID) {
        const avList = nextByAv.get(rule.avID) ?? [];
        avList.push(rule);
        nextByAv.set(rule.avID, avList);
      }
    }

    for (const docID of [...this.scopedAvIDsByDoc.keys()]) {
      if (!nextProseRoots.has(docID)) {
        this.scopedAvIDsByDoc.delete(docID);
      }
    }

    this.byBlockID = nextByBlock;
    this.byRootID = nextByRoot;
    this.proseSensitiveRoots = nextProseRoots;
    this.byAvID = nextByAv;
    this.rebuildScopedAvReverseMap();
  }

  private rebuildScopedAvReverseMap(): void {
    const reverse = new Map<string, Set<string>>();
    for (const [docID, avSet] of this.scopedAvIDsByDoc) {
      if (!this.proseSensitiveRoots.has(docID)) continue;
      for (const avID of avSet) {
        let roots = reverse.get(avID);
        if (!roots) {
          roots = new Set<string>();
          reverse.set(avID, roots);
        }
        roots.add(docID);
      }
    }
    this.scopedAvToRoots = reverse;
  }

  recordDiscoveredAvIDs = (docID: string, avIDs: readonly string[]): void => {
    if (!this.proseSensitiveRoots.has(docID)) return;
    this.scopedAvIDsByDoc.set(docID, new Set(avIDs.filter(isValidBlockID)));
    this.rebuildScopedAvReverseMap();
  };

  /**
   * Handles AttributeView DOM refreshes (`refreshAttributeView` from `/api/av/setAttrViewGroup`,
   * `setAttrViewSorts`, `addAttributeViewBlocks`, etc.) or active view switches (`custom-sy-av-view`)
   * that bypass `ws-main`.
   */
  handleAvRefresh = (avID: string, blockID?: string): void => {
    if (!this.scope.active || this.byBlockID.size === 0) return;
    const roots = new Set<string>();

    if (isValidBlockID(blockID)) {
      const rule = this.byBlockID.get(blockID);
      if (rule) roots.add(rule.rootID);
    }

    if (isValidBlockID(avID)) {
      const avRules = this.byAvID.get(avID);
      if (avRules) {
        for (const r of avRules) roots.add(r.rootID);
      }
      const docRoots = this.scopedAvToRoots.get(avID);
      if (docRoots) {
        for (const rootID of docRoots) roots.add(rootID);
      }
    }

    for (const rootID of roots) {
      this.scheduleRoot(rootID);
    }
  };

  /**
   * Attaches a narrow attribute-only `MutationObserver` (`data-render`)
   * to a non-lite Protyle editor's `.protyle-wysiwyg` root.
   * Checks `isProtyleReadOnly` dynamically on each mutation so documents opened in locked/read-only mode
   * and subsequently unlocked via the breadcrumb lock icon (`enableProtyle`) are still observed.
   */
  observeEditor = (editorOrEvent: unknown): void => {
    if (!this.scope.active || this.byBlockID.size === 0 || typeof MutationObserver === "undefined") return;
    const raw = editorOrEvent as any;
    const protyleRef = raw?.detail?.protyle ?? raw?.protyle ?? raw;
    if (protyleRef?.lite || raw?.lite) return;
    if (protyleRef?.element?.getAttribute?.("disabled-forever") === "true") return;
    const wysiwyg = resolveWysiwygElement(editorOrEvent);
    if (!wysiwyg || this.observedWysiwyg.has(wysiwyg)) return;

    const observer = new MutationObserver(records => {
      if (!this.scope.active || this.byBlockID.size === 0) return;
      if (isProtyleReadOnly(protyleRef)) return;
      for (const record of records) {
        if (record.type !== "attributes" || record.attributeName !== "data-render") continue;
        // Initial mount transitions `null -> "true"`; only re-renders have `oldValue === "true"`.
        if (record.oldValue !== "true") continue;

        const target = record.target as Element | null;
        if (!target || typeof target.getAttribute !== "function") continue;
        if (target.getAttribute("data-type") !== "NodeAttributeView") continue;

        // Ignore transient previews rendered inside `NodeBlockQueryEmbed` / `.protyle-wysiwyg__embed`.
        const embedAncestor = typeof (target as any).closest === "function"
          ? (target as any).closest(
              '[data-type="NodeBlockQueryEmbed"], [data-type="NodeQueryEmbed"], .protyle-wysiwyg__embed',
            )
          : null;
        if (embedAncestor && embedAncestor !== wysiwyg) continue;
        let cur = (target as any).parentElement ?? null;
        let insideEmbed = false;
        while (cur && cur !== wysiwyg) {
          const dt = cur.getAttribute?.("data-type") ?? "";
          const cls = cur.getAttribute?.("class") ?? "";
          if (
            dt === "NodeBlockQueryEmbed" ||
            dt === "NodeQueryEmbed" ||
            (typeof cls === "string" && cls.split(/\s+/).includes("protyle-wysiwyg__embed"))
          ) {
            insideEmbed = true;
            break;
          }
          cur = cur.parentElement ?? null;
        }
        if (insideEmbed) continue;

        const avID = target.getAttribute("data-av-id") ?? "";
        const blockID = target.getAttribute("data-node-id") ?? undefined;
        if (isValidBlockID(avID)) {
          this.handleAvRefresh(avID, blockID);
        }
      }
    });

    observer.observe(wysiwyg, {
      subtree: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ["data-render"],
    });
    this.observedWysiwyg.set(wysiwyg, observer);
    this.activeObservers.add(observer);
  };

  unobserveEditor = (editorOrEvent: unknown): void => {
    const wysiwyg = resolveWysiwygElement(editorOrEvent);
    if (!wysiwyg) return;
    const observer = this.observedWysiwyg.get(wysiwyg);
    if (!observer) return;
    observer.disconnect();
    this.observedWysiwyg.delete(wysiwyg);
    this.activeObservers.delete(observer);
  };

  observeOpenEditors(): void {
    if (!this.scope.active || this.byBlockID.size === 0) return;
    const editors = listEditorsSafe(this.getOpenEditors, this.logger);
    for (const ed of editors) {
      this.observeEditor(ed);
    }
  }

  /**
   * Read-only warm-up for active rules (run on cold start and after notebook `mount` / unlock):
   * 1. Reconciles child blocks (`av` / `block`) moved across documents and backfills `notebookID`;
   * 2. Populates `scopedAvToRoots` for `"document"` and `"block"` rules using read-only SQL / BlockDOM scans
   *    WITHOUT calling `renderAttributeView`, `moveDocsByID`, or `setSort`.
   */
  async warmUpRuleAvMappings(): Promise<void> {
    if (!this.scope.active || !this.kernel) return;
    if (this.warmUpInFlight) {
      this.warmUpQueued = true;
      return this.warmUpInFlight;
    }

    const runLoop = async (): Promise<void> => {
      do {
        this.warmUpQueued = false;
        await this.performWarmUpPass();
      } while (this.warmUpQueued && this.scope.active);
    };

    const task = runLoop().finally(() => {
      if (this.warmUpInFlight === task) {
        this.warmUpInFlight = undefined;
      }
    });
    this.warmUpInFlight = task;
    return task;
  }

  private async performWarmUpPass(): Promise<void> {
    if (!this.scope.active || !this.kernel) return;
    const rules = this.ruleStore.snapshot();
    if (rules.length === 0) return;

    const signal = this.scope.signal;
    try {
      const liveMeta = await resolveBlocksMeta(
        this.kernel,
        rules.map(r => r.blockID),
        { signal, logger: this.logger },
      );
      if (!this.scope.active) return;

      const locationUpdates = new Map<string, { rootID?: string; notebookID?: string }>();
      for (const rule of rules) {
        const meta = liveMeta.get(rule.blockID);
        if (!meta) continue;
        const nextRoot = rule.targetKind !== "document" && meta.rootID !== rule.rootID
          ? meta.rootID
          : undefined;
        const nextBox = meta.box && meta.box !== rule.notebookID ? meta.box : undefined;
        if (nextRoot || nextBox) {
          locationUpdates.set(rule.blockID, {
            ...(nextRoot ? { rootID: nextRoot } : {}),
            ...(nextBox ? { notebookID: nextBox } : {}),
          });
        }
      }
      if (locationUpdates.size > 0) {
        await this.ruleStore.syncRuleLocations(locationUpdates).catch(() => undefined);
      }

      if (!this.scope.active) return;
      const refreshedRules = this.ruleStore.snapshot();
      const docRuleIDs = refreshedRules
        .filter(r => r.targetKind === "document" && liveMeta.has(r.blockID))
        .map(r => r.rootID);

      // 1. Fast chunked read-only SQL lookup for `av` blocks inside document-level rules.
      const unindexedDocIDs = new Set<string>(docRuleIDs);
      if (docRuleIDs.length > 0) {
        const avByDoc = new Map<string, Set<string>>();
        let sqlSucceeded = true;
        for (let offset = 0; offset < docRuleIDs.length; offset += 64) {
          if (signal.aborted) return;
          const chunk = docRuleIDs.slice(offset, offset + 64);
          const inList = chunk.map(id => `'${id}'`).join(", ");
          const limit = Math.max(512, chunk.length * 32);
          const stmt = `SELECT root_id, markdown FROM blocks WHERE type = 'av' AND root_id IN (${inList}) LIMIT ${limit}`;
          try {
            const sqlRes = await this.kernel.post<Array<{ root_id?: string; markdown?: string }>>(
              "/api/query/sql",
              { stmt, mode: "readonly" },
              { signal },
            );
            if (Array.isArray(sqlRes.data)) {
              for (const row of sqlRes.data) {
                if (!row || !isValidBlockID(row.root_id) || typeof row.markdown !== "string") continue;
                let set = avByDoc.get(row.root_id);
                if (!set) {
                  set = new Set<string>();
                  avByDoc.set(row.root_id, set);
                }
                for (const m of row.markdown.matchAll(AV_ID_IN_MARKDOWN_RE)) {
                  if (isValidBlockID(m[1])) set.add(m[1]);
                }
              }
            }
          } catch (error) {
            if (!this.scope.active || isAbortError(error)) return;
            sqlSucceeded = false;
            break;
          }
        }
        if (sqlSucceeded) {
          for (const [docID, avSet] of avByDoc) {
            this.recordDiscoveredAvIDs(docID, [...avSet]);
            unindexedDocIDs.delete(docID);
          }
          // Documents indexed in SQLite (`indexedInSql === true`) that had zero `av` rows genuinely contain no databases.
          for (const docID of [...unindexedDocIDs]) {
            const meta = liveMeta.get(docID);
            if (meta?.indexedInSql) {
              this.recordDiscoveredAvIDs(docID, []);
              unindexedDocIDs.delete(docID);
            }
          }
        }
      }

      // 2. Scan BlockDOMs for container `block` rules (which may wrap nested AVs) and any unmapped doc rules.
      const rootsNeedingDomScan = new Map<string, { box: string; restrictBlockIDs?: Set<string> }>();
      for (const docID of unindexedDocIDs) {
        if (this.scopedAvIDsByDoc.has(docID)) continue;
        const meta = liveMeta.get(docID);
        if (meta?.box) {
          rootsNeedingDomScan.set(docID, { box: meta.box });
        }
      }

      for (const rule of refreshedRules) {
        if (rule.targetKind !== "block") continue;
        const hasDocLevel = refreshedRules.some(
          r => r.rootID === rule.rootID && r.targetKind === "document",
        );
        if (hasDocLevel) continue;
        const meta = liveMeta.get(rule.blockID);
        if (!meta?.box) continue;
        let entry = rootsNeedingDomScan.get(meta.rootID);
        if (!entry) {
          entry = { box: meta.box, restrictBlockIDs: new Set<string>() };
          rootsNeedingDomScan.set(meta.rootID, entry);
        }
        entry.restrictBlockIDs?.add(rule.blockID);
      }

      for (const [rootID, spec] of rootsNeedingDomScan) {
        if (!this.scope.active) return;
        const targetIDs = spec.restrictBlockIDs ? [...spec.restrictBlockIDs] : [rootID];
        const domMap = await fetchBlockDomsByIDs(this.kernel, targetIDs, {
          notebook: spec.box,
          signal,
          logger: this.logger,
        });
        const discovered = new Set<string>(this.scopedAvIDsByDoc.get(rootID) ?? []);
        for (const dom of domMap.values()) {
          const plan = scanBlockDomStream(dom);
          for (const avID of plan.discoveredAvIDs) {
            discovered.add(avID);
          }
        }
        this.recordDiscoveredAvIDs(rootID, [...discovered]);
      }
    } catch (error) {
      if (!this.scope.active || isAbortError(error)) return;
      this.logger?.debug("冷启动只读预热自动整理映射异常", error);
    }
  }

  private hasUnwarmedRules(): boolean {
    for (const rootID of this.proseSensitiveRoots) {
      if (!this.scopedAvIDsByDoc.has(rootID)) return true;
    }
    for (const rule of this.byBlockID.values()) {
      if (!rule.notebookID) return true;
    }
    return false;
  }

  private schedulePostMountWarmUp(delayMs = 500): void {
    if (!this.scope.active) return;
    if (this.mountRetryTimer !== undefined) {
      clearTimeout(this.mountRetryTimer);
    }
    this.mountRetryTimer = setTimeout(() => {
      this.mountRetryTimer = undefined;
      if (!this.scope.active || !this.hasUnwarmedRules()) return;
      void this.warmUpRuleAvMappings();
    }, delayMs);
  }

  handleWsMain = (event: CustomEvent<any> | any): void => {
    if (!this.scope.active || this.byBlockID.size === 0) return;
    const detail = event?.detail ?? event;
    const cmd: unknown = detail?.cmd ?? detail?.data?.cmd;
    if (cmd === "mount") {
      // SiYuan `Mount` broadcasts `mount` immediately while `indexBox` runs asynchronously in `task.DatabaseIndex`:
      // run an immediate pass (for already-indexed/mocked mounts) AND schedule a follow-up + `databaseIndexCommit` pass.
      void this.warmUpRuleAvMappings();
      this.schedulePostMountWarmUp(500);
      return;
    }
    if (cmd === "databaseIndexCommit") {
      if (this.hasUnwarmedRules()) {
        void this.warmUpRuleAvMappings();
      }
      return;
    }
    const matchedRoots = matchWsMainAffectedRoots(detail, {
      byBlockID: this.byBlockID,
      byRootID: this.byRootID,
      proseSensitiveRoots: this.proseSensitiveRoots,
      byAvID: this.byAvID,
      scopedAvToRoots: this.scopedAvToRoots,
    });
    for (const rootID of matchedRoots) {
      this.scheduleRoot(rootID);
    }
  };

  scheduleRoot(rootID: string, delayMs = this.debounceMs): void {
    if (!this.scope.active || !isValidBlockID(rootID)) return;
    const existing = this.timers.get(rootID);
    if (existing !== undefined) {
      clearTimeout(existing);
    }
    const timer = setTimeout(() => {
      this.timers.delete(rootID);
      if (!this.scope.active) return;
      void this.enqueueRootExecution(rootID);
    }, Math.max(0, delayMs));
    this.timers.set(rootID, timer);
  }

  async enqueueRootExecution(rootID: string): Promise<void> {
    if (!this.scope.active) return;
    await this.organizer.runAutoExclusive(rootID, async () => {
      if (!this.scope.active) return;
      await this.executeForRoot(rootID);
    });
  }

  private buildAutoScope(validRules: readonly AutoSortRule[]): OrganizeScopeSpec {
    if (validRules.some(r => r.targetKind === "document")) {
      return { type: "document" };
    }
    if (validRules.length === 1) {
      const single = validRules[0]!;
      if (single.targetKind === "av" && single.avID) {
        return { type: "av", blockID: single.blockID, avID: single.avID };
      }
      return { type: "blocks", blockIDs: [single.blockID] };
    }
    return {
      type: "restricted-doc-blocks",
      blockIDs: validRules.map(r => r.blockID),
    };
  }

  private async executeForRoot(rootID: string): Promise<void> {
    const signal = this.scope.signal;
    const rules = this.byRootID.get(rootID);
    if (!rules || rules.length === 0) return;

    // Single flush + live metadata lookup for both bound blocks and parent `rootID`.
    const lookupIDs = [rootID, ...rules.map(r => r.blockID)];
    const liveMap = await this.organizer.resolveLiveBlockMetas(lookupIDs, {
      signal,
      flushFirst: true,
    });

    const validRulesInRoot: AutoSortRule[] = [];
    const migratedTargets = new Set<string>();
    const locationUpdates = new Map<string, { rootID?: string; notebookID?: string }>();

    for (const rule of rules) {
      const live = liveMap.get(rule.blockID);
      if (!live) {
        this.logger?.debug("自动整理跳过不存在的目标块", { blockID: rule.blockID, rootID });
        continue;
      }
      if (rule.targetKind !== "document" && live.rootID !== rootID) {
        locationUpdates.set(rule.blockID, {
          rootID: live.rootID,
          ...(live.box ? { notebookID: live.box } : {}),
        });
        migratedTargets.add(live.rootID);
        continue;
      }
      if (live.box && live.box !== rule.notebookID) {
        locationUpdates.set(rule.blockID, { notebookID: live.box });
      }
      validRulesInRoot.push(rule);
    }

    if (locationUpdates.size > 0) {
      await this.ruleStore.syncRuleLocations(locationUpdates).catch(err => {
        this.logger?.warn("自动更新绑定规则所属文档或笔记本 ID 失败", err);
      });
    }

    for (const newRootID of migratedTargets) {
      this.scheduleRoot(newRootID, 50);
    }

    if (validRulesInRoot.length === 0 || !this.scope.active) return;

    const parentBlock = liveMap.get(rootID);
    const resolvedParent = parentBlock && parentBlock.type === "d" && parentBlock.path.endsWith(".sy")
      ? { id: parentBlock.id, box: parentBlock.box, path: parentBlock.path }
      : undefined;

    try {
      const summary = await this.organizer.organizeDocument(rootID, {
        move: true,
        scope: this.buildAutoScope(validRulesInRoot),
        mode: "auto",
        signal,
        alreadyFlushed: true,
        resolvedParent,
        onDiscoveredAvIDs: this.recordDiscoveredAvIDs,
      });

      if (summary.movedCount > 0 || summary.sortChanged) {
        this.logger?.info("自动移动并排序子文档完成", {
          rootID,
          movedCount: summary.movedCount,
          affectedCount: summary.affectedCount,
          sortChanged: summary.sortChanged,
          customSortActive: summary.customSortActive,
        });
      } else {
        this.logger?.debug("自动整理检查完成（无位置或顺序变化）", { rootID });
      }
    } catch (error) {
      if (!this.scope.active || isAbortError(error)) return;
      this.logger?.warn(`后台自动整理子文档失败 (rootID=${rootID})`, error);
    }
  }
}
