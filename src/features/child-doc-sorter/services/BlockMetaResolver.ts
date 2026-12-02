import { isAbortError } from "../../../core/feedback/UiFeedback.ts";
import type { KernelClient } from "../../../core/host/KernelClient.ts";
import type { Logger } from "../../../core/host/Logger.ts";
import { isValidBlockID } from "../policy/menuGate.ts";
import type { AutoSortRule } from "../store/AutoSortRuleStore.ts";

export interface BlockMeta {
  id: string;
  rootID: string;
  box: string;
  path: string;
  hpath?: string;
  name?: string;
  content?: string;
  type: string;
  indexedInSql: boolean;
}

export interface DocumentMeta {
  id: string;
  box: string;
  path: string;
}

export interface NotebookMeta {
  id: string;
  name: string;
  closed: boolean;
  encrypted: boolean;
  unlocked: boolean;
}

export interface ResolvedRuleStatus {
  blockID: string;
  rootID: string;
  notebookID?: string;
  displayPath: string;
  blockLabel?: string;
  exists: boolean;
  unavailable?: boolean;
}

interface SqlBlockRow {
  id?: string;
  root_id?: string;
  box?: string;
  path?: string;
  hpath?: string;
  name?: string;
  content?: string;
  type?: string;
}

interface BlockInfoPayload {
  rootID?: string;
  rootTitle?: string;
  box?: string;
  path?: string;
  type?: string;
}

interface NotebooksPayload {
  notebooks?: Array<{
    id?: string;
    name?: string;
    closed?: boolean;
    encrypted?: boolean;
    unlocked?: boolean;
  }>;
}

const SQL_CHUNK_SIZE = 64;
const FALLBACK_CONCURRENCY = 4;

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const count = Math.min(Math.max(1, limit), items.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (index < items.length) {
        const current = items[index++]!;
        await worker(current);
      }
    }),
  );
}

/**
 * Queries open/configured notebooks from `/api/notebook/lsNotebooks`
 * including display names and `encrypted` isolation flags.
 */
export async function fetchNotebooksMap(
  kernel: KernelClient,
  signal?: AbortSignal,
): Promise<Map<string, NotebookMeta>> {
  const map = new Map<string, NotebookMeta>();
  try {
    const res = await kernel.post<NotebooksPayload>("/api/notebook/lsNotebooks", {}, { signal });
    if (Array.isArray(res.data?.notebooks)) {
      for (const nb of res.data.notebooks) {
        if (nb && typeof nb.id === "string" && nb.id.length > 0) {
          const encrypted = nb.encrypted === true;
          map.set(nb.id, {
            id: nb.id,
            name: typeof nb.name === "string" && nb.name.length > 0 ? nb.name : nb.id,
            closed: nb.closed === true,
            encrypted,
            unlocked: typeof nb.unlocked === "boolean" ? nb.unlocked : !encrypted,
          });
        }
      }
    }
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) throw error;
  }
  return map;
}

/**
 * Unified batched block metadata resolver:
 * 1. Runs batched read-only SQL WITHOUT `type = 'd'` filtering so non-document blocks (`p`, `h`, `l`, etc.)
 *    are immediately identified and never fall through to N+1 `getBlockInfo` requests;
 * 2. For IDs missing from SQLite (e.g. unlocked encrypted notebooks or unindexed new blocks),
 *    runs a single batched `/api/block/checkBlocksExist` pre-filter to eliminate deleted blocks,
 *    then resolves surviving blocks via `/api/block/getBlockInfo` with bounded concurrency.
 */
