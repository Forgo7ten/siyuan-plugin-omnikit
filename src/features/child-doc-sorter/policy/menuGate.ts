export const SIYUAN_BLOCK_ID_RE = /^\d{14}-[a-zA-Z0-9]{7}$/;

export function isValidBlockID(value: unknown): value is string {
  return typeof value === "string" && SIYUAN_BLOCK_ID_RE.test(value);
}

const CONTAINER_NODE_TYPES = new Set([
  "NodeList",
  "NodeSuperBlock",
  "NodeBlockquote",
  "NodeCallout",
]);

const PROTECTED_BLOCK_TYPES = new Set([
  "NodeCodeBlock",
  "NodeBlockQueryEmbed",
  "NodeQueryEmbed",
  "NodeMathBlock",
  "NodeHTMLBlock",
]);

const PROTECTED_ANCESTOR_SELECTOR = [
  '[data-type="NodeCodeBlock"]',
  '[data-type="NodeBlockQueryEmbed"]',
  '[data-type="NodeQueryEmbed"]',
  '[data-type="NodeMathBlock"]',
  '[data-type="NodeHTMLBlock"]',
  ".protyle-wysiwyg__embed",
  ".render-node",
  "pre",
  "code",
].join(", ");

function isProtectedBlockElement(el: any): boolean {
  if (!el || typeof el !== "object") return false;
  const nodeType = el.getAttribute?.("data-type") ?? "";
  if (PROTECTED_BLOCK_TYPES.has(nodeType)) return true;
  if (el.classList?.contains?.("protyle-wysiwyg__embed")) return true;
  const classAttr = el.getAttribute?.("class") ?? "";
  return typeof classAttr === "string" && classAttr.split(/\s+/).includes("protyle-wysiwyg__embed");
}

function isNestedInProtectedSubtree(candidate: any, rootEl: any): boolean {
  let cur = candidate?.parentElement ?? null;
  while (cur && cur !== rootEl) {
    if (isProtectedBlockElement(cur)) return true;
    const tag = typeof cur.tagName === "string" ? cur.tagName.toLowerCase() : "";
    if (tag === "pre" || tag === "code") return true;
    cur = cur.parentElement ?? null;
  }
  if (typeof candidate?.closest === "function") {
    const protectedAncestor = candidate.closest(PROTECTED_ANCESTOR_SELECTOR);
    if (protectedAncestor && protectedAncestor !== rootEl && rootEl?.contains?.(protectedAncestor) !== false) {
      return true;
    }
  }
  return false;
}

function isVirtualizedBlockElement(el: any): boolean {
  if (!el || typeof el !== "object") return false;
  if (
    el.getAttribute?.("data-list-virtualization-scope") !== null &&
    el.getAttribute?.("data-list-virtualization-scope") !== undefined
  ) {
    return true;
  }
  if (
    el.getAttribute?.("data-sy-table-virtual-id") !== null &&
    el.getAttribute?.("data-sy-table-virtual-id") !== undefined
  ) {
    return true;
  }
  if (typeof el.querySelector === "function") {
    return Boolean(
      el.querySelector(
        "[data-list-virtualization-scope], [data-sy-table-virtual-id], tr[data-sy-table-virtual-rows]",
      ),
    );
  }
  return false;
}

function hasActionableRefOrAvInElement(el: any): boolean {
  if (!el || typeof el !== "object" || isProtectedBlockElement(el)) return false;
  const nodeType = el.getAttribute?.("data-type");
  if (nodeType === "NodeAttributeView") return true;
  if (isVirtualizedBlockElement(el)) return true;

  const selector = 'span[data-type~="block-ref"], [data-type="NodeAttributeView"]';
  if (typeof el.querySelectorAll === "function") {
    const matches = el.querySelectorAll(selector);
    if (matches) {
      for (const match of Array.from(matches as ArrayLike<any>)) {
        if (!isNestedInProtectedSubtree(match, el)) return true;
      }
    }
    return false;
  }

  if (typeof el.querySelector === "function") {
    const found = el.querySelector(selector);
    if (found && !isNestedInProtectedSubtree(found, el)) return true;
  }
  return false;
}

export interface BlockMenuInspectResult {
  kind: "none" | "single-av" | "single-block" | "multi-block";
  blockID?: string;
  avID?: string;
  blockIDs?: string[];
  hasActionableRefs: boolean;
}

/**
 * Classifies a `click-blockicon` context:
 * - Protected blocks (`NodeCodeBlock`, `NodeBlockQueryEmbed`, `NodeMathBlock`, `NodeHTMLBlock`): hidden (`"none"`)
 * - Single `NodeAttributeView`: always shown (allows pre-enabling auto-sort on empty databases)
 * - Single container block (`NodeList`, `NodeSuperBlock`, `NodeBlockquote`, `NodeCallout`), block with refs/nested AV,
 *   or already-bound block: shown
 * - Plain text paragraph without refs and not bound: hidden (`"none"`)
 * - Multi-block selection: shown only when at least one non-protected selected block contains a block-ref or AV
 */
export function classifyBlockMenuTarget(
  blockElements: readonly any[],
  fallbackElement: any,
  isBlockAutoBound: (blockID: string) => boolean,
): BlockMenuInspectResult {
  const elements = blockElements.length > 0
    ? blockElements
    : (fallbackElement ? [fallbackElement] : []);
  if (elements.length === 0) {
    return { kind: "none", hasActionableRefs: false };
  }

  if (elements.length > 1) {
    const blockIDs: string[] = [];
    let hasRefs = false;
    for (const el of elements) {
      if (isProtectedBlockElement(el)) continue;
      const id = el?.getAttribute?.("data-node-id");
      if (isValidBlockID(id)) blockIDs.push(id);
      if (hasActionableRefOrAvInElement(el)) hasRefs = true;
    }
    if (blockIDs.length === 0 || !hasRefs) {
      return { kind: "none", hasActionableRefs: false };
    }
    return {
      kind: "multi-block",
      blockIDs,
      hasActionableRefs: true,
    };
  }

  const target = elements[0];
  if (isProtectedBlockElement(target)) {
    return { kind: "none", hasActionableRefs: false };
  }

  const blockID = target?.getAttribute?.("data-node-id");
  if (!isValidBlockID(blockID)) {
    return { kind: "none", hasActionableRefs: false };
  }
  const nodeType = target?.getAttribute?.("data-type") ?? "";

  if (nodeType === "NodeAttributeView") {
    const rawAvID = target?.getAttribute?.("data-av-id") ?? "";
    const avID = isValidBlockID(rawAvID) ? rawAvID : undefined;
    return {
      kind: "single-av",
      blockID,
      avID,
      hasActionableRefs: Boolean(avID),
    };
  }

  const hasRefs = hasActionableRefOrAvInElement(target);
  const isContainer = CONTAINER_NODE_TYPES.has(nodeType);
  const alreadyBound = isBlockAutoBound(blockID);

  if (!hasRefs && !isContainer && !alreadyBound) {
    return { kind: "none", hasActionableRefs: false };
  }

  return {
    kind: "single-block",
    blockID,
    hasActionableRefs: hasRefs,
  };
}
