import type { Plugin } from "siyuan";
import { featureDataFile } from "../../../core/framework/FeatureRegistration.ts";
import { JsonStore, type StoreCodec } from "../../../core/store/JsonStore.ts";
import { isValidBlockID } from "../policy/menuGate.ts";
import { CHILD_DOC_SORTER_ID } from "../policy/settings.ts";

export type AutoSortTargetKind = "document" | "av" | "block";

export interface AutoSortRule {
  blockID: string;
  rootID: string;
  notebookID?: string;
  targetKind: AutoSortTargetKind;
  avID?: string;
  updatedAt: number;
}

export interface AutoSortRulesFile {
  schemaVersion: 1;
  rules: AutoSortRule[];
}

const VALID_KINDS = new Set<AutoSortTargetKind>(["document", "av", "block"]);
const trustedDrafts = new WeakSet<object>();

function validateRuleInput(entry: unknown): AutoSortRule {
  if (!entry || typeof entry !== "object") {
    throw new Error("Invalid auto-sort rule entry");
  }
  const { blockID, rootID, notebookID, targetKind, avID, updatedAt } = entry as Record<string, unknown>;
  if (!isValidBlockID(blockID) || !isValidBlockID(rootID)) {
    throw new Error("Invalid blockID or rootID in auto-sort rule");
  }
  if (notebookID !== undefined && !isValidBlockID(notebookID)) {
    throw new Error("Invalid notebookID in auto-sort rule");
  }
  if (!VALID_KINDS.has(targetKind as AutoSortTargetKind)) {
    throw new Error(`Invalid targetKind in auto-sort rule: ${String(targetKind)}`);
  }
  if (targetKind === "document" && blockID !== rootID) {
    throw new Error("Document auto-sort rule must have blockID === rootID");
  }
  if (avID !== undefined && !isValidBlockID(avID)) {
    throw new Error("Invalid avID in auto-sort rule");
  }
  if (!Number.isSafeInteger(updatedAt) || (updatedAt as number) < 0) {
    throw new Error("Invalid updatedAt timestamp in auto-sort rule");
  }
  return {
    blockID,
    rootID,
    ...(notebookID ? { notebookID } : {}),
    targetKind: targetKind as AutoSortTargetKind,
    ...(avID ? { avID } : {}),
    updatedAt: updatedAt as number,
  };
}

const autoSortRulesCodec: StoreCodec<AutoSortRulesFile> = {
  defaults: () => ({ schemaVersion: 1, rules: [] }),
  parse(raw) {
    if (raw && typeof raw === "object" && trustedDrafts.has(raw)) {
      trustedDrafts.delete(raw);
      return raw as AutoSortRulesFile;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("Invalid child-doc-sorter rules store");
    }
    const file = raw as Partial<AutoSortRulesFile>;
    if (file.schemaVersion !== 1 || !Array.isArray(file.rules)) {
      throw new Error("Unsupported child-doc-sorter rules schema");
    }
    const seen = new Set<string>();
    const rules: AutoSortRule[] = file.rules.map(item => {
      const rule = validateRuleInput(item);
      if (seen.has(rule.blockID)) {
        throw new Error(`Duplicate blockID in auto-sort rules: ${rule.blockID}`);
      }
      seen.add(rule.blockID);
      return rule;
    });
    return { schemaVersion: 1, rules };
  },
};

export class AutoSortRuleStore {
  readonly store: JsonStore<AutoSortRulesFile>;
  private initPromise?: Promise<void>;
  private byBlockID = new Map<string, AutoSortRule>();
  private cachedList: readonly AutoSortRule[] = [];

  constructor(plugin: Plugin, options?: { fetchFn?: typeof fetch }) {
    this.store = new JsonStore(
      plugin,
      featureDataFile(CHILD_DOC_SORTER_ID, "rules"),
      autoSortRulesCodec,
      options?.fetchFn,
    );
    this.store.subscribe(file => {
      const nextMap = new Map<string, AutoSortRule>();
      const nextList: AutoSortRule[] = [];
      for (const r of file.rules) {
        const frozen = Object.freeze({ ...r });
        nextMap.set(frozen.blockID, frozen);
        nextList.push(frozen);
      }
      this.byBlockID = nextMap;
      this.cachedList = Object.freeze(nextList);
    });
  }

