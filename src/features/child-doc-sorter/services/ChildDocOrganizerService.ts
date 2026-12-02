import { isAbortError } from "../../../core/feedback/UiFeedback.ts";
import type { KernelClient } from "../../../core/host/KernelClient.ts";
import type { Logger } from "../../../core/host/Logger.ts";
import { isValidBlockID } from "../policy/menuGate.ts";
import type { ChildDocSorterConfig, UnreferencedDocPosition } from "../policy/settings.ts";
import { fetchAttributeViewBoundBlockIDs } from "./AttributeViewExtractor.ts";
import {
  fetchNotebooksMap,
  filterDocumentMetas,
  resolveBlocksMeta,
  type BlockMeta,
  type DocumentMeta,
  type NotebookMeta,
} from "./BlockMetaResolver.ts";
import {
  extractOrderedReferencesFromBlock,
  extractOrderedReferencesFromBlocks,
} from "./BlockReferenceExtractor.ts";

export type { DocumentMeta } from "./BlockMetaResolver.ts";

export class DocumentNotFoundError extends Error {
  constructor(readonly docID: string) {
    super(`Document not found: ${docID}`);
    this.name = "DocumentNotFoundError";
  }
}

export class DocumentBusyError extends Error {
  constructor(readonly docID: string) {
    super(`Document is already being organized: ${docID}`);
    this.name = "DocumentBusyError";
  }
}

interface ListDocsFile {
  id: string;
  path?: string;
  sort?: number;
  subFileCount?: number;
}

interface ListDocsPayload {
  box?: string;
  path?: string;
  files?: ListDocsFile[];
  effectiveSortMode?: number;
}

interface NotebookConfPayload {
  box?: string;
  conf?: Record<string, any>;
}

export type OrganizeExecutionMode = "manual" | "auto";

export type OrganizeScopeSpec =
  | { type: "document" }
  | { type: "av"; blockID: string; avID: string }
  | { type: "blocks"; blockIDs: readonly string[] }
  | { type: "restricted-doc-blocks"; blockIDs: readonly string[] };

export interface OrganizeOptions {
  move: boolean;
  scope: OrganizeScopeSpec;
  mode?: OrganizeExecutionMode;
  signal?: AbortSignal;
  alreadyFlushed?: boolean;
  resolvedParent?: DocumentMeta;
  onDiscoveredAvIDs?: (docID: string, avIDs: readonly string[]) => void;
}

export interface OrganizeSummary {
  movedCount: number;
  affectedCount: number;
  unaffectedCount: number;
  sortChanged: boolean;
  referencedDocCount: number;
  skippedCrossNotebookCount: number;
  customSortActive: boolean;
  sortModeSwitched: boolean;
}

function stripSyExtension(docPath: string): string {
  return docPath.replace(/\.sy$/i, "");
}

/** True when `doc` is a SiYuan v3.8 notebook root document (`boxDoc`: `id === box`, `path === "/<box>.sy"`). */
export function isBoxDocMeta(doc: DocumentMeta): boolean {
  return doc.id === doc.box;
}

/** Returns the directory path to pass to `/api/filetree/listDocsByPath` for `parent`'s direct children. */
export function listPathForParentDoc(parent: DocumentMeta): string {
  return isBoxDocMeta(parent) ? "/" : parent.path;
}

/** Returns the expected `.sy` path of a direct child `childID` under `parent`. */
export function expectedDirectChildPath(parent: DocumentMeta, childID: string): string {
  if (isBoxDocMeta(parent)) {
    return `/${childID}.sy`;
  }
  return `${stripSyExtension(parent.path)}/${childID}.sy`;
}

export type CandidateMoveDecision =
  | "movable"
  | "skip-same-notebook"
  | "skip-crypto-boundary"
  | "skip-ineligible";

/**
 * Classifies whether `candidate` can be moved under `parent` as a direct child:
 * - Rejects self, notebook root documents (`boxDoc`), ancestors of `parent` (cycle), and existing direct children;
 * - Rejects cross-notebook candidates when `sameNotebookOnly` is enabled;
 * - Rejects cross-encryption-boundary candidates (SiYuan `IsSameCryptoBoundary`: encrypted boxes have isolated DEKs).
 */
