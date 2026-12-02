import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { MenuRegistry } from "../../../src/core/feedback/MenuRegistry.ts";
import { installMenuRouter } from "../../../src/core/feedback/MenuRouter.ts";
import { UiFeedback } from "../../../src/core/feedback/UiFeedback.ts";
import { featureConfigFile } from "../../../src/core/framework/FeatureRegistration.ts";
import { setFrontendResolver } from "../../../src/core/host/Platform.ts";
import { SettingsManager } from "../../../src/core/store/SettingsManager.ts";
import { ChildDocSorterFeature } from "../../../src/features/child-doc-sorter/ChildDocSorterFeature.ts";
import { formatManualOutcomeNotice } from "../../../src/features/child-doc-sorter/actions/outcomeNotice.ts";
import { classifyBlockMenuTarget } from "../../../src/features/child-doc-sorter/policy/menuGate.ts";
import {
  CHILD_DOC_SORTER_ID,
  childDocSorterSettingsCodec,
} from "../../../src/features/child-doc-sorter/policy/settings.ts";
import { resolveRuleDisplayStatuses } from "../../../src/features/child-doc-sorter/services/BlockMetaResolver.ts";
import { AutoSortRuleStore } from "../../../src/features/child-doc-sorter/store/AutoSortRuleStore.ts";

const BOX_1 = "20261201040000-box0001";
const BOX_2 = "20261201040000-box0002";
const DOC_1 = "20261201040000-doc0001";
const DOC_2 = "20261201040000-doc0002";
const EXT_OTHER_BOX = "20261201040000-extbox2";
const AV_BLK_1 = "20261201040000-avblk01";
const AV_BLK_2 = "20261201040000-avblk02";
const AV_ID_1 = "20261201040000-avid001";
const DELETED_BLK = "20261201040000-delblk1";
const LIST_BLK = "20261201040000-list001";

test("classifyBlockMenuTarget excludes query embeds and code blocks while gating plain paragraphs, containers, and AVs", () => {
  const makeEl = (dataType, nodeId, { hasRef = false, refInsideEmbed = false, avId = "" } = {}) => {
    const embedWrapper = {
      getAttribute: a => (a === "data-type" ? "NodeBlockQueryEmbed" : null),
      parentElement: null,
    };
    const refSpan = {
      getAttribute: a => (a === "data-type" ? "block-ref" : null),
      parentElement: refInsideEmbed ? embedWrapper : null,
    };
    const root = {
      getAttribute(attr) {
        if (attr === "data-type") return dataType;
        if (attr === "data-node-id") return nodeId;
        if (attr === "data-av-id") return avId || null;
        return null;
      },
      contains: () => true,
      querySelectorAll() {
        return hasRef ? [refSpan] : [];
      },
    };
    embedWrapper.parentElement = root;
    if (!refInsideEmbed) refSpan.parentElement = root;
    return root;
  };

  // Query embed block with previewed block-refs inside is excluded ("none")!
  assert.equal(
    classifyBlockMenuTarget([makeEl("NodeBlockQueryEmbed", "20261201040000-qembed1", { hasRef: true })], undefined, () => false).kind,
    "none",
  );

  // Superblock whose ONLY block-ref is inside a nested query embed has `hasActionableRefs === false`
  const superWithNestedEmbed = classifyBlockMenuTarget(
    [makeEl("NodeSuperBlock", "20261201040000-supemb1", { hasRef: true, refInsideEmbed: true })],
    undefined,
    () => false,
  );
  assert.equal(superWithNestedEmbed.kind, "single-block");
  assert.equal(superWithNestedEmbed.hasActionableRefs, false);

  // Plain paragraph without refs -> hidden ("none")
  assert.equal(
    classifyBlockMenuTarget([makeEl("NodeParagraph", "20261201040000-plainp1")], undefined, () => false).kind,
    "none",
  );

  // Empty AttributeView -> shown ("single-av")
  const av = classifyBlockMenuTarget([makeEl("NodeAttributeView", AV_BLK_1, { avId: AV_ID_1 })], undefined, () => false);
  assert.equal(av.kind, "single-av");
  assert.equal(av.avID, AV_ID_1);

  // Empty NodeCallout container -> shown ("single-block", `hasActionableRefs === false`) for pre-enabling auto rule
  const emptyCallout = classifyBlockMenuTarget([makeEl("NodeCallout", "20261201040000-calout1")], undefined, () => false);
  assert.equal(emptyCallout.kind, "single-block");
  assert.equal(emptyCallout.hasActionableRefs, false);

  // Virtualized NodeTable whose off-screen rows are unloaded from live DOM still enables Move & sort
  const virtualTable = {
    getAttribute(attr) {
      if (attr === "data-type") return "NodeTable";
      if (attr === "data-node-id") return "20261201040000-vtbl001";
      if (attr === "data-sy-table-virtual-id") return "v-1";
      return null;
    },
    querySelectorAll() { return []; },
    querySelector() { return null; },
  };
  const vtInspected = classifyBlockMenuTarget([virtualTable], undefined, () => false);
  assert.equal(vtInspected.kind, "single-block");
  assert.equal(vtInspected.hasActionableRefs, true);
});

