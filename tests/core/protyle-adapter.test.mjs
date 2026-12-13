import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveEditorRootID,
  resolveNotebookID,
  resolveProtyleElement,
  resolveWysiwygElement,
  resolveProtyleRunner,
  isProtyleReadOnly,
  flushProtyleTransactions,
  listEditorsSafe,
  combineSignals,
} from "../../src/core/host/ProtyleAdapter.ts";

test("resolveEditorRootID unpacks rootID across standard event and editor structures", () => {
  // 1. Direct detail.data.rootID (e.g. click-editortitleicon)
  assert.equal(
    resolveEditorRootID({ detail: { data: { rootID: "root-detail-data-1" } } }),
    "root-detail-data-1",
  );

  // 2. Event detail: detail.protyle.block.rootID
  assert.equal(
    resolveEditorRootID({ detail: { protyle: { block: { rootID: "root-detail-protyle-2" } } } }),
    "root-detail-protyle-2",
  );

  // 3. IProtyle instance: protyle.block.rootID
  assert.equal(
    resolveEditorRootID({ block: { rootID: "root-block-3" } }),
    "root-block-3",
  );

  // 4. Protyle wrapper: { protyle: { block: { rootID } } }
  assert.equal(
    resolveEditorRootID({ protyle: { block: { rootID: "root-wrapper-4" } } }),
    "root-wrapper-4",
  );

  // 5. Non-object or empty returns undefined
  assert.equal(resolveEditorRootID(null), undefined);
  assert.equal(resolveEditorRootID(undefined), undefined);
  assert.equal(resolveEditorRootID("invalid"), undefined);
  assert.equal(resolveEditorRootID({}), undefined);
  assert.equal(resolveEditorRootID({ data: { rootID: "" } }), undefined);
});

test("resolveNotebookID unpacks notebook ID across standard structures", () => {
  // 1. Direct protyle.notebookId
  assert.equal(resolveNotebookID({ notebookId: "nb-1" }), "nb-1");

  // 2. protyle.block.box
  assert.equal(resolveNotebookID({ block: { box: "box-2" } }), "box-2");

  // 3. event detail: detail.protyle.notebookId
  assert.equal(resolveNotebookID({ detail: { protyle: { notebookId: "nb-3" } } }), "nb-3");

  // 4. event detail: detail.protyle.block.box
  assert.equal(resolveNotebookID({ detail: { protyle: { block: { box: "box-4" } } } }), "box-4");

  // 5. detail.data.box
  assert.equal(resolveNotebookID({ detail: { data: { box: "box-5" } } }), "box-5");

  // 6. open-menu-doctree: detail.items[0].notebookId
  assert.equal(
    resolveNotebookID({ detail: { items: [{ id: "doc-1", notebookId: "nb-6" }] } }),
    "nb-6",
  );

  // 7. Invalid returns undefined
  assert.equal(resolveNotebookID(null), undefined);
  assert.equal(resolveNotebookID({}), undefined);
  assert.equal(resolveNotebookID({ notebookId: "" }), undefined);
});

test("resolveProtyleElement extracts editor DOM element and enforces HTMLElement when present", () => {
  const mockElement = { tagName: "DIV", className: "protyle" };

  // 1. Direct element (non-DOM environment fallback checks tagName)
  assert.equal(resolveProtyleElement({ element: mockElement }), mockElement);

  // 2. detail.protyle.element
  assert.equal(
    resolveProtyleElement({ detail: { protyle: { element: mockElement } } }),
    mockElement,
  );

  // 3. Protyle wrapper: { protyle: { element } }
  assert.equal(resolveProtyleElement({ protyle: { element: mockElement } }), mockElement);

  // 4. When HTMLElement exists, plain objects with tagName are rejected
  const prevHTMLElement = globalThis.HTMLElement;
  class FakeHTMLElement {
    tagName = "DIV";
  }
  globalThis.HTMLElement = FakeHTMLElement;
  try {
    const realEl = new FakeHTMLElement();
    assert.equal(resolveProtyleElement({ element: realEl }), realEl);
    assert.equal(resolveProtyleElement({ element: mockElement }), undefined);
  } finally {
    globalThis.HTMLElement = prevHTMLElement;
  }

  // 5. Invalid
  assert.equal(resolveProtyleElement(null), undefined);
  assert.equal(resolveProtyleElement({}), undefined);
  assert.equal(resolveProtyleElement({ element: "not-an-element" }), undefined);
});

