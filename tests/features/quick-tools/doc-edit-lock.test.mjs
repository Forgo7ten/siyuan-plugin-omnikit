import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { FeatureScope } from "../../../src/core/framework/FeatureScope.ts";
import { MenuRegistry } from "../../../src/core/feedback/MenuRegistry.ts";
import { UiFeedback } from "../../../src/core/feedback/UiFeedback.ts";
import { translate } from "../../../src/i18n/translate.ts";
import {
  defaultQuickToolsConfig,
  parseQuickToolsConfig,
  quickToolsSettingsCodec,
} from "../../../src/features/quick-tools/model/settings.ts";
import {
  CUSTOM_SY_READONLY,
  DocEditLockController,
  extractDocLockTargets,
  resolveMenuLockIntent,
} from "../../../src/features/quick-tools/tools/docEditLock.ts";

const zhCN = JSON.parse(await readFile(new URL("../../../src/i18n/zh-CN.json", import.meta.url), "utf8"));
const t = (key, values) => translate(zhCN, key, values);

function docId(index) {
  const suffix = String(index).padStart(7, "a");
  return `20260410120000-${suffix}`;
}

function makeMenuButtonDom(initialLabel, initialIcon) {
  const labelEl = { textContent: initialLabel };
  const useEl = {
    attrs: new Map([["xlink:href", `#${initialIcon}`]]),
    setAttribute(name, value) { this.attrs.set(name, value); },
  };
  const buttonEl = {
    isConnected: true,
    classes: new Set(),
    attrs: new Map([["disabled", "disabled"]]),
    children: [],
    classList: { add(name) { buttonEl.classes.add(name); } },
    setAttribute(name, value) { this.attrs.set(name, value); },
    removeAttribute(name) { this.attrs.delete(name); },
    querySelector(selector) {
      if (selector === ".b3-menu__label") return labelEl;
      if (selector === ".b3-menu__icon use") return useEl;
      if (selector === ".omnikit-menu-checkbox") {
        return this.children.find(child => child.className === "omnikit-menu-checkbox") ?? null;
      }
      return null;
    },
    appendChild(child) { this.children.push(child); },
  };
  return { buttonEl, labelEl, useEl };
}

test("quick-tools settings codec validates boolean docEditLockEnabled and provides defaults", () => {
  assert.deepEqual(quickToolsSettingsCodec.defaults(), { docEditLockEnabled: true });
  assert.deepEqual(parseQuickToolsConfig({}), { docEditLockEnabled: true });
  assert.deepEqual(parseQuickToolsConfig({ docEditLockEnabled: false }), { docEditLockEnabled: false });
  assert.throws(() => parseQuickToolsConfig(null), /expected an object/);
  assert.throws(() => parseQuickToolsConfig([]), /expected an object/);
  assert.throws(() => parseQuickToolsConfig({ docEditLockEnabled: "yes" }), /docEditLockEnabled must be a boolean/);
});

test("extractDocLockTargets deduplicates valid IDs and filters disabled, spec-too-new, and global readonly", () => {
  const id1 = docId(1);
  const id2 = docId(2);
  const id3 = docId(3);
  const id4 = docId(4);

  const elements = [
    { getAttribute: name => (name === "data-node-id" ? id1 : null) },
    { getAttribute: name => (name === "data-node-id" ? id2 : name === "aria-disabled" ? "true" : null) },
    { getAttribute: name => (name === "data-node-id" ? id3 : name === "data-spec-too-new" ? "true" : null) },
    { getAttribute: name => (name === "data-node-id" ? id4 : null) },
  ];

  const extracted = extractDocLockTargets(
    {
      location: "doc-tree",
      selectedDocumentIDs: [id1, "not-a-valid-id", id2, id3, id4, id1],
      detail: { elements },
    },
    { siyuan: { config: { readonly: false } } },
  );
  assert.deepEqual(extracted, [id1, id4]);

  const blockedByReadonly = extractDocLockTargets(
    {
      location: "doc-tree",
      selectedDocumentIDs: [id1],
    },
    { siyuan: { config: { readonly: true } } },
  );
  assert.deepEqual(blockedByReadonly, []);
});