export function classifyCandidateMove(
  parent: DocumentMeta,
  candidate: DocumentMeta,
  sameNotebookOnly: boolean,
  notebooks?: ReadonlyMap<string, NotebookMeta>,
): CandidateMoveDecision {
  if (candidate.id === parent.id) return "skip-ineligible";
  if (isBoxDocMeta(candidate)) return "skip-ineligible";

  if (candidate.box === parent.box) {
    const candidateDir = stripSyExtension(candidate.path);
    if (
      parent.path === candidate.path ||
      (!isBoxDocMeta(parent) && parent.path.startsWith(`${candidateDir}/`))
    ) {
      return "skip-ineligible";
    }
    if (candidate.path === expectedDirectChildPath(parent, candidate.id)) {
      return "skip-ineligible";
    }
    return "movable";
  }

  if (sameNotebookOnly) {
    return "skip-same-notebook";
  }

  if (notebooks) {
    if (!notebooks.has(parent.box) || !notebooks.has(candidate.box)) {
      return "skip-crypto-boundary";
    }
    const parentEncrypted = notebooks.get(parent.box)?.encrypted === true;
    const candidateEncrypted = notebooks.get(candidate.box)?.encrypted === true;
    if (parentEncrypted || candidateEncrypted) {
      return "skip-crypto-boundary";
    }
  }

  return "movable";
}

export function isMovableCandidateDoc(
  parent: DocumentMeta,
  candidate: DocumentMeta,
  sameNotebookOnly: boolean,
  notebooks?: ReadonlyMap<string, NotebookMeta>,
): boolean {
  return classifyCandidateMove(parent, candidate, sameNotebookOnly, notebooks) === "movable";
}

/**
 * Partitions `docsToMove` into bottom-up move rounds (deepest descendants first, ancestors after).
 * When no candidate in `docsToMove` is an ancestor of another candidate, returns a single batch `[docsToMove]`.
 * When both an external parent `/A.sy` and its child `/A/B.sy` are selected, moves `/A/B.sy` in round 1
 * and `/A.sy` in round 2 so SiYuan's `FilterSelfChildDocs` never drops `/A/B.sy`.
 */
export function buildBottomUpMoveBatches(docsToMove: readonly DocumentMeta[]): string[][] {
  if (docsToMove.length <= 1) {
    return docsToMove.length === 1 ? [[docsToMove[0]!.id]] : [];
  }

  let remaining = [...docsToMove];
  const batches: string[][] = [];

  while (remaining.length > 0) {
    const dirsInRemaining = remaining.map(doc => ({
      id: doc.id,
      box: doc.box,
      dirPrefix: `${stripSyExtension(doc.path)}/`,
    }));

    const leafBatch: DocumentMeta[] = [];
    const nextRemaining: DocumentMeta[] = [];

    for (let i = 0; i < remaining.length; i++) {
      const current = remaining[i]!;
      const prefix = dirsInRemaining[i]!.dirPrefix;
      const isAncestorOfAnother = remaining.some(
        (other, j) => j !== i && other.box === current.box && other.path.startsWith(prefix),
      );
      if (isAncestorOfAnother) {
        nextRemaining.push(current);
      } else {
        leafBatch.push(current);
      }
    }

    if (leafBatch.length === 0) {
      batches.push(nextRemaining.map(d => d.id));
      break;
    }

    batches.push(leafBatch.map(d => d.id));
    remaining = nextRemaining;
  }

  return batches;
}

/**
 * Normalizes `files` from `listDocsByPath` into custom-sort (`sort: 6`) order
 * and computes the desired child document sequence plus idempotency flag `needsWrite`.
 */