test("resolveRuleDisplayStatuses distinguishes multiple bound child blocks in the same document and preserves parent path when child block is deleted", async () => {
  const rules = [
    { blockID: DOC_1, rootID: DOC_1, targetKind: "document", updatedAt: 1 },
    { blockID: AV_BLK_1, rootID: DOC_1, targetKind: "av", avID: AV_ID_1, updatedAt: 2 },
    { blockID: AV_BLK_2, rootID: DOC_1, targetKind: "av", avID: AV_ID_1, updatedAt: 3 },
    { blockID: DELETED_BLK, rootID: DOC_1, targetKind: "block", updatedAt: 4 },
  ];

  const kernel = {
    async post(url) {
      if (url === "/api/notebook/lsNotebooks") {
        return { code: 0, data: { notebooks: [{ id: BOX_1, name: "科研笔记", closed: false, encrypted: false }] }, msg: "" };
      }
      if (url === "/api/query/sql") {
        return {
          code: 0,
          data: [
            { id: DOC_1, root_id: DOC_1, box: BOX_1, path: `/${DOC_1}.sy`, hpath: "/论文索引", type: "d" },
            { id: AV_BLK_1, root_id: DOC_1, box: BOX_1, path: `/${DOC_1}.sy`, hpath: "/论文索引", name: "精读列表", type: "av" },
            { id: AV_BLK_2, root_id: DOC_1, box: BOX_1, path: `/${DOC_1}.sy`, hpath: "/论文索引", name: "待读队列", type: "av" },
            // Simulate SiYuan's ~0.3-1.8s async SQLite index lag where `DELETED_BLK` still lingers in SQLite!
            { id: DELETED_BLK, root_id: DOC_1, box: BOX_1, path: `/${DOC_1}.sy`, hpath: "/论文索引", content: "刚删除的列表", type: "l" },
          ],
          msg: "",
        };
      }
      if (url === "/api/block/checkBlocksExist") {
        return { code: 0, data: { [DELETED_BLK]: false }, msg: "" };
      }
      throw new Error(`Unexpected endpoint: ${url}`);
    },
  };

  const statuses = await resolveRuleDisplayStatuses(kernel, rules);
  assert.equal(statuses.get(DOC_1)?.displayPath, "科研笔记/论文索引");
  assert.equal(statuses.get(DOC_1)?.blockLabel, undefined);

  // Two database blocks in the same parent document have distinct `blockLabel`s!
  assert.equal(statuses.get(AV_BLK_1)?.displayPath, "科研笔记/论文索引");
  assert.match(statuses.get(AV_BLK_1)?.blockLabel ?? "", /精读列表/);
  assert.match(statuses.get(AV_BLK_2)?.blockLabel ?? "", /待读队列/);
  assert.notEqual(statuses.get(AV_BLK_1)?.blockLabel, statuses.get(AV_BLK_2)?.blockLabel);

  // Deleted child block still displays its parent document's readable path (`科研笔记/论文索引`) with `exists: false`!
  assert.equal(statuses.get(DELETED_BLK)?.exists, false);
  assert.equal(statuses.get(DELETED_BLK)?.unavailable, false);
  assert.equal(statuses.get(DELETED_BLK)?.displayPath, "科研笔记/论文索引");
});

