/**
 * Pure-function adapters for standard SiYuan Protyle editor contexts and signals.
 */

import { isInsideProtectedContainer } from "./dom.ts";

export interface ProtyleRunner {
  updateTransactionElement(element: Element, oldHTML: string): void | Promise<void>;
  updateBatchTransaction?: (nodeElements: Element[], cb: (e: HTMLElement) => void) => void;
  flushPendingTransactions?: () => Promise<void>;
}

function unwrapDetail(context: unknown): any {
  if (!context || typeof context !== "object") return undefined;
  return (context as { detail?: any }).detail ?? context;
}

function unwrapProtyle(target: any): any {
  return target?.protyle && typeof target.protyle === "object" ? target.protyle : target;
}

function asElement(value: unknown, requiredMethods: readonly string[] = []): HTMLElement | undefined {
  if (!value || typeof value !== "object") return undefined;
  if (typeof HTMLElement !== "undefined") return value instanceof HTMLElement ? value : undefined;
  if (requiredMethods.length === 0) {
    return typeof (value as { tagName?: unknown }).tagName === "string" ? (value as HTMLElement) : undefined;
  }
  return requiredMethods.every(m => typeof (value as Record<string, unknown>)[m] === "function")
    ? (value as HTMLElement)
    : undefined;
}

/**
 * Standard extraction of document root ID from SiYuan editor instances and event details.
 */
export function resolveEditorRootID(context: unknown): string | undefined {
  const target = unwrapDetail(context);
  if (!target) return undefined;
  const inner = unwrapProtyle(target);
  const candidate = inner?.block?.rootID ?? target?.block?.rootID ?? target?.data?.rootID;
  return typeof candidate === "string" && candidate.length > 0 ? candidate : undefined;
}

/**
 * Standard extraction of notebook (box) ID from SiYuan editor instances and event details.
 */
export function resolveNotebookID(context: unknown): string | undefined {
  const target = unwrapDetail(context);
  if (!target) return undefined;
  const inner = unwrapProtyle(target);
  const candidate =
    inner?.notebookId ??
    inner?.block?.box ??
    target?.notebookId ??
    target?.block?.box ??
    target?.data?.box ??
    (typeof target?.items?.[0]?.notebookId === "string" ? target.items[0].notebookId : undefined);
  return typeof candidate === "string" && candidate.length > 0 ? candidate : undefined;
}

/**
 * Standard extraction of Protyle editor element (.protyle) from event details or instances.
 */
export function resolveProtyleElement(context: unknown): HTMLElement | undefined {
  const target = unwrapDetail(context);
  return asElement(unwrapProtyle(target)?.element);
}

/**
 * Standard extraction of Protyle WYSIWYG editable root element from event details or instances.
 */
export function resolveWysiwygElement(context: unknown): HTMLElement | undefined {
  const target = unwrapDetail(context);
  return asElement(unwrapProtyle(target)?.wysiwyg?.element, ["addEventListener", "contains"]);
}

/**
 * Extract a runnable protyle transaction runner from Protyle instances, IProtyle wrappers, or event details.
 */
export function resolveProtyleRunner(context: unknown): ProtyleRunner | null {
  const target = unwrapDetail(context);
  if (!target) return null;
  const inner = target?.protyle && typeof target.protyle === "object" ? target.protyle : undefined;
  const candidates: unknown[] = [
    target,
    typeof target.getInstance === "function" ? target.getInstance() : undefined,
  ];
  if (inner) {
    candidates.push(inner, typeof inner.getInstance === "function" ? inner.getInstance() : undefined);
  }
  for (const c of candidates) {
    if (c && typeof (c as ProtyleRunner).updateTransactionElement === "function") {
      if (typeof (c as ProtyleRunner).updateBatchTransaction === "function") {
        return c as ProtyleRunner;
      }
      const batchOwner = candidates.find(
        item => item && typeof (item as ProtyleRunner).updateBatchTransaction === "function",
      ) as ProtyleRunner | undefined;
      if (batchOwner?.updateBatchTransaction) {
        return {
          updateTransactionElement: (c as ProtyleRunner).updateTransactionElement.bind(c),
          updateBatchTransaction: batchOwner.updateBatchTransaction.bind(batchOwner),
          flushPendingTransactions:
            typeof (c as ProtyleRunner).flushPendingTransactions === "function"
              ? (c as ProtyleRunner).flushPendingTransactions!.bind(c)
              : undefined,
        };
      }
      return c as ProtyleRunner;
    }
  }
  return null;
}

/**
 * Safely enumerate open SiYuan editors without failing initialization if the host getter throws.
 */
export function listEditorsSafe(
  getter: (() => unknown[]) | undefined,
  logger?: { warn: (message: string, data?: unknown) => void },
): unknown[] {
  if (typeof getter !== "function") return [];
  try {
    const list = getter();
    return Array.isArray(list) ? list : [];
  } catch (error) {
    logger?.warn("枚举已打开编辑器失败，将依赖后续生命周期事件注册", error);
    return [];
  }
}

function extractProtyleObject(target: any): any {
  if (!target || typeof target !== "object") return undefined;
  if (target.protyle && typeof target.protyle === "object") return target.protyle;
  if ("menu" in target || "blockElements" in target) return undefined;
  return target;
}

function hasClass(el: Element | null | undefined, className: string): boolean {
  if (!el) return false;
  if (el.classList?.contains?.(className) === true) return true;
  const attrClass = el.getAttribute?.("class");
  return typeof attrClass === "string" && attrClass.split(/\s+/).includes(className);
}

function isWysiwygRoot(el: Element | null | undefined, wysiwyg: unknown): boolean {
  return Boolean(el && ((wysiwyg && el === wysiwyg) || hasClass(el, "protyle-wysiwyg")));
}