export function computeChildSortOrder(
  existingFiles: readonly ListDocsFile[],
  orderedRefIDs: readonly string[],
  unreferencedPosition: UnreferencedDocPosition,
  alreadyInCustomSortOrder = true,
): {
  desiredIDs: string[];
  affectedCount: number;
  unaffectedCount: number;
  needsWrite: boolean;
} {
  const customOrderedFiles = alreadyInCustomSortOrder
    ? existingFiles.filter(f => isValidBlockID(f?.id))
    : existingFiles
        .filter(f => isValidBlockID(f?.id))
        .map((f, idx) => ({ f, idx }))
        .sort((a, b) => {
          const diff = (a.f.sort ?? 0) - (b.f.sort ?? 0);
          if (diff !== 0) return diff;
          return a.f.id > b.f.id ? -1 : a.f.id < b.f.id ? 1 : 0;
        })
        .map(entry => entry.f);

  const existingIDs = customOrderedFiles.map(f => f.id);
  const childSet = new Set(existingIDs);

  const affectedIDs: string[] = [];
  const affectedSet = new Set<string>();
  for (const id of orderedRefIDs) {
    if (childSet.has(id) && !affectedSet.has(id)) {
      affectedSet.add(id);
      affectedIDs.push(id);
    }
  }

  if (affectedIDs.length === 0) {
    return {
      desiredIDs: existingIDs,
      affectedCount: 0,
      unaffectedCount: existingIDs.length,
      needsWrite: false,
    };
  }

  const unaffectedIDs = existingIDs.filter(id => !affectedSet.has(id));
  const desiredIDs = unreferencedPosition === "top"
    ? [...unaffectedIDs, ...affectedIDs]
    : [...affectedIDs, ...unaffectedIDs];

  let needsWrite = desiredIDs.length !== customOrderedFiles.length;
  if (!needsWrite) {
    for (let i = 0; i < desiredIDs.length; i++) {
      const file = customOrderedFiles[i];
      if (!file || file.id !== desiredIDs[i] || file.sort !== i + 1) {
        needsWrite = true;
        break;
      }
    }
  }

  return {
    desiredIDs,
    affectedCount: affectedIDs.length,
    unaffectedCount: unaffectedIDs.length,
    needsWrite,
  };
}

export interface ChildDocOrganizerHooks {
  getGlobalFileTreeSort?: () => number | undefined;
  flushOpenEditors?: (docIDs: readonly string[]) => Promise<void>;
}

export class ChildDocOrganizerService {
  private readonly inFlightByDoc = new Map<string, Promise<unknown>>();
  private readonly pendingAutoCallbacks = new Map<string, () => Promise<void>>();

  constructor(
    private readonly kernel: KernelClient,
    private readonly getConfig: () => ChildDocSorterConfig,
    private readonly logger?: Logger,
    hooks?: ChildDocOrganizerHooks | (() => number | undefined),
  ) {
    if (typeof hooks === "function") {
      this.getGlobalFileTreeSort = hooks;
    } else {
      this.getGlobalFileTreeSort = hooks?.getGlobalFileTreeSort;
      this.flushOpenEditors = hooks?.flushOpenEditors;
    }
  }

  private readonly getGlobalFileTreeSort?: () => number | undefined;
  private readonly flushOpenEditors?: (docIDs: readonly string[]) => Promise<void>;

  isDocumentBusy(docID: string): boolean {
    return this.inFlightByDoc.has(docID);
  }

  /**
   * Runs a manual operation with exclusive per-document ownership.
   * Throws `DocumentBusyError` immediately if `docID` is already being organized,
   * and drains any background auto-rerun queued while the manual task was running.
   */
  private async runManualExclusive<T>(docID: string, work: () => Promise<T>): Promise<T> {
    if (this.inFlightByDoc.has(docID)) {
      throw new DocumentBusyError(docID);
    }
    let result!: T;
    let chain!: Promise<void>;
    chain = (async () => {
      await Promise.resolve();
      try {
        result = await work();
      } finally {
        await this.drainPendingAutoAndRelease(docID, chain);
      }
    })();
    this.inFlightByDoc.set(docID, chain);
    await chain;
    return result;
  }

  /**
   * Runs a background auto-organization task sharing the exact same per-document lock as manual tasks.
   * If `rootID` is currently busy (manual or auto), coalesces into a single trailing rerun.
   */
  async runAutoExclusive(rootID: string, work: () => Promise<void>): Promise<void> {
    const existing = this.inFlightByDoc.get(rootID);
    if (existing) {
      this.pendingAutoCallbacks.set(rootID, work);
      await existing.catch(() => undefined);
      return;
    }

    let chain!: Promise<void>;
    chain = (async () => {
      await Promise.resolve();
      try {
        await work();
      } finally {
        await this.drainPendingAutoAndRelease(rootID, chain);
      }
    })();
    this.inFlightByDoc.set(rootID, chain);
    await chain;
  }