  init(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.store.load().catch(err => {
        this.initPromise = undefined;
        throw err;
      });
    }
    return this.initPromise;
  }

  async reload(): Promise<boolean> {
    return this.store.reload();
  }

  /** Zero-copy immutable snapshot of active rules. */
  snapshot(): readonly AutoSortRule[] {
    return this.cachedList;
  }

  /** O(1) lookup without cloning the store JSON. */
  has(blockID: string): boolean {
    return this.byBlockID.has(blockID);
  }

  /** O(1) lookup without cloning the store JSON. */
  get(blockID: string): AutoSortRule | undefined {
    return this.byBlockID.get(blockID);
  }

  /** Returns active child-level (`av` / `block`) rules belonging to `rootID`. */
  countChildRulesInRoot(rootID: string): number {
    let count = 0;
    for (const rule of this.cachedList) {
      if (rule.rootID === rootID && rule.targetKind !== "document") {
        count++;
      }
    }
    return count;
  }

  subscribe(listener: (rules: readonly AutoSortRule[]) => void): () => void {
    return this.store.subscribe(() => listener(this.cachedList));
  }

  async upsert(input: {
    blockID: string;
    rootID: string;
    notebookID?: string;
    targetKind: AutoSortTargetKind;
    avID?: string;
    now?: number;
  }): Promise<void> {
    const fallbackNotebookID = this.byBlockID.get(input.blockID)?.notebookID;
    const resolvedNotebookID = input.notebookID ?? fallbackNotebookID;
    const validated = validateRuleInput({
      blockID: input.blockID,
      rootID: input.targetKind === "document" ? input.blockID : input.rootID,
      ...(resolvedNotebookID ? { notebookID: resolvedNotebookID } : {}),
      targetKind: input.targetKind,
      ...(input.avID ? { avID: input.avID } : {}),
      updatedAt: input.now ?? Date.now(),
    });
    await this.store.update(draft => {
      const existingIndex = draft.rules.findIndex(r => r.blockID === validated.blockID);
      if (existingIndex >= 0) {
        draft.rules[existingIndex] = validated;
      } else {
        draft.rules.unshift(validated);
      }
      trustedDrafts.add(draft);
    });
  }

  async remove(blockID: string): Promise<boolean> {
    let removed = false;
    await this.store.update(draft => {
      const idx = draft.rules.findIndex(r => r.blockID === blockID);
      if (idx >= 0) {
        draft.rules.splice(idx, 1);
        removed = true;
      }
      trustedDrafts.add(draft);
    });
    return removed;
  }

  async removeMany(blockIDs: readonly string[]): Promise<number> {
    if (blockIDs.length === 0) return 0;
    const toRemove = new Set(blockIDs);
    let removedCount = 0;
    await this.store.update(draft => {
      const before = draft.rules.length;
      draft.rules = draft.rules.filter(r => !toRemove.has(r.blockID));
      removedCount = before - draft.rules.length;
      trustedDrafts.add(draft);
    });
    return removedCount;
  }

  async updateRootID(
    blockID: string,
    newRootID: string,
    now = Date.now(),
    notebookID?: string,
  ): Promise<boolean> {
    if (!isValidBlockID(newRootID) || !Number.isSafeInteger(now) || now < 0) return false;
    if (notebookID !== undefined && !isValidBlockID(notebookID)) return false;
    const map = new Map<string, { rootID?: string; notebookID?: string }>([
      [blockID, { rootID: newRootID, ...(notebookID ? { notebookID } : {}) }],
    ]);
    return this.syncRuleLocations(map, now);
  }

  async syncRuleLocations(
    updates: ReadonlyMap<string, { rootID?: string; notebookID?: string }>,
    now = Date.now(),
  ): Promise<boolean> {
    if (updates.size === 0 || !Number.isSafeInteger(now) || now < 0) return false;

    let needsWrite = false;
    for (const [blockID, patch] of updates) {
      const current = this.byBlockID.get(blockID);
      if (!current) continue;
      if (patch.rootID && isValidBlockID(patch.rootID) && current.targetKind !== "document" && current.rootID !== patch.rootID) {
        needsWrite = true;
        break;
      }
      if (patch.notebookID && isValidBlockID(patch.notebookID) && current.notebookID !== patch.notebookID) {
        needsWrite = true;
        break;
      }
    }
    if (!needsWrite) return false;

    let changed = false;
    await this.store.update(draft => {
      for (const target of draft.rules) {
        const patch = updates.get(target.blockID);
        if (!patch) continue;
        let rowChanged = false;
        if (patch.rootID && isValidBlockID(patch.rootID) && target.targetKind !== "document" && target.rootID !== patch.rootID) {
          target.rootID = patch.rootID;
          rowChanged = true;
        }
        if (patch.notebookID && isValidBlockID(patch.notebookID) && target.notebookID !== patch.notebookID) {
          target.notebookID = patch.notebookID;
          rowChanged = true;
        }
        if (rowChanged) {
          target.updatedAt = now;
          changed = true;
        }
      }
      trustedDrafts.add(draft);
    });
    return changed;
  }
}

const storesByPlugin = new WeakMap<Plugin, { store: AutoSortRuleStore; ready: Promise<void> }>();

/**
 * Lazily returns the shared `AutoSortRuleStore` for `plugin` without reading disk
 * while the feature is disabled and settings are closed.
 */
export function getOrCreateAutoSortRuleStore(
  plugin: Plugin,
  options?: { fetchFn?: typeof fetch },
): AutoSortRuleStore {
  let entry = storesByPlugin.get(plugin);
  if (!entry) {
    const store = new AutoSortRuleStore(plugin, options);
    entry = { store, ready: store.init() };
    entry.ready.catch(() => undefined);
    storesByPlugin.set(plugin, entry);
  }
  return entry.store;
}

/** Reloads an already-initialized rule store on host `onDataChanged` without cold-start disk I/O. */
export async function reloadLoadedAutoSortRules(plugin: Plugin): Promise<void> {
  const entry = storesByPlugin.get(plugin);
  if (!entry) return;
  await entry.ready.catch(() => undefined);
  await entry.store.reload();
}
