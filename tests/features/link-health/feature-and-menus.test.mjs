import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MenuRegistry } from "../../../src/core/feedback/MenuRegistry.ts";
import { UiFeedback } from "../../../src/core/feedback/UiFeedback.ts";
import { Logger } from "../../../src/core/host/Logger.ts";
import { setFrontendResolver, setPublishResolver } from "../../../src/core/host/Platform.ts";
import { JsonStore } from "../../../src/core/store/JsonStore.ts";
import { featureConfigFile } from "../../../src/core/framework/FeatureRegistration.ts";
import { LINK_HEALTH_FRONTENDS, LinkHealthFeature } from "../../../src/features/link-health/LinkHealthFeature.ts";
import { linkHealthSettingsCodec } from "../../../src/features/link-health/model/settings.ts";
import { linkHealthCoordinatorFor } from "../../../src/features/link-health/services/LinkHealthCoordinator.ts";

const zhCN = JSON.parse(await readFile(new URL("../../../src/i18n/zh-CN.json", import.meta.url), "utf8"));
const DOC_1 = "20260410120000-doc0001";
const DOC_2 = "20260410120000-doc0002";

function createFakeHostMenu() {
  const items = [];
  return {
    items,
    addItem(item) {
      items.push(item);
      return {};
    },
    addSeparator() {
      return {};
    },
  };
}

test("link-health registration and menus trigger coordinator scan and programmatic Dock activation", async () => {
  assert.equal(LinkHealthFeature.ID, "link-health");
  assert.equal(featureConfigFile(LinkHealthFeature.ID), "feature-link-health-settings.json");
  assert.deepEqual(LINK_HEALTH_FRONTENDS, ["all"]);

  setFrontendResolver(() => "desktop");
  setPublishResolver(() => false);

  const mockPlugin = {
    name: "siyuan-plugin-omnikit",
    i18n: zhCN,
    saveData: async () => ({ code: 0, msg: "", data: null }),
  };
  const store = new JsonStore(
    mockPlugin,
    "feature-link-health-settings.json",
    linkHealthSettingsCodec,
    async () => new Response(JSON.stringify({ code: 404 }), { status: 202 }),
  );
  await store.load();

  const settings = {
    store(id) {
      assert.equal(id, "link-health");
      return store;
    },
  };

  const activatedViews = [];
  const menus = new MenuRegistry(() => true, () => {}, Logger.shared);
  const feedback = new UiFeedback(undefined, () => {});
  const feature = new LinkHealthFeature(mockPlugin, settings);

  try {
    await feature.activate({
      plugin: mockPlugin,
      settings,
      menus,
      logger: Logger.shared,
      feedback,
      activateDockView: viewId => activatedViews.push(viewId),
    });
    assert.equal(feature.status, "enabled");

    const coordinator = linkHealthCoordinatorFor(mockPlugin);

    // 1. Topbar menu uses defaultScope ("workspace") and activates link-health Dock tab
    const topMenu = createFakeHostMenu();
    menus.render("topbar", topMenu, { location: "topbar", rootID: DOC_1 });
    assert.equal(topMenu.items.length, 1);
    assert.equal(topMenu.items[0].label, "检查失效引用");
    await topMenu.items[0].click();
    assert.deepEqual(activatedViews, ["link-health"]);
    const topTrigger = coordinator.consumePendingTrigger(0);
    assert.deepEqual(topTrigger?.request, { scope: "workspace", rootID: undefined });

    // 2. Doc-title menu locks scope to "document" with target rootID
    const titleMenu = createFakeHostMenu();
    menus.render("doc-title", titleMenu, { location: "doc-title", rootID: DOC_1 });
    assert.equal(titleMenu.items.length, 1);
    assert.equal(titleMenu.items[0].label, "[OmniKit] 检查当前文档失效引用");
    await titleMenu.items[0].click();
    assert.equal(activatedViews.length, 2);
    const docTrigger = coordinator.consumePendingTrigger(topTrigger.requestId);
    assert.deepEqual(docTrigger?.request, { scope: "document", rootID: DOC_1 });

    // 3. Doc-tree menu renders for single doc selection, skips multi-doc selection
    const singleTreeMenu = createFakeHostMenu();
    menus.render("doc-tree", singleTreeMenu, {
      location: "doc-tree",
      selectedDocumentIDs: [DOC_2],
    });
    assert.equal(singleTreeMenu.items.length, 1);

    const multiTreeMenu = createFakeHostMenu();
    menus.render("doc-tree", multiTreeMenu, {
      location: "doc-tree",
      selectedDocumentIDs: [DOC_1, DOC_2],
    });
    assert.equal(multiTreeMenu.items.length, 0);

    await feature.deactivate();

    // Publish mode marks link-health unsupported
    setPublishResolver(() => true);
    const pubFeature = new LinkHealthFeature(mockPlugin, settings);
    assert.equal(pubFeature.status, "unsupported");
  } finally {
    setFrontendResolver(undefined);
    setPublishResolver(undefined);
  }
});

test("link-health opens and reuses fallback Dialog when activateDockView returns false (desktop-window) and disposes with scope", async () => {
  setFrontendResolver(() => "desktop-window");
  setPublishResolver(() => false);

  const mockPlugin = {
    name: "siyuan-plugin-omnikit",
    i18n: zhCN,
    saveData: async () => ({ code: 0, msg: "", data: null }),
  };
  const store = new JsonStore(
    mockPlugin,
    "feature-link-health-settings.json",
    linkHealthSettingsCodec,
    async () => new Response(JSON.stringify({ code: 404 }), { status: 202 }),
  );
  await store.load();
  const settings = { store: () => store };

  let openCount = 0;
  let closeCount = 0;
  let closeActiveDialog;
  const menus = new MenuRegistry(() => true, () => {}, Logger.shared);
  const feedback = new UiFeedback(undefined, () => {});
  const feature = new LinkHealthFeature(mockPlugin, settings, {
    openFallbackDialog(scope, options) {
      openCount += 1;
      let closed = false;
      let release = () => {};
      const close = () => {
        if (closed) return;
        closed = true;
        release();
        closeCount += 1;
        options.onClose();
      };
      release = scope.own(close);
      closeActiveDialog = close;
      return { close };
    },
  });

  try {
    await feature.activate({
      plugin: mockPlugin,
      settings,
      menus,
      logger: Logger.shared,
      feedback,
      activateDockView: () => false,
    });

    const topMenu = createFakeHostMenu();
    menus.render("topbar", topMenu, { location: "topbar", rootID: DOC_1 });

    // First click in desktop-window opens fallback dialog
    await topMenu.items[0].click();
    assert.equal(openCount, 1);

    // Second click while open reuses the existing dialog
    await topMenu.items[0].click();
    assert.equal(openCount, 1);

    // Simulate user closing dialog -> next click opens a new dialog
    closeActiveDialog();
    assert.equal(closeCount, 1);
    await topMenu.items[0].click();
    assert.equal(openCount, 2);

    // Deactivating feature disposes the second open dialog via FeatureScope
    await feature.deactivate();
    assert.equal(closeCount, 2);
  } finally {
    setFrontendResolver(undefined);
    setPublishResolver(undefined);
  }
});