function isEditorBoundaryOrOutside(
  el: Element | null | undefined,
  node: Element,
  wysiwyg: any,
  protyleEl: unknown,
): boolean {
  if (!el) return true;
  if (isWysiwygRoot(el, wysiwyg) || (protyleEl && el === protyleEl) || hasClass(el, "protyle")) {
    return true;
  }
  if (typeof wysiwyg?.contains === "function" && wysiwyg.contains(node) && !wysiwyg.contains(el)) {
    return true;
  }
  return false;
}

function isEditableContentDescendant(
  candidate: Element,
  scopeRoot: Element,
  wysiwyg: any,
  protyleEl: unknown,
): boolean {
  if (isInsideProtectedContainer(candidate)) return false;
  const ro = candidate.closest?.('[custom-sy-readonly="true"]');
  if (
    ro &&
    ro !== scopeRoot &&
    !isEditorBoundaryOrOutside(ro, candidate, wysiwyg, protyleEl) &&
    (typeof scopeRoot.contains !== "function" || scopeRoot.contains(ro))
  ) {
    return false;
  }
  return true;
}

/**
 * Checks whether a Protyle editor instance or target block/node is in read-only / locked mode.
 */
export function isProtyleReadOnly(context: unknown, node?: Element | null): boolean {
  const siyuanGlobal = (
    globalThis as { window?: { siyuan?: { config?: { readonly?: boolean }; isPublish?: boolean } } }
  ).window?.siyuan;
  if (siyuanGlobal?.config?.readonly === true || siyuanGlobal?.isPublish === true) {
    return true;
  }

  const target = unwrapDetail(context);
  const protyle = extractProtyleObject(target);
  if (protyle?.disabled === true || target?.disabled === true) return true;

  const protyleEl = protyle?.element;
  if (protyleEl?.getAttribute?.("disabled-forever") === "true") return true;

  const wysiwyg = protyle?.wysiwyg?.element;
  const wysiwygReadonly = wysiwyg?.getAttribute?.("data-readonly");
  if (wysiwygReadonly === "true") return true;
  if (wysiwygReadonly !== "false" && wysiwyg?.getAttribute?.("custom-sy-readonly") === "true") {
    return true;
  }

  if (!node || isWysiwygRoot(node, wysiwyg)) return false;

  const roAncestor = node.closest?.('[custom-sy-readonly="true"]');
  if (roAncestor && !isEditorBoundaryOrOutside(roAncestor, node, wysiwyg, protyleEl)) {
    return true;
  }

  const ceAncestor = node.closest?.("[contenteditable]");
  if (ceAncestor && !isEditorBoundaryOrOutside(ceAncestor, node, wysiwyg, protyleEl)) {
    return ceAncestor.getAttribute?.("contenteditable") === "false";
  }

  if (typeof node.querySelectorAll === "function") {
    let editableCandidates = Array.from(
      node.querySelectorAll('[contenteditable="true"], [contenteditable="plaintext-only"]') ?? [],
    );
    if (editableCandidates.length === 0 && typeof node.querySelector === "function") {
      const fallbackEditable = node.querySelector('[contenteditable="true"]');
      if (fallbackEditable) editableCandidates = [fallbackEditable];
    }
    const hasEditableDescendant = editableCandidates.some(el =>
      isEditableContentDescendant(el, node, wysiwyg, protyleEl),
    );
    if (!hasEditableDescendant) {
      const lockedDescendants = node.querySelectorAll(
        '[contenteditable="false"][spellcheck], [custom-sy-readonly="true"]',
      );
      if (
        (lockedDescendants?.length ?? 0) > 0 ||
        Boolean(node.querySelector?.('[contenteditable="false"][spellcheck]')) ||
        Boolean(node.querySelector?.('[custom-sy-readonly="true"]'))
      ) {
        return true;
      }
    }
  } else if (typeof node.querySelector === "function") {
    const editableEl =
      node.querySelector('[contenteditable="true"], [contenteditable="plaintext-only"]') ??
      node.querySelector('[contenteditable="true"]');
    const hasEditableDescendant = Boolean(
      editableEl && isEditableContentDescendant(editableEl, node, wysiwyg, protyleEl),
    );
    if (!hasEditableDescendant) {
      const hasLockedDescendant = Boolean(
        node.querySelector('[contenteditable="false"][spellcheck], [custom-sy-readonly="true"]') ??
          node.querySelector('[contenteditable="false"][spellcheck]') ??
          node.querySelector('[custom-sy-readonly="true"]'),
      );
      if (hasLockedDescendant) return true;
    }
  }

  return false;
}

/**
 * Flush pending Protyle editor transactions when supported by the host editor instance.
 */
export async function flushProtyleTransactions(context: unknown): Promise<void> {
  const runner = resolveProtyleRunner(context);
  if (typeof runner?.flushPendingTransactions === "function") {
    await runner.flushPendingTransactions();
    return;
  }
  const target = unwrapDetail(context);
  const instance = typeof target?.getInstance === "function" ? target.getInstance() : target;
  if (typeof instance?.flushPendingTransactions === "function") {
    await instance.flushPendingTransactions();
    return;
  }
  const inner = unwrapProtyle(target);
  if (typeof inner?.flushPendingTransactions === "function") {
    await inner.flushPendingTransactions();
  }
}

/**
 * Combine multiple abort signals using modern native AbortSignal.any.
 */
export function combineSignals(...signals: (AbortSignal | undefined)[]): AbortSignal | undefined {
  const valid = signals.filter((s): s is AbortSignal => !!s);
  if (valid.length === 0) return undefined;
  if (valid.length === 1) return valid[0];
  return AbortSignal.any(valid);
}