export async function resolveBlocksMeta(
  kernel: KernelClient,
  candidateIDs: readonly string[],
  options?: {
    signal?: AbortSignal;
    includeDisplayFields?: boolean;
    verifyExistence?: boolean;
    logger?: Logger;
  },
): Promise<Map<string, BlockMeta>> {
  const uniqueIDs = [...new Set(candidateIDs.filter(isValidBlockID))];
  const resolved = new Map<string, BlockMeta>();
  if (uniqueIDs.length === 0) return resolved;

  const signal = options?.signal;
  const includeDisplay = options?.includeDisplayFields === true;
  let precheckedExistence: Record<string, boolean> | undefined;
  let activeIDs = uniqueIDs;

  // When `verifyExistence` is enabled (rule status refresh & watcher self-healing),
  // consult SiYuan's in-memory `blocktrees` first so freshly deleted blocks whose async SQLite
  // index removal has not committed yet (`~0.3-1.8s` window) are immediately excluded.
  if (options?.verifyExistence) {
    try {
      const existRes = await kernel.post<Record<string, boolean>>(
        "/api/block/checkBlocksExist",
        { ids: uniqueIDs },
        { signal },
      );
      if (existRes.data && typeof existRes.data === "object") {
        precheckedExistence = existRes.data;
        activeIDs = uniqueIDs.filter(id => precheckedExistence![id] !== false);
      }
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
    }
    if (activeIDs.length === 0) return resolved;
  }

  const activeSet = new Set<string>(activeIDs);
  const unresolved = new Set<string>(activeIDs);

  const columns = includeDisplay
    ? "id, root_id, box, path, hpath, name, content, type"
    : "id, root_id, box, path, type";

  for (let offset = 0; offset < activeIDs.length; offset += SQL_CHUNK_SIZE) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const chunk = activeIDs.slice(offset, offset + SQL_CHUNK_SIZE);
    const inList = chunk.map(id => `'${id}'`).join(", ");
    const stmt = `SELECT ${columns} FROM blocks WHERE id IN (${inList}) LIMIT ${chunk.length}`;
    try {
      const res = await kernel.post<SqlBlockRow[]>(
        "/api/query/sql",
        { stmt, mode: "readonly" },
        { signal },
      );
      if (Array.isArray(res.data)) {
        for (const row of res.data) {
          if (!row || !isValidBlockID(row.id) || !activeSet.has(row.id)) continue;
          // Mark EVERY found block as resolved (including non-document blocks) to avoid N+1 fallbacks.
          unresolved.delete(row.id);
          const rootID = isValidBlockID(row.root_id) ? row.root_id : row.id;
          const box = typeof row.box === "string" ? row.box : "";
          const path = typeof row.path === "string" ? row.path : "";
          const type = typeof row.type === "string" && row.type.length > 0
            ? row.type
            : (rootID === row.id ? "d" : "b");
          if (box && path) {
            resolved.set(row.id, {
              id: row.id,
              rootID,
              box,
              path,
              hpath: typeof row.hpath === "string" ? row.hpath : undefined,
              name: typeof row.name === "string" ? row.name : undefined,
              content: typeof row.content === "string" ? row.content : undefined,
              type,
              indexedInSql: true,
            });
          }
        }
      }
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
      options?.logger?.debug("批量只读 SQL 查询块元数据失败，转实时内核接口回退", error);
      break;
    }
  }

  if (unresolved.size === 0) return resolved;

  // Pre-filter deleted IDs in 1 request via `/api/block/checkBlocksExist` (supports leased encrypted boxes).
  let candidatesForInfo = [...unresolved];
  if (precheckedExistence) {
    candidatesForInfo = candidatesForInfo.filter(id => precheckedExistence[id] === true);
  } else {
    try {
      const existRes = await kernel.post<Record<string, boolean>>(
        "/api/block/checkBlocksExist",
        { ids: candidatesForInfo },
        { signal },
      );
      if (existRes.data && typeof existRes.data === "object") {
        candidatesForInfo = candidatesForInfo.filter(id => existRes.data[id] === true);
      }
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
      // If `checkBlocksExist` is unavailable, proceed directly to `getBlockInfo`.
    }
  }

  if (candidatesForInfo.length === 0) return resolved;

  await runWithConcurrency(candidatesForInfo, FALLBACK_CONCURRENCY, async id => {
    if (signal?.aborted) return;
    try {
      const infoRes = await kernel.post<BlockInfoPayload>(
        "/api/block/getBlockInfo",
        { id },
        { signal },
      );
      const info = infoRes.data;
      if (!info || !isValidBlockID(info.rootID)) return;
      const box = typeof info.box === "string" ? info.box : "";
      const path = typeof info.path === "string" ? info.path : "";
      if (!box || !path) return;
      const isDoc = info.type ? info.type === "d" : info.rootID === id;
      resolved.set(id, {
        id,
        rootID: info.rootID,
        box,
        path,
        content: typeof info.rootTitle === "string" && isDoc ? info.rootTitle : undefined,
        type: isDoc ? "d" : (info.type || "b"),
        indexedInSql: false,
      });
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
    }
  });

  if (includeDisplay) {
    const rootsNeedingHPath = new Set<string>();
    for (const meta of resolved.values()) {
      if (!meta.hpath && isValidBlockID(meta.rootID)) {
        rootsNeedingHPath.add(meta.rootID);
      }
    }
    if (rootsNeedingHPath.size > 0) {
      const hpathByRoot = new Map<string, string>();
      await runWithConcurrency([...rootsNeedingHPath], FALLBACK_CONCURRENCY, async rootID => {
        if (signal?.aborted) return;
        try {
          const hpRes = await kernel.post<string>(
            "/api/filetree/getHPathByID",
            { id: rootID },
            { signal },
          );
          if (typeof hpRes.data === "string" && hpRes.data.length > 0) {
            hpathByRoot.set(rootID, hpRes.data);
          }
        } catch (error) {
          if (signal?.aborted || isAbortError(error)) throw error;
        }
      });
      for (const meta of resolved.values()) {
        if (!meta.hpath) {
          const hp = hpathByRoot.get(meta.rootID);
          if (hp) meta.hpath = hp;
        }
      }
    }
  }

  return resolved;
}

