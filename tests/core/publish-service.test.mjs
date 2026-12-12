import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import {
  isPublishService,
  setPublishResolver,
  setFrontendResolver,
  isFeatureEnvironmentSupported,
} from "../../src/core/host/Platform.ts";
import { BaseFeature } from "../../src/core/framework/BaseFeature.ts";
import { FeatureCatalog } from "../../src/core/framework/FeatureCatalog.ts";
import { FeatureManager } from "../../src/core/framework/FeatureManager.ts";
import { defineFeature, featureConfigFile } from "../../src/core/framework/FeatureRegistration.ts";
import { DEFAULT_USER_AGENT, SettingsManager } from "../../src/core/store/SettingsManager.ts";
import { UiFeedback } from "../../src/core/feedback/UiFeedback.ts";
import { filterSupportedDockViews, registerDock } from "../../src/ui/dock/registerDock.ts";

const noopLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

function createMockPlugin() {
  const writes = [];
  const storage = new Map();
  const plugin = {
    name: "siyuan-plugin-omnikit",
    writes,
    storage,
    loadDataCalls: 0,
    async loadData(name) {
      plugin.loadDataCalls += 1;
      return storage.get(name) ?? "";
    },
    async saveData(name, value) {
      writes.push(name);
      storage.set(name, structuredClone(value));
    },
  };
  return plugin;
}

