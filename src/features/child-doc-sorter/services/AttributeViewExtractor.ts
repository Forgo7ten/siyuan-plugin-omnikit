import { isAbortError } from "../../../core/feedback/UiFeedback.ts";
import type { KernelClient } from "../../../core/host/KernelClient.ts";
import type { Logger } from "../../../core/host/Logger.ts";
import { isValidBlockID } from "../policy/menuGate.ts";

/**
 * Positive 32-bit signed integer ceiling (`0x7fffffff`) safe for Go `int(*float64)` on all platforms.
 * SiYuan kernel (`kernel/model/attribute_view_render.go:1333-1406`) treats `pageSize < 1` (including `-1`)
 * as "fall back to `view.PageSize` (default 50)", whereas `0x7fffffff` renders all entries without truncation.
 */
export const MAX_SAFE_AV_PAGE_SIZE = 2_147_483_647;

export interface RenderAttributeViewResponse {
  error?: string;
  id?: string;
  viewID?: string;
  viewType?: string;
  view?: unknown;
}

function extractPrimaryBlockIDFromCellLike(entry: any): string | undefined {
  if (!entry || typeof entry !== "object") return undefined;
  const val = entry.value ?? entry;
  if (!val || typeof val !== "object") return undefined;
  const valueType = val.type ?? entry.valueType;
  if (valueType !== "block") return undefined;
  if (val.isDetached === true) return undefined;
  const candidateID = val.block?.id;
  return isValidBlockID(candidateID) ? candidateID : undefined;
}

function isHiddenGroupView(group: any): boolean {
  if (!group || typeof group !== "object") return true;
  // SiYuan `AVBaseInstance.groupHidden`: 0 = visible (including `groupFolded: true`),
  // 1 = hidden empty group, 2 = manually hidden group/column.
  return typeof group.groupHidden === "number" && group.groupHidden !== 0;
}

function visitViewInstance(view: any, out: string[], seen: Set<string>): void {
  if (!view || typeof view !== "object") return;

  // Grouped views (Table, List, Gallery, Kanban) expose nested sub-views under `groups`.
  if (Array.isArray(view.groups) && view.groups.length > 0) {
    for (const group of view.groups) {
      if (isHiddenGroupView(group)) continue;
      visitViewInstance(group, out, seen);
    }
  }

  // Table, List, and Calendar views expose entries under `rows[].cells[]`.
  if (Array.isArray(view.rows)) {
    for (const row of view.rows) {
      if (!row || !Array.isArray(row.cells)) continue;
      for (const cell of row.cells) {
        const blockID = extractPrimaryBlockIDFromCellLike(cell);
        if (blockID && !seen.has(blockID)) {
          seen.add(blockID);
          out.push(blockID);
          break;
        }
      }
    }
  }

  // Gallery and Kanban views expose entries under `cards[].values[]`.
  if (Array.isArray(view.cards)) {
    for (const card of view.cards) {
      if (!card || !Array.isArray(card.values)) continue;
      for (const fieldValue of card.values) {
        const blockID = extractPrimaryBlockIDFromCellLike(fieldValue);
        if (blockID && !seen.has(blockID)) {
          seen.add(blockID);
          out.push(blockID);
          break;
        }
      }
    }
  }
}

/**
 * Pure parser for `/api/av/renderAttributeView` `data` payloads.
 * Extracts non-detached primary-key (`type === "block"`) bound block IDs in rendered view order
 * across Table, List, Calendar, Gallery, Kanban, and visible (`groupHidden === 0`) `groups`.
 */
export function extractBoundBlockIDsFromRenderResult(data: unknown): string[] {
  if (!data || typeof data !== "object") return [];
  const res = data as RenderAttributeViewResponse;
  if (typeof res.error === "string" && res.error.length > 0) {
    return [];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  visitViewInstance(res.view, out, seen);
  return out;
}

/**
 * Fetches the active view of an AttributeView database block via SiYuan's read-safe
 * `/api/av/renderAttributeView` contract (`pageSize: MAX_SAFE_AV_PAGE_SIZE`, `createIfNotExist: false`)
 * and returns ordered non-detached primary-key bound block IDs.
 */
export async function fetchAttributeViewBoundBlockIDs(
  kernel: KernelClient,
  avID: string,
  blockID: string,
  signal?: AbortSignal,
  logger?: Logger,
): Promise<string[]> {
  if (!isValidBlockID(avID)) return [];
  try {
    const response = await kernel.post<RenderAttributeViewResponse>(
      "/api/av/renderAttributeView",
      {
        id: avID,
        blockID: isValidBlockID(blockID) ? blockID : "",
        page: 1,
        pageSize: MAX_SAFE_AV_PAGE_SIZE,
        createIfNotExist: false,
      },
      { signal },
    );
    return extractBoundBlockIDsFromRenderResult(response.data);
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) {
      throw error;
    }
    logger?.warn(`读取数据库属性视图主键失败 (avID=${avID}, blockID=${blockID})`, error);
    return [];
  }
}
