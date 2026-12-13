import { isAbortError } from "../../../core/feedback/UiFeedback.ts";
import type { KernelClient } from "../../../core/host/KernelClient.ts";
import { resolveEditorRootID, resolveNotebookID } from "../../../core/host/ProtyleAdapter.ts";
import type { NotebookSummary, WorkspaceNotebookNotice } from "../model/types.ts";
import { isValidBlockId } from "../policy/uri.ts";

export type ScannerKernel = Pick<KernelClient, "post">;

const SQL_PAGE_SIZE = 512;
const CHECK_EXIST_BATCH_SIZE = 200;
const DOM_BATCH_SIZE = 50;

export interface SqlRefRow {
  id?: string;
  block_id?: string;
  root_id?: string;
  box?: string;
  path?: string;
  def_block_id?: string;
  content?: string;
  markdown?: string;
  type?: string;
}

export interface SqlSpanRow {
  id?: string;
  block_id?: string;
  root_id?: string;
  box?: string;
  path?: string;
  content?: string;
  markdown?: string;
  type?: string;
}

export interface DocMeta {
  readonly boxID: string;
  readonly title: string;
  readonly hpath: string;
}

export function escapeSqlLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
}

export async function listWorkspaceNotebooks(
  kernel: ScannerKernel,
  signal?: AbortSignal,
): Promise<{
  notebooks: NotebookSummary[];
  boxDocEnabled: boolean;
  notice: WorkspaceNotebookNotice;
}> {
  const res = await kernel.post<{
    notebooks?: Array<{
      id?: string;
      name?: string;
      closed?: boolean;
      encrypted?: boolean;
      unlocked?: boolean;
      boxDocEnabled?: boolean;
    }>;
    boxDocEnabled?: boolean;
  }>("/api/notebook/lsNotebooks", {}, { signal });

  const rawList = Array.isArray(res.data?.notebooks) ? res.data!.notebooks : [];
  const notebooks: NotebookSummary[] = [];
  let closedCount = 0;
  let encryptedCount = 0;

  for (const entry of rawList) {
    if (!entry?.id) continue;
    const closed = entry.closed === true;
    const encrypted = entry.encrypted === true;
    const unlocked = encrypted ? entry.unlocked !== false && !closed : !closed;
    if (closed) closedCount += 1;
    if (encrypted) encryptedCount += 1;
    notebooks.push({
      id: entry.id,
      name: entry.name || entry.id,
      closed,
      encrypted,
      unlocked,
      boxDocEnabled: entry.boxDocEnabled === true || res.data?.boxDocEnabled === true,
    });
  }

  return {
    notebooks,
    boxDocEnabled: res.data?.boxDocEnabled === true,
    notice: { closedCount, encryptedCount },
  };
}

export async function checkBlocksExistMap(
  kernel: ScannerKernel,
  candidateIDs: Iterable<string>,
  signal?: AbortSignal,
  existingMap = new Map<string, boolean>(),
): Promise<Map<string, boolean>> {
  const uniqueValid = [...new Set([...candidateIDs].filter(id => isValidBlockId(id) && !existingMap.has(id)))];
  for (let offset = 0; offset < uniqueValid.length; offset += CHECK_EXIST_BATCH_SIZE) {
    throwIfAborted(signal);
    const chunk = uniqueValid.slice(offset, offset + CHECK_EXIST_BATCH_SIZE);
    const res = await kernel.post<Record<string, boolean>>(
      "/api/block/checkBlocksExist",
      { ids: chunk },
      { signal },
    );
    const data = res.data ?? {};
    for (const id of chunk) {
      existingMap.set(id, data[id] === true);
    }
  }
  return existingMap;
}

export async function querySqlPaginated<T>(
  kernel: ScannerKernel,
  stmtBase: string,
  signal?: AbortSignal,
): Promise<T[]> {
  const all: T[] = [];
  for (let offset = 0; ; offset += SQL_PAGE_SIZE) {
    throwIfAborted(signal);
    const stmt = `${stmtBase} LIMIT ${SQL_PAGE_SIZE} OFFSET ${offset}`;
    const res = await kernel.post<T[]>("/api/query/sql", { stmt, mode: "readonly" }, { signal });
    const rows = Array.isArray(res.data) ? res.data : [];
    all.push(...rows);
    if (rows.length < SQL_PAGE_SIZE) break;
  }
  return all;
}

export async function fetchBlockDOMsBatch(
  kernel: ScannerKernel,
  blockIDs: readonly string[],
  notebook: string | undefined,
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  const doms = new Map<string, string>();
  for (let offset = 0; offset < blockIDs.length; offset += DOM_BATCH_SIZE) {
    throwIfAborted(signal);
    const chunk = blockIDs.slice(offset, offset + DOM_BATCH_SIZE);
    const payload = notebook ? { ids: chunk, notebook } : { ids: chunk };
    try {
      const res = await kernel.post<Record<string, string>>("/api/block/getBlockDOMs", payload, { signal });
      const data = res.data ?? {};
      for (const id of chunk) {
        const dom = data[id];
        if (typeof dom === "string" && dom.length > 0) {
          doms.set(id, dom);
        }
      }
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
      for (const id of chunk) {
        throwIfAborted(signal);
        try {
          const single = await kernel.post<{ id?: string; dom?: string }>(
            "/api/block/getBlockDOM",
            notebook ? { id, notebook } : { id },
            { signal },
          );
          if (typeof single.data?.dom === "string" && single.data.dom.length > 0) {
            doms.set(id, single.data.dom);
          }
        } catch (singleErr) {
          if (signal?.aborted || isAbortError(singleErr)) throw singleErr;
        }
      }
    }
  }
  return doms;
}