  /**
   * Drains queued auto-organization callbacks and releases `inFlightByDoc` in the exact same
   * synchronous turn as the empty-queue check so no microtask gap can strand a late callback.
   */
  private async drainPendingAutoAndRelease(docID: string, ownerChain: Promise<unknown>): Promise<void> {
    while (true) {
      const next = this.pendingAutoCallbacks.get(docID);
      if (!next) {
        if (this.inFlightByDoc.get(docID) === ownerChain) {
          this.inFlightByDoc.delete(docID);
        }
        return;
      }
      this.pendingAutoCallbacks.delete(docID);
      try {
        await next();
      } catch (error) {
        this.logger?.warn(`延后执行的后台自动整理异常 (docID=${docID})`, error);
      }
    }
  }

  async flushTransactions(signal?: AbortSignal): Promise<void> {
    try {
      await this.kernel.post("/api/sqlite/flushTransaction", {}, { signal });
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
      this.logger?.debug("flushTransaction 非致命异常，继续实时核验", error);
    }
  }

  async resolveLiveBlockMetas(
    blockIDs: readonly string[],
    options?: { signal?: AbortSignal; flushFirst?: boolean },
  ): Promise<Map<string, BlockMeta>> {
    if (options?.flushFirst !== false) {
      await this.flushTransactions(options?.signal);
    }
    return resolveBlocksMeta(this.kernel, blockIDs, {
      signal: options?.signal,
      verifyExistence: true,
      logger: this.logger,
    });
  }

  private resolveGlobalFallbackSort(): number {
    return (
      this.getGlobalFileTreeSort?.() ??
      (typeof window !== "undefined" ? (window as any).siyuan?.config?.fileTree?.sort : undefined) ??
      6
    );
  }

  private normalizeSortMode(mode: number): number {
    return mode === 15 ? this.resolveGlobalFallbackSort() : mode;
  }

  private async resolveEffectiveSortModeFallback(
    notebookID: string,
    notebookModeCache: Map<string, number>,
    signal?: AbortSignal,
  ): Promise<number> {
    const cached = notebookModeCache.get(notebookID);
    if (cached !== undefined) return cached;
    try {
      const confRes = await this.kernel.post<NotebookConfPayload>(
        "/api/notebook/getNotebookConf",
        { notebook: notebookID },
        { signal },
      );
      const rawMode = typeof confRes.data?.conf?.sortMode === "number"
        ? confRes.data.conf.sortMode
        : 6;
      const effective = this.normalizeSortMode(rawMode);
      notebookModeCache.set(notebookID, effective);
      return effective;
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
      this.logger?.warn(`读取笔记本排序配置失败 (notebook=${notebookID})`, error);
      return 6;
    }
  }

  private async reconcileParentSortMode(
    parent: DocumentMeta,
    effectiveSortMode: number | undefined,
    autoSwitch: boolean,
    mode: OrganizeExecutionMode,
    notebookModeCache: Map<string, number>,
    signal?: AbortSignal,
  ): Promise<{ customSortActive: boolean; sortModeSwitched: boolean }> {
    if (mode === "auto" && !autoSwitch) {
      const resolved = effectiveSortMode !== undefined ? this.normalizeSortMode(effectiveSortMode) : 6;
      return { customSortActive: resolved === 6, sortModeSwitched: false };
    }

    const currentMode = effectiveSortMode !== undefined
      ? this.normalizeSortMode(effectiveSortMode)
      : await this.resolveEffectiveSortModeFallback(parent.box, notebookModeCache, signal);

    if (currentMode === 6) {
      return { customSortActive: true, sortModeSwitched: false };
    }

    if (!autoSwitch) {
      return { customSortActive: false, sortModeSwitched: false };
    }

    try {
      if (isBoxDocMeta(parent)) {
        const confRes = await this.kernel.post<NotebookConfPayload>(
          "/api/notebook/getNotebookConf",
          { notebook: parent.box },
          { signal },
        );
        const conf = confRes.data?.conf && typeof confRes.data.conf === "object"
          ? confRes.data.conf
          : {};
        await this.kernel.post(
          "/api/notebook/setNotebookConf",
          {
            notebook: parent.box,
            conf: { ...conf, sortMode: 6 },
          },
          { signal },
        );
        notebookModeCache.set(parent.box, 6);
      } else {
        await this.kernel.post(
          "/api/filetree/setDocSortMode",
          {
            id: parent.id,
            sortMode: 6,
          },
          { signal },
        );
      }
      return { customSortActive: true, sortModeSwitched: true };
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
      this.logger?.warn(`切换自定义排序模式失败 (doc=${parent.id})`, error);
      return { customSortActive: false, sortModeSwitched: false };
    }
  }