function createFakeElement(tag) {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const node = {
    tagName: tag.toUpperCase(),
    className: "",
    textContent: "",
    type: "",
    style: { display: "" },
    children: [],
    classList: {
      add(...tokens) {
        for (const t of tokens) classes.add(t);
        node.className = [...classes].join(" ");
      },
      contains(token) {
        return classes.has(token) || node.className.split(/\s+/).includes(token);
      },
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    append(...items) {
      node.children.push(...items);
    },
    replaceChildren(...items) {
      node.children = [...items];
    },
    click() {
      for (const fn of listeners.get("click") ?? []) fn();
    },
  };
  return node;
}

beforeEach(() => {
  setFrontendResolver(undefined);
  setPublishResolver(undefined);
});

afterEach(() => {
  setFrontendResolver(undefined);
  setPublishResolver(undefined);
});

test("isPublishService resolves override, injected publishResolver, and window.siyuan.isPublish strictly", () => {
  const prevWin = globalThis.window;
  try {
    delete globalThis.window;
    assert.equal(isPublishService(), false);
    assert.equal(isPublishService(true), true);
    assert.equal(isPublishService(false), false);

    // Host global window.siyuan.isPublish detection
    globalThis.window = { siyuan: { isPublish: true } };
    assert.equal(isPublishService(), true);
    assert.equal(isPublishService(false), false, "explicit boolean override wins over window.siyuan.isPublish");

    globalThis.window = { siyuan: { isPublish: false } };
    assert.equal(isPublishService(), false);

    // Non-boolean truthy values must not trigger publish mode
    globalThis.window = { siyuan: { isPublish: "true" } };
    assert.equal(isPublishService(), false);

    // Injected publishResolver takes precedence over window.siyuan.isPublish
    globalThis.window = { siyuan: { isPublish: false } };
    setPublishResolver(() => true);
    assert.equal(isPublishService(), true);
    assert.equal(isPublishService(false), false);

    setPublishResolver(() => false);
    globalThis.window = { siyuan: { isPublish: true } };
    assert.equal(isPublishService(), false);

    // Resolver returning undefined or throwing falls back safely to window.siyuan.isPublish
    setPublishResolver(() => undefined);
    assert.equal(isPublishService(), true);

    setPublishResolver(() => {
      throw new Error("resolver boom");
    });
    assert.equal(isPublishService(), true);
  } finally {
    globalThis.window = prevWin;
  }
});

test("isFeatureEnvironmentSupported gates features by both frontends and allowInPublish", () => {
  // Workspace mode (isPublish = false): allowInPublish omitted/false/true all allowed if frontend matches
  assert.equal(isFeatureEnvironmentSupported({ frontends: ["all"] }, { currentFrontend: "browser-desktop", isPublish: false }), true);
  assert.equal(isFeatureEnvironmentSupported({ frontends: ["all"], allowInPublish: false }, { currentFrontend: "browser-desktop", isPublish: false }), true);
  assert.equal(isFeatureEnvironmentSupported({ frontends: ["desktop"] }, { currentFrontend: "mobile", isPublish: false }), false);

  // Publish Service mode (isPublish = true): blocked unless allowInPublish === true AND frontend matches
  assert.equal(isFeatureEnvironmentSupported({ frontends: ["all"] }, { currentFrontend: "browser-desktop", isPublish: true }), false);
  assert.equal(isFeatureEnvironmentSupported({ frontends: ["all"], allowInPublish: false }, { currentFrontend: "browser-desktop", isPublish: true }), false);
  assert.equal(isFeatureEnvironmentSupported({ frontends: ["all"], allowInPublish: true }, { currentFrontend: "browser-desktop", isPublish: true }), true);
  assert.equal(isFeatureEnvironmentSupported({ allowInPublish: true }, { currentFrontend: "browser-mobile", isPublish: true }), true);
  assert.equal(
    isFeatureEnvironmentSupported({ frontends: ["desktop"], allowInPublish: true }, { currentFrontend: "browser-mobile", isPublish: true }),
    false,
    "allowInPublish: true must still respect frontends restrictions",
  );

  // Uses ambient resolvers when options are omitted
  setFrontendResolver(() => "browser-desktop");
  setPublishResolver(() => true);
  assert.equal(isFeatureEnvironmentSupported({ frontends: ["browser-desktop"] }), false);
  assert.equal(isFeatureEnvironmentSupported({ frontends: ["browser-desktop"], allowInPublish: true }), true);
  assert.equal(isFeatureEnvironmentSupported({ frontends: ["mobile"], allowInPublish: true }), false);
});

test("BaseFeature, defineFeature, and FeatureManager block non-publish features in Publish Service while preserving synced preferences", async () => {
  setFrontendResolver(() => "browser-desktop");

  const p = createMockPlugin();
  // Simulate existing workspace omnikit-core.json where authorTool was enabled
  p.storage.set("omnikit-core.json", {
    schemaVersion: 1,
    general: { debugLog: false, userAgent: DEFAULT_USER_AGENT },
    featureStates: {
      authorTool: { enabled: true },
      visitorReader: { enabled: true },
    },
  });

  let authorActivations = 0;
  let visitorActivations = 0;

  class AuthorFeature extends BaseFeature {
    constructor() {
      super({
        id: "authorTool",
        title: "Author Tool",
        description: "",
        category: "document",
        icon: "",
        defaultEnabled: true,
        frontends: ["all"],
      });
    }
    onEnable() {
      authorActivations += 1;
    }
  }

  // Deliberately omit allowInPublish from super(...) to verify defineFeature propagation!
  class VisitorFeature extends BaseFeature {
    constructor() {
      super({
        id: "visitorReader",
        title: "Visitor Reader",
        description: "",
        category: "document",
        icon: "",
        defaultEnabled: true,
        frontends: ["all"],
      });
    }
    onEnable() {
      visitorActivations += 1;
    }
  }

  const authorReg = defineFeature({
    id: "authorTool",
    titleKey: "t.author",
    descriptionKey: "d.author",
    defaultEnabled: true,
    frontends: ["all"],
    file: featureConfigFile("authorTool"),
    codec: { defaults: () => ({ schemaVersion: 1 }), parse: x => x },
    create: () => new AuthorFeature(),
    settingsView: () => null,
  });

  const visitorReg = defineFeature({
    id: "visitorReader",
    titleKey: "t.visitor",
    descriptionKey: "d.visitor",
    defaultEnabled: true,
    frontends: ["all"],
    allowInPublish: true,
    file: featureConfigFile("visitorReader"),
    codec: { defaults: () => ({ schemaVersion: 1 }), parse: x => x },
    create: () => new VisitorFeature(),
    settingsView: () => null,
  });

  // Load workspace preferences first (not in publish mode) to verify cloud-synced preference preservation
  setPublishResolver(() => false);
  const settingsManager = new SettingsManager(p, [authorReg, visitorReg], async (_url, req) => {
    const { path } = JSON.parse(req.body);
    const name = path.split("/").pop();
    if (!p.storage.has(name)) {
      return new Response(JSON.stringify({ code: 404, msg: "not found" }), { status: 202 });
    }
    return new Response(JSON.stringify(p.storage.get(name)), { status: 200 });
  });
  await settingsManager.load();
  p.writes.length = 0;

  // Now enter Publish Service mode
  setPublishResolver(() => true);

  const authorFeature = authorReg.create(p, settingsManager);
  const visitorFeature = visitorReg.create(p, settingsManager);
  assert.equal(visitorFeature.meta.allowInPublish, true, "defineFeature must sync allowInPublish onto feature.meta");
  assert.equal(authorFeature.status, "unsupported");
  assert.equal(visitorFeature.status, "disabled");

  await assert.rejects(
    () => authorFeature.activate({ plugin: p, settings: settingsManager, menus: {}, logger: noopLogger, feedback: new UiFeedback(undefined, () => {}) }),
    /unsupported frontend or publish environment/,
  );

  const catalog = new FeatureCatalog();
  catalog.register(authorFeature);
  catalog.register(visitorFeature);

  const manager = new FeatureManager(catalog, {
    plugin: p,
    settings: settingsManager,
    menus: {},
    logger: noopLogger,
    feedback: new UiFeedback(undefined, () => {}),
  });

  await manager.initialize();
  assert.equal(authorActivations, 0, "non-publish feature must not activate in Publish Service");
  assert.equal(visitorActivations, 1, "allowInPublish: true feature must activate in Publish Service");
  assert.equal(manager.isRunning("authorTool"), false);
  assert.equal(manager.isRunning("visitorReader"), true);
  assert.deepEqual(
    manager.statuses().map(s => ({ id: s.id, status: s.status })),
    [
      { id: "authorTool", status: "unsupported" },
      { id: "visitorReader", status: "enabled" },
    ],
  );

  // Attempting setEnabled on unsupported publish feature returns false and never writes omnikit-core.json
  assert.equal(await manager.setEnabled("authorTool", true), false);
  assert.equal(await manager.setEnabled("authorTool", false), false);
  assert.deepEqual(p.writes, []);
  assert.equal(settingsManager.getFeatureEnabled("authorTool", false), true, "cloud-synced preference must remain intact");

  await manager.reconcileFromLoadedSettings();
  assert.equal(authorActivations, 0);
  assert.equal(settingsManager.getFeatureEnabled("authorTool", false), true);
});

test("SettingsManager.load and reloadAfterExternalChange make zero /api/file/getFile calls in Publish Service and serve clean defaults", async () => {
  setPublishResolver(() => true);

  const p = createMockPlugin();
  let fetchCalls = 0;
  const forbiddenFetch = async () => {
    fetchCalls += 1;
    // In real SiYuan Publish Service, /api/file/getFile on /data/storage/petal/... returns 202 + code: 403
    return new Response(JSON.stringify({ code: 403, msg: "forbidden in publish" }), { status: 202 });
  };

  const registrations = [
    {
      id: "visitorReader",
      file: "feature-visitor-reader-settings.json",
      defaultEnabled: true,
      allowInPublish: true,
      codec: {
        defaults: () => ({ schemaVersion: 1, theme: "clean" }),
        parse: raw => raw,
      },
    },
  ];

  const settings = new SettingsManager(p, registrations, forbiddenFetch);
  await settings.load();

  assert.equal(fetchCalls, 0, "SettingsManager.load() must issue zero /api/file/getFile requests in Publish Service");
  assert.equal(p.loadDataCalls, 0);
  assert.deepEqual(p.writes, []);
  assert.equal(settings.needsRecovery, false);
  assert.equal(settings.core.needsRecovery, false);
  assert.equal(settings.store("visitorReader").needsRecovery, false);
  assert.equal(settings.isPreferenceReliable("visitorReader"), true);
  assert.equal(settings.getUserAgent(), DEFAULT_USER_AGENT);
  assert.deepEqual(settings.getFeature("visitorReader"), { schemaVersion: 1, theme: "clean" });
  assert.equal(settings.getFeatureEnabled("visitorReader", true), true);

  const changed = await settings.reloadAfterExternalChange();
  assert.deepEqual(changed, []);
  assert.equal(fetchCalls, 0, "reloadAfterExternalChange() must issue zero /api/file/getFile requests in Publish Service");
});

test("registerDock omits openSettings button when openSettings is undefined and filters non-publish views", () => {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: tag => createFakeElement(tag),
  };

  try {
    setFrontendResolver(() => "browser-desktop");
    setPublishResolver(() => true);

    const candidateViews = [
      { id: "author-dock", title: "Author Dock", frontends: ["all"] },
      { id: "visitor-dock", title: "Visitor Dock", frontends: ["all"], allowInPublish: true },
      { id: "desktop-only-publish", title: "Desktop Publish", frontends: ["desktop"], allowInPublish: true },
    ];
    assert.deepEqual(
      filterSupportedDockViews(candidateViews).map(v => v.id),
      ["visitor-dock"],
    );

    // 1. Publish mode Dock (openSettings: undefined) -> no settings button rendered
    let publishDockDef;
    registerDock(
      { addDock(def) { publishDockDef = def; } },
      {
        type: "omnikit-dock",
        icon: "iconOmnikitMenu",
        title: "OmniKit",
        context: {},
        views: () => [],
        t: key => (key === "dock.openSettings" ? "打开设置" : key),
        openSettings: undefined,
      },
    );
    const publishRoot = createFakeElement("div");
    publishDockDef.init({ element: publishRoot });

    const publishButtons = publishRoot.children.filter(child => child.tagName === "BUTTON");
    assert.equal(publishButtons.length, 0, "Publish Dock must not append an 打开设置 button");
    assert.equal(
      publishRoot.children.some(child => child.textContent === "打开设置"),
      false,
    );

    // 2. Workspace mode Dock (openSettings provided) -> settings button rendered and clickable
    let opened = 0;
    let workspaceDockDef;
    registerDock(
      { addDock(def) { workspaceDockDef = def; } },
      {
        type: "omnikit-dock",
        icon: "iconOmnikitMenu",
        title: "OmniKit",
        context: {},
        views: () => [],
        t: key => (key === "dock.openSettings" ? "打开设置" : key),
        openSettings: () => { opened += 1; },
      },
    );
    const workspaceRoot = createFakeElement("div");
    workspaceDockDef.init({ element: workspaceRoot });
    const workspaceButtons = workspaceRoot.children.filter(child => child.tagName === "BUTTON");
    assert.equal(workspaceButtons.length, 1);
    assert.equal(workspaceButtons[0].textContent, "打开设置");
    workspaceButtons[0].click();
    assert.equal(opened, 1);
  } finally {
    globalThis.document = prevDoc;
  }
});