export async function resolveDocumentMetadata(
  kernel: ScannerKernel,
  rootIDs: readonly string[],
  fallbackBoxByRoot: ReadonlyMap<string, string>,
  signal?: AbortSignal,
): Promise<Map<string, DocMeta>> {
  const metaMap = new Map<string, DocMeta>();
  const uniqueRoots = [...new Set(rootIDs.filter(Boolean))];
  if (uniqueRoots.length === 0) return metaMap;

  for (let offset = 0; offset < uniqueRoots.length; offset += CHECK_EXIST_BATCH_SIZE) {
    throwIfAborted(signal);
    const chunk = uniqueRoots.slice(offset, offset + CHECK_EXIST_BATCH_SIZE);
    const inList = chunk.map(id => `'${escapeSqlLiteral(id)}'`).join(", ");
    const res = await kernel.post<Array<{ id?: string; box?: string; content?: string; hpath?: string }>>(
      "/api/query/sql",
      {
        stmt: `SELECT id, box, content, hpath FROM blocks WHERE type = 'd' AND id IN (${inList}) LIMIT ${chunk.length}`,
        mode: "readonly",
      },
      { signal },
    );
    for (const row of Array.isArray(res.data) ? res.data : []) {
      if (!row?.id) continue;
      const title = row.content || row.hpath?.split("/").filter(Boolean).pop() || row.id;
      metaMap.set(row.id, {
        boxID: row.box || fallbackBoxByRoot.get(row.id) || "",
        title,
        hpath: row.hpath || `/${title}`,
      });
    }
  }

  for (const rootID of uniqueRoots) {
    if (metaMap.has(rootID)) continue;
    const box = fallbackBoxByRoot.get(rootID) ?? "";
    try {
      const info = await kernel.post<{ rootTitle?: string; box?: string; path?: string }>(
        "/api/block/getBlockInfo",
        box ? { id: rootID, notebook: box } : { id: rootID },
        { signal },
      );
      const title = info.data?.rootTitle || rootID;
      metaMap.set(rootID, {
        boxID: info.data?.box || box,
        title,
        hpath: `/${title}`,
      });
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
      metaMap.set(rootID, { boxID: box, title: rootID, hpath: `/${rootID}` });
    }
  }

  return metaMap;
}

export async function resolveSingleDocBoxAndMeta(
  kernel: ScannerKernel,
  openEditors: readonly unknown[],
  rootID: string,
  allNotebooks: readonly NotebookSummary[],
  signal?: AbortSignal,
): Promise<DocMeta> {
  let hintedBox: string | undefined;
  for (const editor of openEditors) {
    if (resolveEditorRootID(editor) === rootID) {
      hintedBox = resolveNotebookID(editor);
      if (hintedBox) break;
    }
  }

  let lastError: unknown;

  const tryBox = async (box?: string): Promise<DocMeta | null> => {
    try {
      const info = await kernel.post<{ rootTitle?: string; box?: string }>(
        "/api/block/getBlockInfo",
        box ? { id: rootID, notebook: box } : { id: rootID },
        { signal },
      );
      if (info.data) {
        const resolvedBox = info.data.box || box || "";
        const title = info.data.rootTitle || rootID;
        let hpath = `/${title}`;
        const nb = allNotebooks.find(n => n.id === resolvedBox);
        if (!nb?.encrypted) {
          const sqlRes = await kernel
            .post<Array<{ hpath?: string }>>(
              "/api/query/sql",
              {
                stmt: `SELECT hpath FROM blocks WHERE type = 'd' AND id = '${escapeSqlLiteral(rootID)}' LIMIT 1`,
                mode: "readonly",
              },
              { signal },
            )
            .catch(() => undefined);
          if (sqlRes?.data?.[0]?.hpath) {
            hpath = sqlRes.data[0].hpath;
          }
        }
        return { boxID: resolvedBox, title, hpath };
      }
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
      lastError = error;
    }
    return null;
  };

  if (hintedBox) {
    const direct = await tryBox(hintedBox);
    if (direct) return direct;
  }
  const normal = await tryBox(undefined);
  if (normal) return normal;

  for (const nb of allNotebooks) {
    if (!nb.closed && nb.encrypted && nb.unlocked && nb.id !== hintedBox) {
      const enc = await tryBox(nb.id);
      if (enc) return enc;
    }
  }

  if (lastError !== undefined) {
    throw lastError;
  }
  throw new Error(`Unable to resolve document metadata for ${rootID}`);
}