test("resolveMenuLockIntent requires ALL selected documents locked before showing unlock", () => {
  const tenDocs = Array.from({ length: 10 }, (_, idx) => docId(idx + 1));

  // 9 locked + 1 unlocked -> "lock"
  const nineLocked = Object.fromEntries(
    tenDocs.map((id, idx) => [id, idx < 9 ? { [CUSTOM_SY_READONLY]: "true" } : {}]),
  );
  assert.equal(resolveMenuLockIntent(tenDocs, nineLocked), "lock");

  // 9 locked + 1 explicitly "false" -> "lock"
  const oneFalse = Object.fromEntries(
    tenDocs.map((id, idx) => [id, { [CUSTOM_SY_READONLY]: idx < 9 ? "true" : "false" }]),
  );
  assert.equal(resolveMenuLockIntent(tenDocs, oneFalse), "lock");

  // All 10 locked -> "unlock"
  const allTenLocked = Object.fromEntries(
    tenDocs.map(id => [id, { [CUSTOM_SY_READONLY]: "true" }]),
  );
  assert.equal(resolveMenuLockIntent(tenDocs, allTenLocked), "unlock");
});

test("menu rendering hydrates checkbox, icon, and label for mixed vs all-locked 10-document selections", async () => {
  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement: tag => ({
      tagName: tag.toUpperCase(),
      className: "",
      attrs: new Map(),
      setAttribute(name, value) { this.attrs.set(name, value); },
    }),
  };

  try {
    const tenDocs = Array.from({ length: 10 }, (_, idx) => docId(idx + 1));
    const storeState = new Map(
      tenDocs.map((id, idx) => [id, idx < 9 ? { [CUSTOM_SY_READONLY]: "true" } : {}]),
    );
    const toasts = [];
    const scope = new FeatureScope();
    const feedback = new UiFeedback(scope, (msg, timeout, type) => {
      toasts.push({ msg, timeout, type });
    });
    let settings = defaultQuickToolsConfig();

    const calls = [];
    const kernel = {
      async post(endpoint, payload) {
        calls.push({ endpoint, payload });
        if (endpoint === "/api/attr/batchGetBlockAttrs") {
          return {
            code: 0,
            msg: "",
            data: Object.fromEntries(payload.ids.map(id => [id, { ...(storeState.get(id) ?? {}) }])),
          };
        }
        if (endpoint === "/api/attr/batchSetBlockAttrs") {
          for (const entry of payload.blockAttrs) {
            const current = { ...(storeState.get(entry.id) ?? {}) };
            for (const [k, v] of Object.entries(entry.attrs)) {
              if (v === "" || v === null) delete current[k];
              else current[k] = v;
            }
            storeState.set(entry.id, current);
          }
          return { code: 0, msg: "", data: null };
        }
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      },
    };

    const controller = new DocEditLockController({
      kernel,
      getScope: () => scope,
      getFeedback: () => feedback,
      getSettings: () => settings,
      t,
      isHostReadonly: () => false,
    });

    const registry = new MenuRegistry(() => true, error => { throw error; });
    registry.contribute(scope, "quick-tools", "doc-tree", "doc-edit-lock", ctx =>
      controller.buildMenuItems(ctx),
    );

    // 1. Open menu with 9 locked + 1 unlocked -> hydrates to "[OmniKit] 锁定编辑", #iconLock, unchecked
    const firstMenu = [];
    registry.render("doc-tree", { addItem: item => firstMenu.push(item) }, {
      location: "doc-tree",
      selectedDocumentIDs: tenDocs,
      selectedDocumentCount: 10,
    });
    assert.equal(firstMenu.length, 1);
    const dom1 = makeMenuButtonDom(firstMenu[0].label, firstMenu[0].icon);
    firstMenu[0].bind(dom1.buttonEl);
    await new Promise(resolve => setTimeout(resolve, 0));

    assert.equal(dom1.labelEl.textContent, "[OmniKit] 锁定编辑");
    assert.equal(dom1.useEl.attrs.get("xlink:href"), "#iconLock");
    assert.equal(dom1.buttonEl.attrs.get("aria-checked"), "false");
    assert.equal(dom1.buttonEl.attrs.has("disabled"), false);

    // Click to lock -> writes only the 1 unlocked document, verifies all 10, emits batch toast
    firstMenu[0].click();
    await new Promise(resolve => setTimeout(resolve, 0));

    const setCall1 = calls.find(c => c.endpoint === "/api/attr/batchSetBlockAttrs");
    assert.ok(setCall1);
    assert.deepEqual(setCall1.payload, {
      blockAttrs: [{ id: tenDocs[9], attrs: { [CUSTOM_SY_READONLY]: "true" } }],
    });
    assert.equal(toasts.at(-1)?.msg, "[OmniKit] 已锁定 10 篇文档");
    assert.equal(toasts.at(-1)?.type, "info");

    // 2. Open menu again when all 10 are now locked -> hydrates to "[OmniKit] 解锁编辑", #iconUnlock, checked
    calls.length = 0;
    const secondMenu = [];
    registry.render("doc-tree", { addItem: item => secondMenu.push(item) }, {
      location: "doc-tree",
      selectedDocumentIDs: tenDocs,
      selectedDocumentCount: 10,
    });
    const dom2 = makeMenuButtonDom(secondMenu[0].label, secondMenu[0].icon);
    secondMenu[0].bind(dom2.buttonEl);
    await new Promise(resolve => setTimeout(resolve, 0));

    assert.equal(dom2.labelEl.textContent, "[OmniKit] 解锁编辑");
    assert.equal(dom2.useEl.attrs.get("xlink:href"), "#iconUnlock");
    assert.equal(dom2.buttonEl.attrs.get("aria-checked"), "true");
    assert.equal(dom2.buttonEl.attrs.has("disabled"), false);

    // Click to unlock -> clears custom-sy-readonly ("") on all 10, verifies all 10 unlocked
    secondMenu[0].click();
    await new Promise(resolve => setTimeout(resolve, 0));

    const setCall2 = calls.find(c => c.endpoint === "/api/attr/batchSetBlockAttrs");
    assert.ok(setCall2);
    assert.equal(setCall2.payload.blockAttrs.length, 10);
    assert.ok(setCall2.payload.blockAttrs.every(item => item.attrs[CUSTOM_SY_READONLY] === ""));
    assert.ok(tenDocs.every(id => storeState.get(id)?.[CUSTOM_SY_READONLY] === undefined));
    assert.equal(toasts.at(-1)?.msg, "[OmniKit] 已解锁 10 篇文档");

    // 3. Disabling sub-toggle hides menu item immediately
    settings = { docEditLockEnabled: false };
    const disabledMenu = [];
    registry.render("doc-tree", { addItem: item => disabledMenu.push(item) }, {
      location: "doc-tree",
      selectedDocumentIDs: tenDocs,
      selectedDocumentCount: 10,
    });
    assert.equal(disabledMenu.length, 0);
  } finally {
    globalThis.document = prevDocument;
  }
});

