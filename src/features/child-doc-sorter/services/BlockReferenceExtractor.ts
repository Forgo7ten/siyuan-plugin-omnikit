import { isAbortError } from "../../../core/feedback/UiFeedback.ts";
import type { KernelClient } from "../../../core/host/KernelClient.ts";
import type { Logger } from "../../../core/host/Logger.ts";
import { isValidBlockID } from "../policy/menuGate.ts";
import { fetchAttributeViewBoundBlockIDs } from "./AttributeViewExtractor.ts";

export interface ReferenceExtractionOptions {
  /** Reserved extension point for `siyuan://blocks/<id>` inline links; defaults to `false` (block-ref only). */
  includeBlockLinks?: boolean;
  /** Optional restrictor: when set, only blocks whose `data-node-id` (or an ancestor's `data-node-id`) is in this set are extracted. */
  restrictToBlockIDs?: ReadonlySet<string>;
}

export type DomStreamItem =
  | { kind: "ref"; targetID: string }
  | { kind: "av"; blockID: string; avID: string };

export interface DomExtractionPlan {
  items: DomStreamItem[];
  /** AttributeView IDs discovered strictly within the active extraction scope. */
  discoveredAvIDs: string[];
}

export interface ResolvedDomReferences {
  orderedIDs: string[];
  discoveredAvIDs: string[];
}

interface SimpleElement {
  readonly tagName: string;
  getAttribute(name: string): string | null;
  readonly children: ArrayLike<SimpleElement>;
}

const SKIP_SUBTREE_DATA_TYPES = new Set([
  "NodeCodeBlock",
  "NodeBlockQueryEmbed",
  "NodeQueryEmbed",
  "NodeMathBlock",
  "NodeHTMLBlock",
]);

const SKIP_TAG_NAMES = new Set(["pre", "code", "script", "style", "svg", "textarea"]);

const VOID_HTML_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);

const DOM_BATCH_SIZE = 64;

function hasToken(spaceSeparated: string | null | undefined, token: string): boolean {
  if (!spaceSeparated) return false;
  return spaceSeparated.split(/\s+/).includes(token);
}

function parseSiyuanBlockLinkHref(href: string | null | undefined): string | undefined {
  if (!href) return undefined;
  const trimmed = href.trim();
  const m = /^siyuan:\/\/blocks\/(\d{14}-[a-zA-Z0-9]{7})(?:[/?#]|$)/.exec(trimmed);
  return m ? m[1] : undefined;
}

class LiteElement implements SimpleElement {
  readonly childList: LiteElement[] = [];
  constructor(
    readonly tagName: string,
    private readonly attrs: ReadonlyMap<string, string>,
  ) {}

  get children(): ArrayLike<LiteElement> {
    return this.childList;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name.toLowerCase()) ?? null;
  }
}

function parseAttributesLinear(raw: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const len = raw.length;
  let i = 0;
  while (i < len) {
    while (i < len && /\s/.test(raw[i]!)) i++;
    if (i >= len || raw[i] === "/") break;
    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(raw[i]!)) i++;
    const name = raw.slice(nameStart, i).toLowerCase();
    if (!name) {
      i++;
      continue;
    }
    while (i < len && /\s/.test(raw[i]!)) i++;
    if (i < len && raw[i] === "=") {
      i++;
      while (i < len && /\s/.test(raw[i]!)) i++;
      if (i < len && (raw[i] === '"' || raw[i] === "'")) {
        const quote = raw[i]!;
        i++;
        const valStart = i;
        while (i < len && raw[i] !== quote) i++;
        attrs.set(name, raw.slice(valStart, i));
        if (i < len && raw[i] === quote) i++;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(raw[i]!)) i++;
        attrs.set(name, raw.slice(valStart, i));
      }
    } else {
      attrs.set(name, "");
    }
  }
  return attrs;
}