/** Filters resolved block metadata down to valid document roots (`type === "d"` with `.sy` path). */
export function filterDocumentMetas(blocks: ReadonlyMap<string, BlockMeta>): Map<string, DocumentMeta> {
  const docs = new Map<string, DocumentMeta>();
  for (const [id, meta] of blocks) {
    if (meta.type === "d" && meta.box.length > 0 && meta.path.endsWith(".sy")) {
      docs.set(id, { id: meta.id, box: meta.box, path: meta.path });
    }
  }
  return docs;
}

function formatNotebookHPath(box: string, hpath: string | undefined, fallbackRootID: string, notebooks: ReadonlyMap<string, NotebookMeta>): string {
  const nbName = notebooks.get(box)?.name ?? box;
  if (!hpath) return nbName ? `${nbName} / ${fallbackRootID}` : fallbackRootID;
  const cleanHPath = hpath.startsWith("/") ? hpath : `/${hpath}`;
  return `${nbName}${cleanHPath}`;
}

function summarizeChildBlockLabel(rule: AutoSortRule, meta: BlockMeta | undefined): string {
  if (rule.targetKind === "document") return "";
  const shortTail = `#${rule.blockID.slice(-4)}`;
  const rawText = (meta?.name || meta?.content || "").replace(/\s+/g, " ").trim();
  if (!rawText) return shortTail;
  const truncated = rawText.length > 24 ? `${rawText.slice(0, 24)}…` : rawText;
  return `${truncated} (${shortTail})`;
}

export function isNotebookUnavailable(nb: NotebookMeta | undefined): boolean {
  return Boolean(nb && (nb.closed || (nb.encrypted && !nb.unlocked)));
}

/**
 * Resolves human-readable parent document paths, distinct child-block labels,
 * live existence flags, and closed/locked-notebook availability for active `AutoSortRule` bindings.
 */
export async function resolveRuleDisplayStatuses(
  kernel: KernelClient,
  rules: readonly AutoSortRule[],
  signal?: AbortSignal,
): Promise<Map<string, ResolvedRuleStatus>> {
  const result = new Map<string, ResolvedRuleStatus>();
  if (rules.length === 0) return result;

  const lookupIDs = new Set<string>();
  for (const r of rules) {
    if (isValidBlockID(r.blockID)) lookupIDs.add(r.blockID);
    if (isValidBlockID(r.rootID)) lookupIDs.add(r.rootID);
  }

  const [notebooks, metaMap] = await Promise.all([
    fetchNotebooksMap(kernel, signal),
    resolveBlocksMeta(kernel, [...lookupIDs], {
      signal,
      includeDisplayFields: true,
      verifyExistence: true,
    }),
  ]);

  for (const rule of rules) {
    const liveMeta = metaMap.get(rule.blockID);
    if (liveMeta) {
      const parentMeta = metaMap.get(liveMeta.rootID);
      const hpath = liveMeta.hpath || parentMeta?.hpath;
      const blockLabel = summarizeChildBlockLabel(rule, liveMeta);
      result.set(rule.blockID, {
        blockID: rule.blockID,
        rootID: liveMeta.rootID,
        notebookID: liveMeta.box,
        displayPath: formatNotebookHPath(liveMeta.box, hpath, liveMeta.rootID, notebooks),
        ...(blockLabel ? { blockLabel } : {}),
        exists: true,
      });
      continue;
    }

    const blockLabel = summarizeChildBlockLabel(rule, undefined);
    const parentMeta = metaMap.get(rule.rootID);
    if (parentMeta) {
      // Parent document is open and unlocked, so the child block was genuinely deleted.
      result.set(rule.blockID, {
        blockID: rule.blockID,
        rootID: rule.rootID,
        notebookID: parentMeta.box,
        displayPath: formatNotebookHPath(parentMeta.box, parentMeta.hpath, rule.rootID, notebooks),
        ...(blockLabel ? { blockLabel } : {}),
        exists: false,
        unavailable: false,
      });
      continue;
    }

    const knownNotebookID = isValidBlockID(rule.notebookID)
      ? rule.notebookID
      : (notebooks.has(rule.rootID) ? rule.rootID : undefined);
    const nb = knownNotebookID ? notebooks.get(knownNotebookID) : undefined;
    const unavailable = isNotebookUnavailable(nb);
    const displayPath = nb
      ? formatNotebookHPath(nb.id, undefined, rule.rootID, notebooks)
      : rule.rootID;
    result.set(rule.blockID, {
      blockID: rule.blockID,
      rootID: rule.rootID,
      ...(knownNotebookID ? { notebookID: knownNotebookID } : {}),
      displayPath,
      ...(blockLabel ? { blockLabel } : {}),
      exists: false,
      unavailable,
    });
  }

  return result;
}