  private async extractCandidateIDs(
    parent: DocumentMeta,
    scope: OrganizeScopeSpec,
    signal?: AbortSignal,
    onDiscoveredAvIDs?: (docID: string, avIDs: readonly string[]) => void,
  ): Promise<string[]> {
    switch (scope.type) {
      case "document": {
        const extracted = await extractOrderedReferencesFromBlock(this.kernel, parent.id, {
          notebook: parent.box,
          signal,
          logger: this.logger,
        });
        onDiscoveredAvIDs?.(parent.id, extracted.discoveredAvIDs);
        return extracted.orderedIDs;
      }
      case "av": {
        return fetchAttributeViewBoundBlockIDs(
          this.kernel,
          scope.avID,
          scope.blockID,
          signal,
          this.logger,
        );
      }
      case "blocks": {
        const extracted = await extractOrderedReferencesFromBlocks(this.kernel, scope.blockIDs, {
          notebook: parent.box,
          signal,
          logger: this.logger,
        });
        onDiscoveredAvIDs?.(parent.id, extracted.discoveredAvIDs);
        return extracted.orderedIDs;
      }
      case "restricted-doc-blocks": {
        if (scope.blockIDs.length === 0) return [];
        const extracted = await extractOrderedReferencesFromBlock(this.kernel, parent.id, {
          notebook: parent.box,
          restrictToBlockIDs: new Set(scope.blockIDs),
          signal,
          logger: this.logger,
        });
        onDiscoveredAvIDs?.(parent.id, extracted.discoveredAvIDs);
        return extracted.orderedIDs;
      }
    }
  }

  private async listDirectChildren(
    parent: DocumentMeta,
    signal?: AbortSignal,
  ): Promise<{ files: ListDocsFile[]; effectiveSortMode?: number }> {
    const listRes = await this.kernel.post<ListDocsPayload>(
      "/api/filetree/listDocsByPath",
      {
        notebook: parent.box,
        path: listPathForParentDoc(parent),
        showHidden: true,
        maxListCount: 0,
        ignoreMaxListHint: true,
      },
      { signal },
    );
    const files = Array.isArray(listRes.data?.files) ? listRes.data.files : [];
    const effectiveSortMode = typeof listRes.data?.effectiveSortMode === "number"
      ? listRes.data.effectiveSortMode
      : undefined;
    return { files, effectiveSortMode };
  }

  private async sortDirectChildren(
    parent: DocumentMeta,
    orderedRefIDs: readonly string[],
    position: UnreferencedDocPosition,
    signal?: AbortSignal,
  ): Promise<{
    affectedCount: number;
    unaffectedCount: number;
    sortChanged: boolean;
    effectiveSortMode?: number;
  }> {
    const { files, effectiveSortMode } = await this.listDirectChildren(parent, signal);
    const alreadyInCustomOrder = effectiveSortMode === undefined || this.normalizeSortMode(effectiveSortMode) === 6;
    const { desiredIDs, affectedCount, unaffectedCount, needsWrite } = computeChildSortOrder(
      files,
      orderedRefIDs,
      position,
      alreadyInCustomOrder,
    );

    if (needsWrite && desiredIDs.length > 0) {
      await this.kernel.post(
        "/api/filetree/setSort",
        {
          docSorts: desiredIDs.map((id, idx) => ({ id, sort: idx + 1 })),
        },
        { signal },
      );
    }

    return {
      affectedCount,
      unaffectedCount,
      sortChanged: needsWrite,
      effectiveSortMode,
    };
  }

  /**
   * Executes single-level child document organization (move + sort, or sort-only) for `parentDocID`.
   * Manual calls acquire the shared per-document lock (`runManualExclusive`);
   * background `mode: "auto"` calls invoked via `runAutoExclusive` run inside the already-held lock.
   */
  async organizeDocument(parentDocID: string, options: OrganizeOptions): Promise<OrganizeSummary> {
    if (!isValidBlockID(parentDocID)) {
      throw new Error("Invalid parent document ID");
    }
    const mode: OrganizeExecutionMode = options.mode ?? "manual";
    if (mode === "manual") {
      return this.runManualExclusive(parentDocID, () => this.executeOrganizeDocument(parentDocID, options, mode));
    }
    return this.executeOrganizeDocument(parentDocID, options, mode);
  }