/**
 * Linear O(N) non-backtracking HTML fragment parser used only in non-browser runtimes (Node tests).
 * In SiYuan's browser/Electron runtime, native C++ `DOMParser` is always used first.
 */
function parseHtmlFragmentFallback(html: string): SimpleElement {
  const root = new LiteElement("BODY", new Map());
  const stack: LiteElement[] = [root];
  const len = html.length;
  let i = 0;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;

    if (html.startsWith("<!--", lt)) {
      const endComment = html.indexOf("-->", lt + 4);
      if (endComment < 0) break;
      i = endComment + 3;
      continue;
    }

    let cursor = lt + 1;
    let isClosing = false;
    if (cursor < len && html[cursor] === "/") {
      isClosing = true;
      cursor++;
    }

    if (cursor >= len || !/[a-zA-Z]/.test(html[cursor]!)) {
      i = lt + 1;
      continue;
    }

    const nameStart = cursor;
    while (cursor < len && /[a-zA-Z0-9:-]/.test(html[cursor]!)) cursor++;
    const tagLower = html.slice(nameStart, cursor).toLowerCase();
    const tagUpper = tagLower.toUpperCase();

    // Advance to closing `>`, respecting quoted attribute values so `<` or `>` inside quotes never split tags.
    const attrStart = cursor;
    let quote: string | null = null;
    while (cursor < len) {
      const ch = html[cursor]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      cursor++;
    }
    if (cursor >= len) break;

    const rawInside = html.slice(attrStart, cursor);
    i = cursor + 1;

    if (isClosing) {
      for (let s = stack.length - 1; s >= 1; s--) {
        if (stack[s]!.tagName === tagUpper) {
          stack.length = s;
          break;
        }
      }
      continue;
    }

    const trimmedInside = rawInside.trimEnd();
    const selfClosing = trimmedInside.endsWith("/") || VOID_HTML_TAGS.has(tagLower);
    const attrSlice = trimmedInside.endsWith("/") ? trimmedInside.slice(0, -1) : rawInside;
    const attrs = parseAttributesLinear(attrSlice);
    const el = new LiteElement(tagUpper, attrs);
    stack[stack.length - 1]!.childList.push(el);

    if (!selfClosing) {
      stack.push(el);
    }
  }

  return root;
}

function parseDomRoot(domHtml: string): SimpleElement {
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(domHtml, "text/html");
    return doc.body as unknown as SimpleElement;
  }
  return parseHtmlFragmentFallback(domHtml);
}

/**
 * Scans a SiYuan BlockDOM HTML fragment in strict depth-first document order.
 * Skips protected containers (`NodeCodeBlock`, `NodeMathBlock`, `NodeHTMLBlock`, `NodeBlockQueryEmbed`, `.protyle-wysiwyg__embed`, `pre`, `code`),
 * while preserving `NodeAttributeView` blocks at their exact document-flow position and only reporting
 * `discoveredAvIDs` within the active target scope.
 */