test("resolveWysiwygElement extracts editable wysiwyg element across Protyle, IProtyle, and event detail", () => {
  const wysiwygEl = { addEventListener() {}, contains() { return true; } };
  assert.equal(resolveWysiwygElement({ wysiwyg: { element: wysiwygEl } }), wysiwygEl);
  assert.equal(resolveWysiwygElement({ protyle: { wysiwyg: { element: wysiwygEl } } }), wysiwygEl);
  assert.equal(resolveWysiwygElement({ detail: { protyle: { wysiwyg: { element: wysiwygEl } } } }), wysiwygEl);
  assert.equal(resolveWysiwygElement({ wysiwyg: { element: { addEventListener() {} } } }), undefined);
  assert.equal(resolveWysiwygElement(null), undefined);
});

test("resolveProtyleRunner extracts runner with updateTransactionElement including event detail IProtyle", () => {
  // 1. Direct runner
  const directRunner = {
    updateTransactionElement(_element, _oldHTML) {},
  };
  assert.equal(resolveProtyleRunner(directRunner), directRunner);

  // 2. IProtyle with getInstance()
  const instanceRunner = {
    updateTransactionElement(_element, _oldHTML) {},
  };
  const iProtyle = {
    getInstance() {
      return instanceRunner;
    },
  };
  assert.equal(resolveProtyleRunner(iProtyle), instanceRunner);

  // 3. Event object with { detail: { protyle: IProtyle } }
  assert.equal(resolveProtyleRunner({ detail: { protyle: iProtyle } }), instanceRunner);

  // 4. Nested target.protyle
  const nestedWrapper = {
    protyle: directRunner,
  };
  assert.equal(resolveProtyleRunner(nestedWrapper), directRunner);

  // 5. Invalid target returns null
  assert.equal(resolveProtyleRunner(null), null);
  assert.equal(resolveProtyleRunner({}), null);
  assert.equal(resolveProtyleRunner({ updateTransactionElement: "not-a-function" }), null);

  // 6. Preserves or forwards updateBatchTransaction
  const batchCalls = [];
  const fullInstance = {
    tag: "full",
    updateTransactionElement() {},
    updateBatchTransaction(els, cb) {
      batchCalls.push({ self: this.tag, count: els.length, hasCb: typeof cb === "function" });
    },
  };
  const resolvedFull = resolveProtyleRunner({ getInstance: () => fullInstance });
  assert.equal(resolvedFull, fullInstance);
  resolvedFull.updateBatchTransaction([], () => {});
  assert.deepEqual(batchCalls, [{ self: "full", count: 0, hasCb: true }]);
});

test("listEditorsSafe handles missing, throwing, and non-array getters without breaking callers", () => {
  assert.deepEqual(listEditorsSafe(undefined), []);
  assert.deepEqual(listEditorsSafe(() => [{ id: 1 }]), [{ id: 1 }]);
  assert.deepEqual(listEditorsSafe(() => null), []);

  const warnings = [];
  const result = listEditorsSafe(
    () => { throw new TypeError("mobile.editor undefined"); },
    { warn(msg, err) { warnings.push({ msg, err }); } },
  );
  assert.deepEqual(result, []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].msg, /枚举已打开编辑器失败/);
});

test("combineSignals combines signals natively with AbortSignal.any", () => {
  // 1. 0 signals returns undefined
  assert.equal(combineSignals(), undefined);
  assert.equal(combineSignals(undefined, undefined), undefined);

  // 2. 1 valid signal returns the signal directly
  const c1 = new AbortController();
  assert.equal(combineSignals(c1.signal), c1.signal);
  assert.equal(combineSignals(undefined, c1.signal, undefined), c1.signal);

  // 3. Multiple signals returned combined signal
  const c2 = new AbortController();
  const c3 = new AbortController();
  const combined = combineSignals(c2.signal, c3.signal);
  assert.ok(combined);
  assert.equal(combined.aborted, false);

  // Aborting c3 should abort combined
  c3.abort(new Error("c3 cancelled"));
  assert.equal(combined.aborted, true);

  // 4. Already aborted signal
  const c4 = new AbortController();
  c4.abort("already aborted");
  const combinedAborted = combineSignals(c1.signal, c4.signal);
  assert.ok(combinedAborted);
  assert.equal(combinedAborted.aborted, true);
});