  private async executeOrganizeDocument(
    parentDocID: string,
    options: OrganizeOptions,
    mode: OrganizeExecutionMode,
  ): Promise<OrganizeSummary> {
    const { signal } = options;
    const cfg = this.getConfig();

    if (mode === "manual" && this.flushOpenEditors) {
      await this.flushOpenEditors([parentDocID]);
    }
    if (!options.alreadyFlushed) {
      await this.flushTransactions(signal);
    }

    let parent = options.resolvedParent;
    if (!parent) {
      const parentMap = filterDocumentMetas(
        await resolveBlocksMeta(this.kernel, [parentDocID], { signal, logger: this.logger }),
      );
      parent = parentMap.get(parentDocID);
    }
    if (!parent) {
      throw new DocumentNotFoundError(parentDocID);
    }

    const candidateIDs = await this.extractCandidateIDs(
      parent,
      options.scope,
      signal,
      options.onDiscoveredAvIDs,
    );

    if (candidateIDs.length === 0) {
      return {
        movedCount: 0,
        affectedCount: 0,
        unaffectedCount: 0,
        sortChanged: false,
        referencedDocCount: 0,
        skippedCrossNotebookCount: 0,
        customSortActive: true,
        sortModeSwitched: false,
      };
    }

    const docMetas = filterDocumentMetas(
      await resolveBlocksMeta(this.kernel, candidateIDs, { signal, logger: this.logger }),
    );
    const orderedDocIDs = candidateIDs.filter(id => docMetas.has(id));

    if (orderedDocIDs.length === 0) {
      return {
        movedCount: 0,
        affectedCount: 0,
        unaffectedCount: 0,
        sortChanged: false,
        referencedDocCount: 0,
        skippedCrossNotebookCount: 0,
        customSortActive: true,
        sortModeSwitched: false,
      };
    }

    let movedCount = 0;
    let skippedCrossNotebookCount = 0;

    if (options.move) {
      const hasCrossBoxCandidate = !cfg.sameNotebookOnly && orderedDocIDs.some(id => {
        const meta = docMetas.get(id);
        return meta !== undefined && meta.box !== parent.box;
      });
      const notebooks = hasCrossBoxCandidate
        ? await fetchNotebooksMap(this.kernel, signal)
        : undefined;

      const movableDocs: DocumentMeta[] = [];
      for (const id of orderedDocIDs) {
        const meta = docMetas.get(id);
        if (!meta) continue;
        const decision = classifyCandidateMove(parent, meta, cfg.sameNotebookOnly, notebooks);
        if (decision === "movable") {
          movableDocs.push(meta);
        } else if (decision === "skip-same-notebook") {
          skippedCrossNotebookCount++;
        }
      }

      if (movableDocs.length > 0) {
        const moveBatches = buildBottomUpMoveBatches(movableDocs);
        for (const batchIDs of moveBatches) {
          await this.kernel.post(
            "/api/filetree/moveDocsByID",
            {
              fromIDs: batchIDs,
              toID: parentDocID,
            },
            { signal },
          );
          movedCount += batchIDs.length;
        }
      }
    }

    const { affectedCount, unaffectedCount, sortChanged, effectiveSortMode } = await this.sortDirectChildren(
      parent,
      orderedDocIDs,
      cfg.unreferencedPosition,
      signal,
    );

    const shouldCheckMode = movedCount > 0 || affectedCount > 0;
    const notebookModeCache = new Map<string, number>();
    const { customSortActive, sortModeSwitched } = shouldCheckMode
      ? await this.reconcileParentSortMode(
          parent,
          effectiveSortMode,
          cfg.autoEnableCustomSortMode,
          mode,
          notebookModeCache,
          signal,
        )
      : { customSortActive: true, sortModeSwitched: false };

    return {
      movedCount,
      affectedCount,
      unaffectedCount,
      sortChanged,
      referencedDocCount: orderedDocIDs.length,
      skippedCrossNotebookCount,
      customSortActive,
      sortModeSwitched,
    };
  }
}