export function scanBlockDomStream(
  domHtml: string,
  options?: ReferenceExtractionOptions,
): DomExtractionPlan {
  const items: DomStreamItem[] = [];
  const discoveredAvSet = new Set<string>();

  if (!domHtml || typeof domHtml !== "string") {
    return { items, discoveredAvIDs: [] };
  }

  const includeBlockLinks = options?.includeBlockLinks === true;
  const restrictSet = options?.restrictToBlockIDs;
  const root = parseDomRoot(domHtml);

  const walk = (parent: SimpleElement, parentAllowed: boolean): void => {
    const children = parent.children;
    for (let idx = 0; idx < children.length; idx++) {
      const el = children[idx]!;
      const tag = el.tagName.toLowerCase();
      const dataType = el.getAttribute("data-type") ?? "";
      const classAttr = el.getAttribute("class") ?? "";

      if (
        SKIP_TAG_NAMES.has(tag) ||
        SKIP_SUBTREE_DATA_TYPES.has(dataType) ||
        hasToken(classAttr, "protyle-wysiwyg__embed") ||
        hasToken(classAttr, "render-node")
      ) {
        continue;
      }

      const nodeID = el.getAttribute("data-node-id") ?? "";
      const withinScope = restrictSet === undefined
        ? true
        : (parentAllowed || (isValidBlockID(nodeID) && restrictSet.has(nodeID)));

      if (dataType === "NodeAttributeView") {
        const avID = el.getAttribute("data-av-id") ?? "";
        if (withinScope && isValidBlockID(avID)) {
          discoveredAvSet.add(avID);
          items.push({
            kind: "av",
            blockID: isValidBlockID(nodeID) ? nodeID : "",
            avID,
          });
        }
        continue;
      }

      if (withinScope && tag === "span") {
        if (hasToken(dataType, "block-ref")) {
          const refID = el.getAttribute("data-id") ?? "";
          if (isValidBlockID(refID)) {
            items.push({ kind: "ref", targetID: refID });
          }
        } else if (includeBlockLinks && hasToken(dataType, "a")) {
          const linkID = parseSiyuanBlockLinkHref(el.getAttribute("data-href"));
          if (linkID) {
            items.push({ kind: "ref", targetID: linkID });
          }
        }
      }

      walk(el, withinScope);
    }
  };

  walk(root, restrictSet === undefined);

  return {
    items,
    discoveredAvIDs: [...discoveredAvSet],
  };
}

/**
 * Resolves a `DomExtractionPlan` by expanding any `NodeAttributeView` items in place
 * through `/api/av/renderAttributeView` (sharing an optional `avCache`) and deduplicating by first appearance.
 */
export async function resolveDomExtractionPlan(
  plan: DomExtractionPlan,
  kernel: KernelClient,
  signal?: AbortSignal,
  logger?: Logger,
  sharedAvCache?: Map<string, Promise<string[]>>,
): Promise<ResolvedDomReferences> {
  const avCache = sharedAvCache ?? new Map<string, Promise<string[]>>();
  const avResults = new Map<string, string[]>();

  for (const item of plan.items) {
    if (item.kind !== "av") continue;
    const cacheKey = `${item.blockID}:${item.avID}`;
    let pending = avCache.get(cacheKey);
    if (!pending) {
      pending = fetchAttributeViewBoundBlockIDs(
        kernel,
        item.avID,
        item.blockID,
        signal,
        logger,
      );
      avCache.set(cacheKey, pending);
    }
    avResults.set(cacheKey, await pending);
  }

  const orderedIDs: string[] = [];
  const seen = new Set<string>();
  for (const item of plan.items) {
    if (item.kind === "ref") {
      if (!seen.has(item.targetID)) {
        seen.add(item.targetID);
        orderedIDs.push(item.targetID);
      }
    } else {
      const bound = avResults.get(`${item.blockID}:${item.avID}`) ?? [];
      for (const id of bound) {
        if (!seen.has(id)) {
          seen.add(id);
          orderedIDs.push(id);
        }
      }
    }
  }

  return {
    orderedIDs,
    discoveredAvIDs: plan.discoveredAvIDs,
  };
}

/**
 * Batch-fetches BlockDOM strings via `/api/block/getBlockDOMs` (with `notebook` for encrypted boxes),
 * falling back to `/api/block/getBlockDOM` only if the batch endpoint fails.
 */