test("execute handles single doc, idempotent no-op, missing doc, unknown write outcome, and verification mismatch", async () => {
  const idA = docId(101);
  const idB = docId(102);
  const scope = new FeatureScope();
  const toasts = [];
  const feedback = new UiFeedback(scope, (msg, timeout, type) => {
    toasts.push({ msg, timeout, type });
  });

  // Case 1: Single document lock & single document already locked no-op
  let singleAttrs = { [idA]: {} };
  let writeCalls = 0;
  const controllerSingle = new DocEditLockController({
    kernel: {
      async post(endpoint, payload) {
        if (endpoint === "/api/attr/batchGetBlockAttrs") return { code: 0, msg: "", data: structuredClone(singleAttrs) };
        if (endpoint === "/api/attr/batchSetBlockAttrs") {
          writeCalls++;
          for (const item of payload.blockAttrs) {
            singleAttrs[item.id] = { ...singleAttrs[item.id], ...item.attrs };
          }
          return { code: 0, msg: "", data: null };
        }
        throw new Error(endpoint);
      },
    },
    getScope: () => scope,
    getFeedback: () => feedback,
    getSettings: defaultQuickToolsConfig,
    t,
    isHostReadonly: () => false,
  });

  await controllerSingle.execute([idA], "lock");
  assert.equal(writeCalls, 1);
  assert.equal(toasts.at(-1)?.msg, "[OmniKit] 已锁定文档编辑");

  await controllerSingle.execute([idA], "lock");
  assert.equal(writeCalls, 1, "should not write when already locked");
  assert.equal(toasts.at(-1)?.msg, "[OmniKit] 文档已处于锁定状态");

  // Case 2: Missing document in pre-read aborts before writing
  let missingWriteAttempted = false;
  const controllerMissing = new DocEditLockController({
    kernel: {
      async post(endpoint) {
        if (endpoint === "/api/attr/batchGetBlockAttrs") return { code: 0, msg: "", data: { [idA]: {} } };
        missingWriteAttempted = true;
        return { code: 0, msg: "", data: null };
      },
    },
    getScope: () => scope,
    getFeedback: () => feedback,
    getSettings: defaultQuickToolsConfig,
    t,
    isHostReadonly: () => false,
  });

  await controllerMissing.execute([idA, idB], "lock");
  assert.equal(missingWriteAttempted, false);
  assert.equal(toasts.at(-1)?.type, "error");
  assert.match(toasts.at(-1)?.msg ?? "", /部分所选文档不存在或所属笔记本已关闭/);

  // Case 3: Unknown kernel write outcome reports warning/error without retrying
  let unknownWrites = 0;
  const controllerUnknown = new DocEditLockController({
    kernel: {
      async post(endpoint) {
        if (endpoint === "/api/attr/batchGetBlockAttrs") return { code: 0, msg: "", data: { [idA]: {} } };
        unknownWrites++;
        throw Object.assign(new Error("timeout"), { outcome: "unknown" });
      },
    },
    getScope: () => scope,
    getFeedback: () => feedback,
    getSettings: defaultQuickToolsConfig,
    t,
    isHostReadonly: () => false,
  });

  await controllerUnknown.execute([idA], "lock");
  assert.equal(unknownWrites, 1);
  assert.equal(toasts.at(-1)?.type, "error");
  assert.equal(toasts.at(-1)?.msg, "[OmniKit] 已提交请求，但内核响应未知，请核对所选文档状态");

  // Case 4: Post-write verification detects incomplete effect
  let readRound = 0;
  const controllerIncomplete = new DocEditLockController({
    kernel: {
      async post(endpoint) {
        if (endpoint === "/api/attr/batchGetBlockAttrs") {
          readRound++;
          if (readRound === 1) return { code: 0, msg: "", data: { [idA]: {}, [idB]: {} } };
          // Only idA took effect; idB stayed unlocked
          return { code: 0, msg: "", data: { [idA]: { [CUSTOM_SY_READONLY]: "true" }, [idB]: {} } };
        }
        return { code: 0, msg: "", data: null };
      },
    },
    getScope: () => scope,
    getFeedback: () => feedback,
    getSettings: defaultQuickToolsConfig,
    t,
    isHostReadonly: () => false,
  });

  await controllerIncomplete.execute([idA, idB], "lock");
  assert.equal(toasts.at(-1)?.type, "error");
  assert.equal(toasts.at(-1)?.msg, "[OmniKit] 锁定核验未完全通过：共 2 篇，已生效 1 篇，未生效 1 篇");
});