function matchesSelector(el, selector) {
  const classes = (el.getAttribute?.("class") ?? "").split(/\s+/).filter(Boolean);
  return selector.split(",").map(s => s.trim()).some(part => {
    if (!part) return false;
    const tokens = part.match(/([.#]?[a-zA-Z0-9_-]+|\[[^\]]+\])/g);
    if (!tokens || tokens.join("") !== part) return false;
    return tokens.every(token => {
      if (token.startsWith(".")) return classes.includes(token.slice(1));
      const exactAttr = token.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
      if (exactAttr) return el.getAttribute?.(exactAttr[1]) === exactAttr[2];
      const bareAttr = token.match(/^\[([a-zA-Z0-9_-]+)\]$/);
      if (bareAttr) return el.getAttribute?.(bareAttr[1]) !== null;
      return el.tagName === token.toUpperCase();
    });
  });
}

function createDomNode(tagName, attrs = {}, children = []) {
  const attrMap = new Map(Object.entries(attrs));
  const node = {
    tagName: tagName.toUpperCase(),
    parentNode: null,
    children: [],
    classList: {
      contains(name) {
        return (attrMap.get("class") ?? "").split(/\s+/).filter(Boolean).includes(name);
      },
    },
    getAttribute(name) {
      return attrMap.has(name) ? attrMap.get(name) : null;
    },
    setAttribute(name, value) {
      attrMap.set(name, String(value));
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === node) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    closest(selector) {
      let cur = node;
      while (cur) {
        if (matchesSelector(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(selector) {
      const result = [];
      const walk = parent => {
        for (const child of parent.children) {
          if (matchesSelector(child, selector)) result.push(child);
          walk(child);
        }
      };
      walk(node);
      return result;
    },
    querySelector(selector) {
      return node.querySelectorAll(selector)[0] ?? null;
    },
    appendChild(child) {
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
  };
  for (const child of children) node.appendChild(child);
  return node;
}

test("isProtyleReadOnly enforces editor-level and node-level dual read-only contract across desktop, mobile, temp-unlock, and protected containers", () => {
  // 1. Editor-level locks
  assert.equal(isProtyleReadOnly({ disabled: true }), true);
  assert.equal(isProtyleReadOnly({ protyle: { disabled: true } }), true);
  assert.equal(
    isProtyleReadOnly({
      protyle: {
        disabled: false,
        element: createDomNode("div", { class: "protyle", "disabled-forever": "true" }),
      },
    }),
    true,
  );
  assert.equal(
    isProtyleReadOnly({
      protyle: {
        disabled: false,
        wysiwyg: { element: createDomNode("div", { class: "protyle-wysiwyg", "data-readonly": "true" }) },
      },
    }),
    true,
  );
  // custom-sy-readonly="true" on wysiwyg without explicit data-readonly="false" is read-only
  assert.equal(
    isProtyleReadOnly({
      protyle: {
        disabled: false,
        wysiwyg: { element: createDomNode("div", { class: "protyle-wysiwyg", "custom-sy-readonly": "true" }) },
      },
    }),
    true,
  );

  // Global window.siyuan.config.readonly and window.siyuan.isPublish
  const prevWindow = globalThis.window;
  try {
    globalThis.window = { siyuan: { config: { readonly: true }, isPublish: false } };
    assert.equal(isProtyleReadOnly({ protyle: { disabled: false } }), true);

    globalThis.window = { siyuan: { config: { readonly: false }, isPublish: true } };
    assert.equal(isProtyleReadOnly({ protyle: { disabled: false } }), true);
  } finally {
    globalThis.window = prevWindow;
  }

  // Event detail missing `protyle` (e.g. menu detail with `detail.element` = inline link) must NOT treat detail.element as .protyle[disabled-forever]
  assert.equal(
    isProtyleReadOnly({
      detail: {
        menu: {},
        element: { getAttribute: () => "true" },
      },
    }),
    false,
  );

  // 2. Android / iPhone editable state: .protyle-wysiwyg[contenteditable="false"][data-readonly="false"] with disabled: false
  const mobileLink = createDomNode("span", { "data-type": "a", "data-href": "https://example.com" });
  const mobileEditable = createDomNode("div", { contenteditable: "true", spellcheck: "false" }, [mobileLink]);
  const mobileAttr = createDomNode("div", { class: "protyle-attr", contenteditable: "false" });
  const mobileBlock = createDomNode("div", { "data-node-id": "20260101000000-mobblk" }, [mobileEditable, mobileAttr]);
  const mobileWysiwyg = createDomNode(
    "div",
    { class: "protyle-wysiwyg", contenteditable: "false", "data-readonly": "false" },
    [mobileBlock],
  );
  const mobileProtyle = {
    disabled: false,
    element: createDomNode("div", { class: "protyle" }, [mobileWysiwyg]),
    wysiwyg: { element: mobileWysiwyg },
  };
  assert.equal(isProtyleReadOnly(mobileProtyle), false);
  assert.equal(isProtyleReadOnly(mobileProtyle, mobileWysiwyg), false);
  assert.equal(isProtyleReadOnly(mobileProtyle, mobileBlock), false);
  assert.equal(isProtyleReadOnly(mobileProtyle, mobileLink), false);

  // 3. Default read-only mode + temporary unlock (enableProtyle): wysiwyg keeps custom-sy-readonly="true" & contenteditable="false",
  // while disabled: false and data-readonly="false"
  const unlockedEditableLink = createDomNode("span", { "data-type": "a", "data-href": "https://example.com/ok" });
  const unlockedEditableDiv = createDomNode("div", { contenteditable: "true", spellcheck: "false" }, [unlockedEditableLink]);
  const unlockedOuterBlock = createDomNode("div", { "data-node-id": "20260101000000-unl1" }, [unlockedEditableDiv]);
  const localLockedLink = createDomNode("span", { "data-type": "a", "data-href": "https://example.com/ro" });
  const localLockedDiv = createDomNode("div", { contenteditable: "false", spellcheck: "false" }, [localLockedLink]);
  const localLockedBlock = createDomNode(
    "div",
    { "data-node-id": "20260101000000-ro1", "custom-sy-readonly": "true" },
    [localLockedDiv],
  );
  const tempUnlockedWysiwyg = createDomNode(
    "div",
    {
      class: "protyle-wysiwyg",
      "data-readonly": "false",
      "custom-sy-readonly": "true",
      contenteditable: "false",
    },
    [unlockedOuterBlock, localLockedBlock],
  );
  const tempUnlockedProtyle = {
    disabled: false,
    element: createDomNode("div", { class: "protyle" }, [tempUnlockedWysiwyg]),
    wysiwyg: { element: tempUnlockedWysiwyg },
  };
  assert.equal(isProtyleReadOnly(tempUnlockedProtyle), false);
  assert.equal(isProtyleReadOnly(tempUnlockedProtyle, unlockedOuterBlock), false);
  assert.equal(isProtyleReadOnly(tempUnlockedProtyle, unlockedEditableLink), false);
  assert.equal(isProtyleReadOnly(tempUnlockedProtyle, localLockedBlock), true);
  assert.equal(isProtyleReadOnly(tempUnlockedProtyle, localLockedLink), true);

  // 4. Protected container exclusion: locked outer container containing only [contenteditable="false"][spellcheck] and .av__cursor[contenteditable="true"] inside .av
  const avCursor = createDomNode("div", { class: "av__cursor", contenteditable: "true" });
  const avContainer = createDomNode("div", { class: "av", "data-type": "NodeAttributeView" }, [avCursor]);
  const lockedChild = createDomNode("div", { contenteditable: "false", spellcheck: "false" });
  const lockedContainerBlock = createDomNode(
    "div",
    { "data-node-id": "20260101000000-avlock" },
    [lockedChild, avContainer],
  );
  mobileWysiwyg.appendChild(lockedContainerBlock);
  assert.equal(isProtyleReadOnly(mobileProtyle, lockedContainerBlock), true);

  // 5. Floating popover editor boundary isolation: inner editable block must not inherit outer locked wysiwyg
  const floatLink = createDomNode("span", { "data-type": "a", "data-href": "https://example.com/float" });
  const floatBlock = createDomNode("div", { "data-node-id": "20260101000000-flt" }, [
    createDomNode("div", { contenteditable: "true", spellcheck: "false" }, [floatLink]),
  ]);
  const floatWysiwyg = createDomNode(
    "div",
    { class: "protyle-wysiwyg", contenteditable: "false", "data-readonly": "false" },
    [floatBlock],
  );
  const outerLockedWysiwyg = createDomNode(
    "div",
    { class: "protyle-wysiwyg", "custom-sy-readonly": "true" },
    [createDomNode("div", { class: "protyle" }, [floatWysiwyg])],
  );
  assert.ok(outerLockedWysiwyg.contains(floatLink));
  const floatProtyle = {
    disabled: false,
    element: floatWysiwyg.parentNode,
    wysiwyg: { element: floatWysiwyg },
  };
  assert.equal(isProtyleReadOnly(floatProtyle, floatLink), false);
});

test("flushProtyleTransactions flushes direct, nested, and IProtyle getInstance runners", async () => {
  let count = 0;
  await flushProtyleTransactions({
    updateTransactionElement() {},
    async flushPendingTransactions() { count += 1; },
  });
  await flushProtyleTransactions({
    getInstance() {
      return { async flushPendingTransactions() { count += 10; } };
    },
  });
  await flushProtyleTransactions(null);
  assert.equal(count, 11);
});