test("registerTopBar omits settings item and separator when openSettings is undefined and suppresses empty popup", async () => {
  const source = await readFile(new URL("../../src/ui/topbar/registerTopBar.ts", import.meta.url), "utf8");
  const platformUrl = new URL("../../src/core/host/Platform.ts", import.meta.url).href;
  const createdMenus = [];
  globalThis.__omnikitPublishTopBarMenus = createdMenus;
  const mockSiyuan = `
    class Menu {
      constructor(id) {
        this.id = id;
        this.items = [];
        this.separators = [];
        this.openCalls = [];
        this.fullscreenCalls = 0;
        this.closeCalls = 0;
        globalThis.__omnikitPublishTopBarMenus.push(this);
      }
      addItem(item) { this.items.push(item); return this; }
      addSeparator(options) {
        const sep = { options, removed: false, remove() { this.removed = true; } };
        this.separators.push(sep);
        return sep;
      }
      open(opts) { this.openCalls.push(opts); }
      fullscreen() { this.fullscreenCalls += 1; }
      close() { this.closeCalls += 1; }
    }
    const getActiveEditor = () => ({ protyle: { block: { rootID: "doc-publish-1" } } });
    const getAllModels = () => ({ editor: [] });
  `;
  const runnable = stripTypeScriptTypes(
    source
      .replace(/import\s*\{[^}]*\}\s*from\s*"siyuan";/, mockSiyuan)
      .replace(/import\s+type\s*\{[^}]*\}\s*from\s*"\.\.\/\.\.\/core\/feedback\/MenuRegistry\.ts";/, "")
      .replace(/from\s*"\.\.\/\.\.\/core\/host\/Platform\.ts"/, `from "${platformUrl}"`),
  );
  const { registerTopBar } = await import(`data:text/javascript,${encodeURIComponent(runnable)}`);

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = { querySelector: () => null };
  globalThis.window = { innerWidth: 1280 };

  try {
    setFrontendResolver(() => "browser-desktop");
    let topBarDef;
    let renderedCount = 0;
    registerTopBar(
      {
        addTopBar(def) {
          topBarDef = def;
          return { getBoundingClientRect: () => ({ right: 120, bottom: 32, width: 24 }) };
        },
      },
      {
        title: "OmniKit 设置",
        menus: {
          render: (_loc, menu) => {
            for (let i = 0; i < renderedCount; i++) {
              menu.addItem({ id: `publish-action-${i}`, label: `Action ${i}` });
            }
            return renderedCount;
          },
        },
        openSettings: undefined,
      },
    );

    // 0 items -> neither settings item nor separator added, and empty menu is NOT opened
    renderedCount = 0;
    topBarDef.callback();
    assert.equal(createdMenus.length, 1);
    assert.equal(createdMenus[0].items.length, 0);
    assert.equal(createdMenus[0].separators.length, 0);
    assert.equal(createdMenus[0].openCalls.length, 0);
    assert.equal(createdMenus[0].fullscreenCalls, 0);
    assert.equal(createdMenus[0].closeCalls, 1, "0-item menu must call menu.close() to clear stale #commonMenu data-name");

    // 1 publish feature item -> opens menu containing ONLY that feature item, zero settings items/separators
    renderedCount = 1;
    topBarDef.callback();
    assert.equal(createdMenus.length, 2);
    assert.deepEqual(createdMenus[1].items.map(i => i.id), ["publish-action-0"]);
    assert.equal(createdMenus[1].separators.length, 0);
    assert.equal(createdMenus[1].openCalls.length, 1);

    // Right-click contextMenu also omits settings item and separator
    const ctxItems = [];
    const ctxSeps = [];
    topBarDef.contextMenu({
      addItem: item => ctxItems.push(item),
      addSeparator: (index, id) => ctxSeps.push({ index, id }),
    });
    assert.deepEqual(ctxItems.map(i => i.id), ["publish-action-0"]);
    assert.equal(ctxSeps.length, 0);
  } finally {
    delete globalThis.__omnikitPublishTopBarMenus;
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test("plugin.json disabledInPublish matches registered feature set and OmniKitPlugin enforces publish isolation", async () => {
  const manifest = JSON.parse(await readFile(new URL("../../plugin.json", import.meta.url), "utf8"));
  assert.equal(typeof manifest.disabledInPublish, "boolean");

  const featuresDirUrl = new URL("../../src/features/", import.meta.url);
  const featureDirs = (await readdir(featuresDirUrl, { withFileTypes: true }))
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();
  assert.ok(featureDirs.length >= 5, "must dynamically discover all feature packages");
  const registrationSources = await Promise.all(
    featureDirs.map(dir => readFile(new URL(`../../src/features/${dir}/registration.ts`, import.meta.url), "utf8")),
  );
  const anyAllowsPublish = registrationSources.some(src => /allowInPublish\s*:\s*true/.test(src));
  assert.equal(anyAllowsPublish, false, "all 5 current workspace features have allowInPublish disabled");
  assert.equal(
    manifest.disabledInPublish,
    !anyAllowsPublish,
    "plugin.json disabledInPublish must mirror whether all registered features disable allowInPublish",
  );

  // Also test OmniKitPlugin runtime behavior in Publish Service under both 0-allowed and 1-allowed feature configurations
  const pluginSource = await readFile(new URL("../../src/core/OmniKitPlugin.ts", import.meta.url), "utf8");
  const catalogUrl = new URL("../../src/core/framework/FeatureCatalog.ts", import.meta.url).href;
  const managerUrl = new URL("../../src/core/framework/FeatureManager.ts", import.meta.url).href;
  const baseFeatureUrl = new URL("../../src/core/framework/BaseFeature.ts", import.meta.url).href;
  const regHelperUrl = new URL("../../src/core/framework/FeatureRegistration.ts", import.meta.url).href;
  const settingsUrl = new URL("../../src/core/store/SettingsManager.ts", import.meta.url).href;
  const menuRegUrl = new URL("../../src/core/feedback/MenuRegistry.ts", import.meta.url).href;
  const loggerUrl = new URL("../../src/core/host/Logger.ts", import.meta.url).href;
  const feedbackUrl = new URL("../../src/core/feedback/UiFeedback.ts", import.meta.url).href;
  const translateUrl = new URL("../../src/i18n/translate.ts", import.meta.url).href;
  const platformUrl = new URL("../../src/core/host/Platform.ts", import.meta.url).href;

  async function buildOmniKitPluginHarness(customRegistrationsExpr) {
    const stubbed = pluginSource
      .replace(
        /import\s*\{[^}]*\}\s*from\s*"siyuan";/,
        `
        class Plugin {
          constructor() {
            this.name = "siyuan-plugin-omnikit";
            this.i18n = { settings: "OmniKit 设置" };
            this.iconsAdded = 0;
            this.eventBus = { on() {}, off() {} };
          }
          addIcons() { this.iconsAdded += 1; }
        }
        const getFrontend = () => globalThis.__omnikitTestFrontend ?? "browser-desktop";
        const showMessage = () => {};
        `,
      )
      .replace("./framework/FeatureCatalog.ts", catalogUrl)
      .replace("./framework/FeatureManager.ts", managerUrl)
      .replace(/import\s+type\s*\{[^}]*\}\s*from\s*"\.\/framework\/FeatureContext\.ts";/, "")
      .replace(/import\s+type\s*\{[^}]*\}\s*from\s*"\.\/framework\/FeatureRegistration\.ts";/, "")
      .replace("./store/SettingsManager.ts", settingsUrl)
      .replace("./feedback/MenuRegistry.ts", menuRegUrl)
      .replace(
        /import\s*\{\s*installMenuRouter\s*\}\s*from\s*"\.\/feedback\/MenuRouter\.ts";/,
        `const installMenuRouter = () => { globalThis.__omnikitPublishHarness.menuRouters += 1; return () => {}; };`,
      )
      .replace("./host/Logger.ts", loggerUrl)
      .replace("./feedback/UiFeedback.ts", feedbackUrl)
      .replace(
        /import\s*\{\s*PluginStatusBar\s*\}\s*from\s*"\.\/feedback\/PluginStatusBar\.ts";/,
        `class PluginStatusBar { constructor() { globalThis.__omnikitPublishHarness.statusBarsCreated += 1; } mount() { globalThis.__omnikitPublishHarness.statusBarsMounted += 1; } dispose() {} }`,
      )
      .replace(/import\s*\{[^}]*\}\s*from\s*"\.\.\/features\/[^"]+";\n/g, "")
      .replace(
        /import\s*\{\s*createSettingsWindow\s*\}\s*from\s*"\.\.\/ui\/settings\/mountSettings\.ts";/,
        `const createSettingsWindow = () => { globalThis.__omnikitPublishHarness.settingsWindowsCreated += 1; return { open() { globalThis.__omnikitPublishHarness.settingsOpened += 1; }, close() {} }; };`,
      )
      .replace(
        /import\s*\{\s*registerTopBar\s*\}\s*from\s*"\.\.\/ui\/topbar\/registerTopBar\.ts";/,
        `const registerTopBar = (_p, opts) => { globalThis.__omnikitPublishHarness.topBars.push(opts); };`,
      )
      .replace(
        /import\s*\{\s*registerDock[^}]*\}\s*from\s*"\.\.\/ui\/dock\/registerDock\.ts";/,
        `const registerDock = (_p, opts) => { globalThis.__omnikitPublishHarness.docks.push(opts); return { refresh() {}, dispose() {} }; };`,
      )
      .replace(
        /import\s*\{\s*OMNIKIT_ICONS\s*\}\s*from\s*"\.\.\/ui\/icons\.ts";/,
        `const OMNIKIT_ICONS = "<svg></svg>";`,
      )
      .replace("../i18n/translate.ts", translateUrl)
      .replace("./host/Platform.ts", platformUrl)
      .replace(/import\s*"\.\.\/styles\/index\.scss";/, "")
      .replace(
        /const registrations[\s\S]*?];/,
        `import { BaseFeature } from "${baseFeatureUrl}";\nimport { defineFeature, featureConfigFile } from "${regHelperUrl}";\nconst registrations = ${customRegistrationsExpr};`,
      );

    const js = stripTypeScriptTypes(stubbed);
    return import(`data:text/javascript,${encodeURIComponent(js)}`);
  }

  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw new Error("fetch must not be called in Publish Service");
  };
  globalThis.document = {
    body: { classList: { contains: () => false } },
  };

  try {
    setPublishResolver(() => true);

    // Case A: All features have allowInPublish omitted/false -> total startup short-circuit
    globalThis.__omnikitPublishHarness = {
      menuRouters: 0,
      statusBarsCreated: 0,
      statusBarsMounted: 0,
      settingsWindowsCreated: 0,
      settingsOpened: 0,
      topBars: [],
      docks: [],
      enabledFeatures: [],
      reloads: 0,
    };
    const modNoPublish = await buildOmniKitPluginHarness(`[
      defineFeature({
        id: "workspaceOnly",
        titleKey: "t",
        descriptionKey: "d",
        defaultEnabled: true,
        file: featureConfigFile("workspaceOnly"),
        codec: { defaults: () => ({}), parse: x => x },
        create: () => new (class extends BaseFeature {
          constructor() { super({ id: "workspaceOnly", title: "W", description: "", category: "other", icon: "", defaultEnabled: true }); }
          onEnable() { globalThis.__omnikitPublishHarness.enabledFeatures.push("workspaceOnly"); }
        })(),
        settingsView: () => null,
        reloadData: async () => { globalThis.__omnikitPublishHarness.reloads += 1; },
      })
    ]`);
    const pluginA = new modNoPublish.OmniKitPlugin();
    await pluginA.onload();
    pluginA.onLayoutReady();
    pluginA.openSetting();
    await pluginA.onDataChanged();
    await Promise.resolve();

    assert.equal(pluginA.iconsAdded, 0, "short-circuit must skip addIcons");
    assert.equal(fetchCount, 0, "short-circuit must perform zero fetch calls");
    assert.equal(globalThis.__omnikitPublishHarness.menuRouters, 0);
    assert.equal(globalThis.__omnikitPublishHarness.statusBarsCreated, 0);
    assert.equal(globalThis.__omnikitPublishHarness.statusBarsMounted, 0);
    assert.equal(globalThis.__omnikitPublishHarness.settingsWindowsCreated, 0);
    assert.equal(globalThis.__omnikitPublishHarness.settingsOpened, 0);
    assert.equal(globalThis.__omnikitPublishHarness.topBars.length, 0);
    assert.equal(globalThis.__omnikitPublishHarness.docks.length, 0);
    assert.deepEqual(globalThis.__omnikitPublishHarness.enabledFeatures, []);
    assert.equal(globalThis.__omnikitPublishHarness.reloads, 0);
    await pluginA.onunload();

    // Case B: One feature has allowInPublish: true (without dockView) and one is workspace-only (with dockView)
    globalThis.__omnikitPublishHarness = {
      menuRouters: 0,
      statusBarsCreated: 0,
      statusBarsMounted: 0,
      settingsWindowsCreated: 0,
      settingsOpened: 0,
      topBars: [],
      docks: [],
      enabledFeatures: [],
      reloads: 0,
    };
    const modMixed = await buildOmniKitPluginHarness(`[
      defineFeature({
        id: "workspaceWithDock",
        titleKey: "t1",
        descriptionKey: "d1",
        defaultEnabled: true,
        file: featureConfigFile("workspaceWithDock"),
        codec: { defaults: () => ({}), parse: x => x },
        create: () => new (class extends BaseFeature {
          constructor() { super({ id: "workspaceWithDock", title: "W", description: "", category: "other", icon: "", defaultEnabled: true }); }
          onEnable() { globalThis.__omnikitPublishHarness.enabledFeatures.push("workspaceWithDock"); }
        })(),
        settingsView: () => null,
        dockView: () => null,
        reloadData: async () => { globalThis.__omnikitPublishHarness.reloads += 1; },
      }),
      defineFeature({
        id: "publishReader",
        titleKey: "t2",
        descriptionKey: "d2",
        defaultEnabled: true,
        allowInPublish: true,
        file: featureConfigFile("publishReader"),
        codec: { defaults: () => ({}), parse: x => x },
        create: () => new (class extends BaseFeature {
          constructor() { super({ id: "publishReader", title: "P", description: "", category: "other", icon: "", defaultEnabled: true }); }
          onEnable() { globalThis.__omnikitPublishHarness.enabledFeatures.push("publishReader"); }
        })(),
        settingsView: () => null,
        reloadData: async () => { globalThis.__omnikitPublishHarness.reloads += 1; },
      })
    ]`);
    const pluginB = new modMixed.OmniKitPlugin();
    await pluginB.onload();
    pluginB.onLayoutReady();
    pluginB.openSetting();
    await pluginB.onDataChanged();
    await Promise.resolve();

    assert.equal(pluginB.iconsAdded, 1);
    assert.equal(fetchCount, 0, "mixed publish mode must still perform zero /api/file/getFile calls");
    assert.deepEqual(globalThis.__omnikitPublishHarness.enabledFeatures, ["publishReader"]);
    assert.equal(globalThis.__omnikitPublishHarness.settingsWindowsCreated, 0, "settingsWindow must never be created in publish mode");
    assert.equal(globalThis.__omnikitPublishHarness.settingsOpened, 0, "openSetting() must be suppressed in publish mode");
    assert.equal(globalThis.__omnikitPublishHarness.statusBarsCreated, 0, "StatusBar must not be created in publish mode");
    assert.equal(globalThis.__omnikitPublishHarness.statusBarsMounted, 0);
    assert.equal(globalThis.__omnikitPublishHarness.menuRouters, 1);
    assert.equal(globalThis.__omnikitPublishHarness.docks.length, 0, "Dock must not mount when only non-publish features have dockView");
    assert.equal(globalThis.__omnikitPublishHarness.topBars.length, 1);
    assert.equal(globalThis.__omnikitPublishHarness.topBars[0].openSettings, undefined, "TopBar must suppress openSettings in publish mode");
    assert.equal(globalThis.__omnikitPublishHarness.reloads, 0, "onDataChanged must short-circuit in publish mode");
    await pluginB.onunload();

    // Case C: Frozen/sealed meta propagation + desktop-only publish feature on browser-mobile short-circuits without empty Dock/TopBar
    globalThis.__omnikitTestFrontend = "browser-mobile";
    globalThis.__omnikitPublishHarness = {
      menuRouters: 0,
      statusBarsCreated: 0,
      statusBarsMounted: 0,
      settingsWindowsCreated: 0,
      settingsOpened: 0,
      topBars: [],
      docks: [],
      enabledFeatures: [],
      reloads: 0,
    };
    const modDesktopOnlyPublish = await buildOmniKitPluginHarness(`[
      defineFeature({
        id: "desktopPublishDock",
        titleKey: "t3",
        descriptionKey: "d3",
        defaultEnabled: true,
        allowInPublish: true,
        frontends: ["desktop", "browser-desktop"],
        file: featureConfigFile("desktopPublishDock"),
        codec: { defaults: () => ({}), parse: x => x },
        create: () => new (class extends BaseFeature {
          constructor() { super(Object.freeze({ id: "desktopPublishDock", title: "DP", description: "", category: "other", icon: "", defaultEnabled: true, frontends: ["desktop", "browser-desktop"] })); }
          onEnable() { globalThis.__omnikitPublishHarness.enabledFeatures.push("desktopPublishDock"); }
        })(),
        settingsView: () => null,
        dockView: () => null,
      })
    ]`);
    const pluginC = new modDesktopOnlyPublish.OmniKitPlugin();
    await pluginC.onload();
    pluginC.onLayoutReady();
    await Promise.resolve();
    assert.equal(pluginC.iconsAdded, 0, "desktop-only publish feature on browser-mobile must short-circuit without mounting empty Dock/TopBar");
    assert.equal(globalThis.__omnikitPublishHarness.docks.length, 0);
    assert.equal(globalThis.__omnikitPublishHarness.topBars.length, 0);
    await pluginC.onunload();

    // And on browser-desktop, frozen meta still receives allowInPublish: true and activates cleanly
    globalThis.__omnikitTestFrontend = "browser-desktop";
    const pluginD = new modDesktopOnlyPublish.OmniKitPlugin();
    await pluginD.onload();
    assert.deepEqual(globalThis.__omnikitPublishHarness.enabledFeatures, ["desktopPublishDock"]);
    assert.equal(globalThis.__omnikitPublishHarness.docks.length, 1);
    await pluginD.onunload();
  } finally {
    delete globalThis.__omnikitTestFrontend;
    delete globalThis.__omnikitPublishHarness;
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
  }
});