test("resolveRuleDisplayStatuses marks rules in closed or locked-encrypted notebooks as unavailable rather than deleted", async () => {
  const CLOSED_BOX = "20261201020000-clsbox1";
  const LOCKED_ENC_BOX = "20261201020000-encbox1";
  const CLOSED_DOC = "20261201020000-clsdoc1";
  const LOCKED_BLK = "20261201020000-lckblk1";
  const LOCKED_DOC = "20261201020000-lckdoc1";

  const rules = [
    { blockID: CLOSED_DOC, rootID: CLOSED_DOC, notebookID: CLOSED_BOX, targetKind: "document", updatedAt: 1 },
    { blockID: LOCKED_BLK, rootID: LOCKED_DOC, notebookID: LOCKED_ENC_BOX, targetKind: "block", updatedAt: 2 },
    { blockID: DELETED_BLK, rootID: DOC_1, notebookID: BOX_1, targetKind: "document", updatedAt: 3 },
  ];

  const kernel = {
    async post(url) {
      if (url === "/api/notebook/lsNotebooks") {
        return {
          code: 0,
          data: {
            notebooks: [
              { id: BOX_1, name: "已打开库", closed: false, encrypted: false, unlocked: true },
              { id: CLOSED_BOX, name: "已关闭库", closed: true, encrypted: false, unlocked: true },
              { id: LOCKED_ENC_BOX, name: "未解锁加密库", closed: false, encrypted: true, unlocked: false },
            ],
          },
          msg: "",
        };
      }
      if (url === "/api/block/checkBlocksExist") {
        return {
          code: 0,
          data: { [CLOSED_DOC]: false, [LOCKED_BLK]: false, [LOCKED_DOC]: false, [DELETED_BLK]: false, [DOC_1]: false },
          msg: "",
        };
      }
      if (url === "/api/query/sql") return { code: 0, data: [], msg: "" };
      throw new Error(`Unexpected endpoint: ${url}`);
    },
  };

  const statuses = await resolveRuleDisplayStatuses(kernel, rules);
  assert.equal(statuses.get(CLOSED_DOC)?.exists, false);
  assert.equal(statuses.get(CLOSED_DOC)?.unavailable, true);
  assert.match(statuses.get(CLOSED_DOC)?.displayPath ?? "", /已关闭库/);

  assert.equal(statuses.get(LOCKED_BLK)?.exists, false);
  assert.equal(statuses.get(LOCKED_BLK)?.unavailable, true);
  assert.match(statuses.get(LOCKED_BLK)?.displayPath ?? "", /未解锁加密库/);

  // Rule in an open & unlocked notebook whose block is absent is genuinely missing (`unavailable: false`)
  assert.equal(statuses.get(DELETED_BLK)?.exists, false);
  assert.equal(statuses.get(DELETED_BLK)?.unavailable, false);
});