export async function fetchBlockDomsByIDs(
  kernel: KernelClient,
  blockIDs: readonly string[],
  options?: {
    notebook?: string;
    signal?: AbortSignal;
    logger?: Logger;
  },
): Promise<Map<string, string>> {
  const validIDs = [...new Set(blockIDs.filter(isValidBlockID))];
  const doms = new Map<string, string>();
  if (validIDs.length === 0) return doms;

  const signal = options?.signal;
  const notebook = options?.notebook ?? "";

  for (let offset = 0; offset < validIDs.length; offset += DOM_BATCH_SIZE) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const chunk = validIDs.slice(offset, offset + DOM_BATCH_SIZE);
    try {
      const res = await kernel.post<Record<string, unknown>>(
        "/api/block/getBlockDOMs",
        { ids: chunk, notebook },
        { signal },
      );
      if (res.data && typeof res.data === "object") {
        for (const id of chunk) {
          const dom = res.data[id];
          if (typeof dom === "string") {
            doms.set(id, dom);
          }
        }
        continue;
      }
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
      options?.logger?.debug("批量 getBlockDOMs 失败，降级逐块 getBlockDOM", error);
    }

    for (const id of chunk) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const single = await kernel.post<{ id?: string; dom?: string }>(
        "/api/block/getBlockDOM",
        notebook ? { id, notebook } : { id },
        { signal },
      );
      if (typeof single.data?.dom === "string") {
        doms.set(id, single.data.dom);
      }
    }
  }

  return doms;
}

/**
 * Reads full persisted BlockDOM for a document (or single block) and resolves
 * all block references and AttributeView primary keys in top-to-bottom order.
 */
export async function extractOrderedReferencesFromBlock(
  kernel: KernelClient,
  blockOrDocID: string,
  options?: ReferenceExtractionOptions & {
    notebook?: string;
    signal?: AbortSignal;
    logger?: Logger;
    avCache?: Map<string, Promise<string[]>>;
  },
): Promise<ResolvedDomReferences> {
  if (!isValidBlockID(blockOrDocID)) {
    return { orderedIDs: [], discoveredAvIDs: [] };
  }
  const domMap = await fetchBlockDomsByIDs(kernel, [blockOrDocID], {
    notebook: options?.notebook,
    signal: options?.signal,
    logger: options?.logger,
  });
  const dom = domMap.get(blockOrDocID) ?? "";
  const plan = scanBlockDomStream(dom, options);
  return resolveDomExtractionPlan(plan, kernel, options?.signal, options?.logger, options?.avCache);
}

/**
 * Extracts ordered references across an explicit ordered list of blocks (e.g., multi-block selection)
 * using batched `/api/block/getBlockDOMs` and a shared `avCache`, without expanding to unselected blocks.
 */
export async function extractOrderedReferencesFromBlocks(
  kernel: KernelClient,
  blockIDs: readonly string[],
  options?: ReferenceExtractionOptions & {
    notebook?: string;
    signal?: AbortSignal;
    logger?: Logger;
  },
): Promise<{ orderedIDs: string[]; discoveredAvIDs: string[] }> {
  const orderedValidIDs = blockIDs.filter(isValidBlockID);
  if (orderedValidIDs.length === 0) {
    return { orderedIDs: [], discoveredAvIDs: [] };
  }

  const domMap = await fetchBlockDomsByIDs(kernel, orderedValidIDs, {
    notebook: options?.notebook,
    signal: options?.signal,
    logger: options?.logger,
  });

  const avCache = new Map<string, Promise<string[]>>();
  const mergedIDs: string[] = [];
  const seenIDs = new Set<string>();
  const discoveredAvSet = new Set<string>();

  for (const blockID of orderedValidIDs) {
    const dom = domMap.get(blockID) ?? "";
    if (!dom) continue;
    const plan = scanBlockDomStream(dom, options);
    const resolved = await resolveDomExtractionPlan(
      plan,
      kernel,
      options?.signal,
      options?.logger,
      avCache,
    );
    for (const avID of resolved.discoveredAvIDs) {
      discoveredAvSet.add(avID);
    }
    for (const id of resolved.orderedIDs) {
      if (!seenIDs.has(id)) {
        seenIDs.add(id);
        mergedIDs.push(id);
      }
    }
  }

  return {
    orderedIDs: mergedIDs,
    discoveredAvIDs: [...discoveredAvSet],
  };
}