test("ChildDocSorterFeature renders all 4 menu locations, flushes Protyle before reading DOM, and emits accurate notices", async () => {
  setFrontendResolver(() => "desktop");
  try {
    const storageFiles = new Map();
    const notices = [];
    const callOrder = [];

    const plugin = {
      name: "siyuan-plugin-omnikit",
      i18n: JSON.parse(await readFile(new URL("../../../src/i18n/zh-CN.json", import.meta.url), "utf8")),
      eventBus: { on() {}, off() {} },
      async saveData(file, content) {
        storageFiles.set(file, typeof content === "string" ? content : JSON.stringify(content));
      },
    };
    const fetchFn = async (_url, init) => {
      const name = JSON.parse(init.body).path.split("/").pop();
      if (!storageFiles.has(name)) return { status: 202, ok: true, text: async () => JSON.stringify({ code: 404 }) };
      return { status: 200, ok: true, text: async () => storageFiles.get(name) };
    };

    const reg = {
      id: CHILD_DOC_SORTER_ID,
      titleKey: "feature.childDocSorter.title",
      descriptionKey: "feature.childDocSorter.description",
      defaultEnabled: true,
      file: featureConfigFile(CHILD_DOC_SORTER_ID),
      codec: childDocSorterSettingsCodec,
      create: () => null,
      settingsView: () => null,
    };
    const settings = new SettingsManager(plugin, [reg], fetchFn);
    await settings.load();

    const kernel = {
      async post(url, payload) {
        callOrder.push(url);
        if (url === "/api/sqlite/flushTransaction") return { code: 0, data: null, msg: "" };
        if (url === "/api/query/sql") {
          return {
            code: 0,
            data: [
              { id: DOC_1, root_id: DOC_1, box: BOX_1, path: `/${DOC_1}.sy`, type: "d" },
              { id: DOC_2, root_id: DOC_2, box: BOX_1, path: `/${DOC_2}.sy`, type: "d" },
              { id: EXT_OTHER_BOX, root_id: EXT_OTHER_BOX, box: BOX_2, path: `/${EXT_OTHER_BOX}.sy`, type: "d" },
            ],
            msg: "",
          };
        }
        if (url === "/api/block/getBlockDOMs") {
          const out = {};
          for (const id of payload.ids) {
            out[id] = `<div data-node-id="${id}"><span data-type="block-ref" data-id="${EXT_OTHER_BOX}">CrossBox</span></div>`;
          }
          return { code: 0, data: out, msg: "" };
        }
        if (url === "/api/filetree/listDocsByPath") {
          return { code: 0, data: { files: [], effectiveSortMode: 6 }, msg: "" };
        }
        throw new Error(`Unexpected endpoint: ${url}`);
      },
    };

    const ruleStore = new AutoSortRuleStore(plugin, { fetchFn });
    const openEditor = {
      protyle: { block: { rootID: DOC_1 } },
      updateTransactionElement() {},
      async flushPendingTransactions() {
        callOrder.push("protyle.flushPendingTransactions");
      },
    };

    const feature = new ChildDocSorterFeature(plugin, settings, {
      kernel,
      ruleStore,
      getOpenEditors: () => [openEditor],
    });
    assert.equal(feature.meta.minimumAppVersion, "3.8.4");

    const menus = new MenuRegistry(() => feature.enabled, err => { throw err; });
    const feedback = new UiFeedback(undefined, (msg, _t, type) => notices.push({ msg, type }));
    await feature.activate({
      plugin,
      settings,
      menus,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      feedback,
    });

    // 1. `doc-title` & `topbar` render submenu
    const titleItems = [];
    menus.render("doc-title", { addItem: i => titleItems.push(i) }, { location: "doc-title", rootID: DOC_1 });
    assert.equal(titleItems.length, 1);
    assert.equal(titleItems[0].submenu.length, 3);

    // Clicking "排序子文档" (`move === false`) flushes Protyle FIRST, then reports `noMatchingChildDocs`!
    callOrder.length = 0;
    notices.length = 0;
    titleItems[0].submenu[1].click();
    await new Promise(r => setTimeout(r, 30));
    assert.equal(callOrder[0], "protyle.flushPendingTransactions");
    assert.equal(callOrder[1], "/api/sqlite/flushTransaction");
    assert.match(notices[0]?.msg ?? "", /尚不是当前直接子文档/);

    // 2. Enabling `sameNotebookOnly: true` and clicking "移动引用文档为子文档并排序" reports `skippedCrossNotebook`!
    await settings.updateFeature(CHILD_DOC_SORTER_ID, draft => { draft.sameNotebookOnly = true; });
    notices.length = 0;
    titleItems[0].submenu[0].click();
    await new Promise(r => setTimeout(r, 30));
    assert.match(notices[0]?.msg ?? "", /已跳过 1 篇其他笔记本文档/);

    // 3. `doc-tree`: renders 3 items ONLY for single-doc selection (including active `boxDoc` root row);
    // rejects plain/closed notebooks, `notebooks`, `items`, and multi-doc (`docs` / 2+ IDs)!
    const nbItems = [];
    menus.render("doc-tree", { addItem: i => nbItems.push(i) }, { location: "doc-tree", selectedDocumentIDs: [DOC_1], detail: { type: "notebooks" } });
    assert.equal(nbItems.length, 0);

    const busMap = new Map();
    const disposeRouter = installMenuRouter(
      { eventBus: { on: (n, fn) => busMap.set(n, fn), off: n => busMap.delete(n) } },
      menus,
    );
    // Plain notebook root (`boxDocEnabled = false` renders `data-node-id=""`) -> hidden
    const plainRootItems = [];
    busMap.get("open-menu-doctree")({
      detail: {
        type: "notebook",
        elements: [{ getAttribute: k => (k === "data-type" ? "navigation-root" : k === "data-node-id" ? "" : null) }],
        items: [{ id: BOX_1, notebookId: BOX_1, path: "/" }],
        menu: { addItem: i => plainRootItems.push(i) },
      },
    });
    assert.equal(plainRootItems.length, 0);

    // Active `boxDoc` root row (`data-type="navigation-root"` + valid `data-node-id="${BOX_1}"`) -> shown!
    const boxDocTreeItems = [];
    busMap.get("open-menu-doctree")({
      detail: {
        type: "notebook",
        elements: [{ getAttribute: k => (k === "data-type" ? "navigation-root" : k === "data-node-id" ? BOX_1 : null) }],
        items: [{ id: BOX_1, notebookId: BOX_1, path: "/" }],
        menu: { addItem: i => boxDocTreeItems.push(i) },
      },
    });
    assert.equal(boxDocTreeItems.length, 1);
    assert.equal(boxDocTreeItems[0].submenu.length, 3);
    disposeRouter();

    const multiTreeItems = [];
    menus.render("doc-tree", { addItem: i => multiTreeItems.push(i) }, { location: "doc-tree", selectedDocumentIDs: [DOC_1, DOC_2], detail: { type: "docs" } });
    assert.equal(multiTreeItems.length, 0);

    const singleTreeItems = [];
    menus.render("doc-tree", { addItem: i => singleTreeItems.push(i) }, { location: "doc-tree", selectedDocumentIDs: [DOC_1], detail: { type: "doc" } });
    assert.equal(singleTreeItems.length, 1);
    assert.equal(singleTreeItems[0].submenu.length, 3);

    // 4. Parent + child co-binding notice: when both `DOC_1` and `LIST_BLK` are bound, unchecking `DOC_1` warns that 1 block rule remains!
    await ruleStore.upsert({ blockID: DOC_1, rootID: DOC_1, targetKind: "document" });
    await ruleStore.upsert({ blockID: LIST_BLK, rootID: DOC_1, targetKind: "block" });
    const reboundTitle = [];
    menus.render("doc-title", { addItem: i => reboundTitle.push(i) }, { location: "doc-title", rootID: DOC_1 });
    notices.length = 0;
    reboundTitle[0].submenu[2].click();
    await new Promise(r => setTimeout(r, 30));
    assert.match(notices[0]?.msg ?? "", /仍有 1 个块级自动绑定生效/);

    // 5. Verify Svelte components contain zero hardcoded hex/rgba colors
    for (const rel of [
      "../../../src/features/child-doc-sorter/ui/ChildDocSorterSettingsPanel.svelte",
      "../../../src/features/child-doc-sorter/ui/AutoSortRulesSection.svelte",
    ]) {
      const svelteSource = await readFile(new URL(rel, import.meta.url), "utf8");
      assert.doesNotMatch(svelteSource, /#[0-9a-fA-F]{3,8}\b|rgba?\s*\(/);
    }

    // 6. Mixed local + cross-notebook outcome notice explicitly mentions skipped cross-notebook count
    const mixedNotice = formatManualOutcomeNotice(
      (k, v) => {
        let s = plugin.i18n[k] ?? k;
        for (const [vk, vv] of Object.entries(v ?? {})) s = s.replaceAll(`\${${vk}}`, String(vv));
        return s;
      },
      {
        parentDocID: DOC_1,
        referencedDocCount: 2,
        movedCount: 1,
        affectedCount: 1,
        unaffectedCount: 0,
        skippedCrossNotebookCount: 1,
        sortChanged: true,
        customSortActive: true,
        sortModeSwitched: false,
      },
      { move: true },
    );
    assert.match(mixedNotice, /已移动 1 篇文档/);
    assert.match(mixedNotice, /已跳过 1 篇其他笔记本文档/);

    await feature.deactivate();
  } finally {
    setFrontendResolver(undefined);
  }
});
