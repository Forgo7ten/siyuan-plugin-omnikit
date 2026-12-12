import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { FeatureScope } from "../../../src/core/framework/FeatureScope.ts";
import { defaultImageFeatureConfig, parseImageConfig } from "../../../src/features/image-compressor/policy/parseImageConfig.ts";

const read = path => readFile(new URL(path, import.meta.url), "utf8");

test("image context menu exposes only quick and custom compression actions", async () => {
  const menu = await read("../../../src/features/image-compressor/actions/menuContributions.ts");
  assert.match(menu, /id: "compress-image-quick"/);
  assert.match(menu, /id: "compress-image-custom"/);
  assert.match(menu, /label:\s*deps\.t\("menu\.compressImageQuick"\)/);
  assert.match(menu, /label:\s*deps\.t\("menu\.compressImageCustom"\)/);
  assert.doesNotMatch(menu, /compress-image-from-file|compressFromFile|pickImage/);
  assert.doesNotMatch(menu, /`\[OmniKit\] \$\{value\}`/);
});

test("quick compression targets one occurrence and uses manual quick mode", async () => {
  const action = await read("../../../src/features/image-compressor/actions/SingleImageAction.ts");
  assert.match(action, /resolveSelectedOccurrence\(menuDetail, editor, services, signal\)/);
  assert.match(action, /services\.compressOccurrence\(target, services\.config\(\), signal, \{\s*replace: true,\s*mode: "manual-quick"/);
  assert.match(action, /services\.references\.commitOccurrence\(target, localPath, signal\)/);
});

test("manual compression previews in memory, hides EXIF UI controls, and saves through savePreview (D09)", async () => {
  const action = await read("../../../src/features/image-compressor/actions/SingleImageAction.ts");
  const ui = await read("../../../src/features/image-compressor/ui/ImageTaskUI.ts");
  const dialog = await read("../../../src/features/image-compressor/ui/ImageCompressionDialog.svelte");
  const settingsPanel = await read("../../../src/features/image-compressor/ui/ImageSettingsPanel.svelte");

  assert.match(action, /services\.encoder\.encode\([\s\S]*?"manual-dialog"\)/);
  assert.match(action, /services\.savePreview\(localizedTarget, preview\.file, signal, replace, metrics\)/);
  assert.match(action, /previewOriginal = original/);
  const customAction = action.slice(action.indexOf("export async function compressSelectedImageCustom"), action.indexOf("export async function localizeRemoteOccurrence"));
  const opening = customAction.slice(0, customAction.indexOf("save: async"));
  assert.doesNotMatch(opening, /assets\.upload|records\.upsert|references\.commitOccurrence|savePreview/);
  assert.match(customAction, /onClose = \(\) => \{\s*signal\.removeEventListener\("abort", relayAbort\);\s*previewAbort\.abort/);
  assert.match(ui, /manualCompression\(options\)/);
  assert.doesNotMatch(ui, /pickImage/);
  assert.match(dialog, /let replaceCurrent = \$state\(false\)/);
  assert.match(dialog, /let scalePercent = \$state\(100\)/);
  assert.match(dialog, /let smartEnabled = \$state\(false\)/);
  assert.match(dialog, /image\.dialog\.smartMode/);
  assert.match(dialog, /image\.dialog\.scale/);
  assert.match(dialog, /image\.dialog\.scaleHelp/);
  assert.match(dialog, /image\.dialog\.invalidScale/);
  assert.match(dialog, /preview\.unreachable/);
  assert.match(dialog, /image\.dialog\.unreachableWarning/);
  assert.match(dialog, /formatCompressionRatio\(preview\.originalBytes, preview\.compressedBytes\)/);
  assert.match(dialog, /min="10"[\s\S]*?max="100"[\s\S]*?step="1"/);
  assert.doesNotMatch(dialog, /manualMaxEdge|image\.dialog\.maxEdge/);
  assert.match(dialog, /disabled=\{busy \|\| Boolean\(preview && preview\.compressedBytes > preview\.originalBytes && !allowLarger\)\}/);
  assert.match(dialog, /URL\.createObjectURL\(encoded\.file\)/);
  assert.match(dialog, /URL\.revokeObjectURL\(previewURL\)/);
  assert.doesNotMatch(dialog, /window\.confirm|>\s*取消\s*</);

  const zh = JSON.parse(await read("../../../src/i18n/zh-CN.json"));
  const en = JSON.parse(await read("../../../src/i18n/en.json"));
  assert.equal(zh["image.dialog.save"], "压缩");
  assert.equal(en["image.dialog.save"], "Compress");
  assert.equal(zh["image.dialog.replaceCurrent"], "压缩后替换当前图片");
  assert.equal(en["image.dialog.replaceCurrent"], "Replace this image after compression");
  assert.equal(zh["image.dialog.scale"], "长宽缩放");
  assert.equal(en["image.dialog.scale"], "Dimensions scale");
  assert.equal(zh["image.dialog.scaleHelp"], "按百分比等比缩放图片宽高（10%–100%）。");
  assert.equal(en["image.dialog.scaleHelp"], "Proportionally scale image width and height (10%–100%).");
  assert.equal(zh["image.dialog.invalidScale"], "长宽缩放比例需为 10% 到 100% 之间的整数。");
  assert.equal(en["image.dialog.invalidScale"], "Dimensions scale must be an integer between 10% and 100%.");
  assert.equal("image.dialog.maxEdge" in zh, false);
  assert.equal("image.dialog.maxEdge" in en, false);
  assert.equal("image.dialog.maxEdgeHelp" in zh, false);
  assert.equal("image.dialog.maxEdgeHelp" in en, false);

  // Settings panel capability gating, mobile perf hint, and mutually exclusive quality vs similarity slider
  assert.match(settingsPanel, /probeSmartCompressionSupport/);
  assert.match(settingsPanel, /disabled=\{!smartSupport\?\.supported\}/);
  assert.match(settingsPanel, /settings\.smartUnsupported\.\$\{smartSupport\.reason\}/);
  assert.match(settingsPanel, /settings\.smartMobilePerfHint/);
  assert.match(settingsPanel, /\{#if \(smartSupport \? smartSupport\.supported : true\) && draft\.compression\.smartEnabled\}[\s\S]*?\{:else\}[\s\S]*?settings\.initialQuality/);

  // D09: No visible EXIF UI controls in either dialog or settings panel; schema preserves default false
  assert.doesNotMatch(dialog, /image\.dialog\.preserveExif/);
  assert.doesNotMatch(settingsPanel, /settings\.preserveExif|settings\.metadata/);
  assert.equal(defaultImageFeatureConfig().metadata.preserveExif, false);
  assert.throws(() => parseImageConfig({ ...defaultImageFeatureConfig(), metadata: { preserveExif: true } }));
});

test("compressSelectedImageCustom wires smart compression defaults, smartOptions overrides, and unreachable preview flag", async () => {
  const { compressSelectedImageCustom } = await import("../../../src/features/image-compressor/actions/SingleImageAction.ts");
  const { setSmartSupportResolverForTest } = await import("../../../src/features/image-compressor/services/image.ts");

  const rootID = "20240101000000-abcdefg";
  const notebook = "20240101000000-hijklmn";
  const blockID = "20240101000000-opqrstu";
  const assetPath = "assets/chart.png";
  const dom = `<div data-node-id="${blockID}"><img src="${assetPath}"></div>`;

  const priorDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      innerHTML: "",
      content: {
        children: [{
          getAttribute: attr => attr === "data-node-id" ? blockID : null,
          querySelector: () => null,
          querySelectorAll: () => [{
            hasAttribute: attr => attr === "src",
            getAttribute: attr => attr === "src" ? assetPath : null,
          }],
        }],
      },
    }),
  };

  const scope = new FeatureScope();
  try {
    const imgElement = {
      matches: () => true,
      closest: sel => sel === "[data-node-id]"
        ? { getAttribute: attr => attr === "data-node-id" ? blockID : null, querySelectorAll: () => [imgElement] }
        : null,
      hasAttribute: attr => attr === "src",
      getAttribute: attr => attr === "src" ? assetPath : null,
    };

    const seenConfigs = [];
    let dialogOpts;
    const cfg = defaultImageFeatureConfig();
    cfg.compression.smartEnabled = true;
    cfg.compression.targetSimilarity = 0.992;

    setSmartSupportResolverForTest(() => ({ supported: true }));

    await compressSelectedImageCustom(
      { element: imgElement },
      { plugin: { i18n: {} }, logger: { warn() {}, debug() {} } },
      scope,
      { rootID, notebook },
      {
        origin: "https://siyuan.test",
        userAgent: () => "OmniKit/Test",
        config: () => cfg,
        kernel: { post: async () => ({ code: 0, data: { id: blockID, dom } }) },
        reader: {
          read: async () => ({
            blob: new Blob([new Uint8Array(64)], { type: "image/png" }),
            name: "chart.png",
          }),
        },
        encoder: {
          encode: async (_blob, _name, tunedConfig) => {
            seenConfigs.push(tunedConfig);
            return {
              kind: "encoded",
              value: {
                file: new File(["webp"], "chart.webp", { type: "image/webp" }),
                originalBytes: 64,
                outputBytes: 32,
                width: 100,
                height: 80,
                quality: tunedConfig.compression.smartEnabled ? 1.0 : tunedConfig.compression.initialQuality,
                similarity: tunedConfig.compression.smartEnabled ? 0.975 : undefined,
                targetSimilarity: tunedConfig.compression.smartEnabled ? tunedConfig.compression.targetSimilarity : undefined,
                unreachable: tunedConfig.compression.smartEnabled ? true : undefined,
              },
            };
          },
        },
        ui: {
          manualCompression: opts => { dialogOpts = opts; },
          notify() {},
          copyablePath() {},
        },
      },
    );

    assert.equal(dialogOpts.defaults.smartSupported, true);
    assert.equal(dialogOpts.defaults.smartEnabled, true);
    assert.equal(dialogOpts.defaults.targetSimilarity, 0.992);
    assert.equal("manualMaxEdge" in dialogOpts.defaults, false);

    // Smart preview propagates unreachable: true, scalePercent, and retains underlying config.compression.manualMaxEdge ceiling
    const smartPreview = await dialogOpts.previewEncode(0.8, 50, { smartEnabled: true, targetSimilarity: 0.995 });
    assert.equal(smartPreview.unreachable, true);
    assert.equal(seenConfigs[0].compression.smartEnabled, true);
    assert.equal(seenConfigs[0].compression.targetSimilarity, 0.995);
    assert.equal(seenConfigs[0].compression.manualScalePercent, 50);
    assert.equal(seenConfigs[0].compression.manualMaxEdge, 4096);

    // Toggling smart search off in dialog overrides global smartEnabled=true
    const fixedPreview = await dialogOpts.previewEncode(0.65, 80, { smartEnabled: false, targetSimilarity: 0.995 });
    assert.equal(fixedPreview.unreachable, undefined);
    assert.equal(seenConfigs[1].compression.smartEnabled, false);
    assert.equal(seenConfigs[1].compression.initialQuality, 0.65);
    assert.equal(seenConfigs[1].compression.manualScalePercent, 80);

    // Unsupported host disables smart defaults while keeping config untouched
    setSmartSupportResolverForTest(() => ({ supported: false, reason: "webp-encode-unsupported" }));
    await compressSelectedImageCustom(
      { element: imgElement },
      { plugin: { i18n: {} }, logger: { warn() {}, debug() {} } },
      scope,
      { rootID, notebook },
      {
        origin: "https://siyuan.test",
        userAgent: () => "OmniKit/Test",
        config: () => cfg,
        kernel: { post: async () => ({ code: 0, data: { id: blockID, dom } }) },
        reader: { read: async () => ({ blob: new Blob(["x"]), name: "chart.png" }) },
        encoder: { encode: async () => ({ kind: "skipped", reason: "unused" }) },
        ui: { manualCompression: opts => { dialogOpts = opts; }, notify() {}, copyablePath() {} },
      },
    );
    assert.equal(dialogOpts.defaults.smartSupported, false);
    assert.equal(dialogOpts.defaults.smartEnabled, false);
    assert.equal(cfg.compression.smartEnabled, true, "stored config boolean must remain untouched");
  } finally {
    setSmartSupportResolverForTest(undefined);
    scope.dispose();
    globalThis.document = priorDoc;
  }
});

test("savePreview with replace: false generates asset and record with zero updateBlock calls for local assets", async () => {
  const { savePreview } = await import("../../../src/features/image-compressor/services/ImageProcessingServices.ts");
  let updateBlockCalls = 0;
  let recordUpsertCalls = 0;
  const webpFile = new File(["dummy-webp"], "output.webp", { type: "image/webp" });
  const mockServices = {
    origin: "https://siyuan.test",
    config: () => ({ compression: { maxInputBytes: 10 * 1024 * 1024 } }),
    assets: {
      upload: async () => "assets/output.webp",
    },
    recordsReady: Promise.resolve(),
    records: {
      upsert: async () => { recordUpsertCalls++; },
      markOperation: async () => {},
    },
    references: {
      commitOccurrence: async () => {
        updateBlockCalls++;
        return "replaced";
      },
    },
    ui: {
      copyablePath: () => {},
    },
  };

  const target = {
    rootID: "20240101000000-abcdefg",
    notebook: "20240101000000-hijklmn",
    blockID: "20240101000000-opqrstu",
    imageOrdinal: 0,
    oldPath: "assets/original.png",
  };

  const result = await savePreview(
    mockServices,
    target,
    webpFile,
    new AbortController().signal,
    false, // replace: false
  );

  assert.equal(result.status, "saved");
  assert.equal(result.reference, "not-requested");
  assert.equal(result.path, "assets/output.webp");
  assert.equal(recordUpsertCalls, 1);
  assert.equal(updateBlockCalls, 0);
});

test("D02: remote image in compressSelectedImageCustom with replace=false localizes single occurrence, recaptures fresh block DOM, and keeps local original", async () => {
  const { compressSelectedImageCustom } = await import("../../../src/features/image-compressor/actions/SingleImageAction.ts");

  const rootID = "20240101000000-abcdefg";
  const notebook = "20240101000000-hijklmn";
  const blockID = "20240101000000-opqrstu";
  const remoteURL = "https://example.com/test.png";
  const remoteDOM = `<div data-node-id="${blockID}"><img src="${remoteURL}"></div>`;
  const localizedDOM = `<div data-node-id="${blockID}"><img src="assets/test.png"></div>`;

  let currentDOM = remoteDOM;
  const commitCalls = [];
  const upserts = [];
  const markOps = [];
  const copyPrompts = [];
  let dialogOptions;

  const priorDoc = globalThis.document;
  const makeNode = (domStr) => {
    const srcMatch = /src="([^"]+)"/.exec(domStr);
    const img = {
      hasAttribute: attr => attr === "src",
      getAttribute: attr => attr === "src" ? srcMatch?.[1] ?? null : null,
      closest: () => null,
    };
    const block = {
      getAttribute: attr => attr === "data-node-id" ? blockID : null,
      querySelector: () => null,
      querySelectorAll: sel => sel === "img" ? [img] : [],
    };
    return { img, block };
  };
  globalThis.document = {
    createElement: () => {
      let html = "";
      return {
        content: {
          get children() { return [makeNode(html).block]; },
        },
        set innerHTML(v) { html = v; },
      };
    },
  };

  const scope = new FeatureScope();
  try {
    const imgElement = {
      matches: () => true,
      closest: sel => sel === "[data-node-id]"
        ? { getAttribute: attr => attr === "data-node-id" ? blockID : null, querySelectorAll: () => [imgElement] }
        : null,
      hasAttribute: attr => attr === "src",
      getAttribute: attr => attr === "src" ? remoteURL : null,
    };

    const mockServices = {
      origin: "https://siyuan.test",
      userAgent: () => "OmniKit/Test",
      config: () => defaultImageFeatureConfig(),
      kernel: {
        post: async (url) => {
          if (url === "/api/block/getBlockDOM") {
            return { code: 0, data: { id: blockID, dom: currentDOM } };
          }
          throw new Error(`Unexpected ${url}`);
        },
      },
      reader: {
        read: async () => ({
          blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: "image/png" }),
          name: "test.png",
        }),
      },
      encoder: {
        encode: async () => ({
          kind: "encoded",
          value: {
            file: new File(["webp"], "test.webp", { type: "image/webp" }),
            originalBytes: 8,
            outputBytes: 4,
            width: 10,
            height: 10,
          },
        }),
      },
      assets: {
        upload: async (file) => file.name.endsWith(".webp") ? "assets/output.webp" : `assets/${file.name}`,
      },
      recordsReady: Promise.resolve(),
      records: {
        upsert: async (orig, comp) => { upserts.push({ orig, comp }); },
        markOperation: async (orig, comp, status) => { markOps.push({ orig, comp, status }); },
      },
      references: {
        commitOccurrence: async (target, newPath) => {
          commitCalls.push({ blockID: target.blockID, oldPath: target.oldPath, newPath });
          currentDOM = localizedDOM;
          return "replaced";
        },
      },
      ui: {
        manualCompression: (opts) => { dialogOptions = opts; },
        copyablePath: (path, key) => { copyPrompts.push({ path, key }); },
        notify: () => {},
      },
    };
    mockServices.savePreview = async (target, encodedFile, signal, replace) => {
      const { savePreview } = await import("../../../src/features/image-compressor/services/ImageProcessingServices.ts");
      return savePreview(mockServices, target, encodedFile, signal, replace);
    };

    await compressSelectedImageCustom(
      { element: imgElement },
      { plugin: { i18n: {} }, logger: { warn() {} } },
      scope,
      { rootID, notebook },
      mockServices,
    );

    const preview = await dialogOptions.previewEncode(0.8, 100);
    assert.equal(commitCalls.length, 0);

    // Save with replace = false: MUST still localize remote image to assets/test.png,
    // re-read blockDOM (captured as localizedDOM), and save WebP record without replacing with WebP!
    await dialogOptions.save(preview, false);
    assert.equal(commitCalls.length, 1);
    assert.equal(commitCalls[0].oldPath, remoteURL);
    assert.equal(commitCalls[0].newPath, "assets/test.png");
    assert.equal(currentDOM, localizedDOM);
    assert.deepEqual(upserts, [
      { orig: remoteURL, comp: "assets/test.png" },
      { orig: "assets/test.png", comp: "assets/output.webp" },
    ]);
    assert.deepEqual(markOps, [
      { orig: remoteURL, comp: "assets/test.png", status: "replaced" },
    ]);
    assert.deepEqual(copyPrompts, [{ path: "assets/output.webp", key: "image.dialog.savedOnly" }]);
  } finally {
    scope.dispose();
    globalThis.document = priorDoc;
  }
});

test("compressSelectedImageQuick localizes remote URL through record persistence gate before compression", async () => {
  const { compressSelectedImageQuick } = await import("../../../src/features/image-compressor/actions/SingleImageAction.ts");
  const { compressOccurrence } = await import("../../../src/features/image-compressor/services/ImageProcessingServices.ts");

  const rootID = "20240101000000-abcdefg";
  const notebook = "20240101000000-hijklmn";
  const blockID = "20240101000000-opqrstu";
  const remoteURL = "https://example.com/quick.png";
  let currentDOM = `<div data-node-id="${blockID}"><img src="${remoteURL}"></div>`;
  const upserts = [];
  const markOps = [];
  const commitCalls = [];

  const priorDoc = globalThis.document;
  globalThis.document = {
    createElement: () => {
      let html = "";
      return {
        set innerHTML(v) { html = v; },
        get content() {
          const src = /src="([^"]+)"/.exec(html)?.[1] ?? null;
          const img = { hasAttribute: a => a === "src", getAttribute: a => a === "src" ? src : null, closest: () => null };
          const block = { getAttribute: a => a === "data-node-id" ? blockID : null, querySelector: () => null, querySelectorAll: s => s === "img" ? [img] : [] };
          return { children: [block] };
        },
      };
    },
  };

  const scope = new FeatureScope();
  try {
    const imgElement = {
      matches: () => true,
      closest: sel => sel === "[data-node-id]" ? { getAttribute: a => a === "data-node-id" ? blockID : null, querySelectorAll: () => [imgElement] } : null,
      hasAttribute: a => a === "src",
      getAttribute: a => a === "src" ? remoteURL : null,
    };
    const mockServices = {
      origin: "https://siyuan.test",
      userAgent: () => "OmniKit/Test",
      config: () => defaultImageFeatureConfig(),
      kernel: {
        post: async () => ({ code: 0, data: { id: blockID, dom: currentDOM } }),
      },
      reader: {
        read: async () => ({
          blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: "image/png" }),
          name: "quick.png",
        }),
      },
      encoder: {
        encode: async () => ({
          kind: "encoded",
          value: { file: new File(["webp"], "quick.webp", { type: "image/webp" }), width: 10, height: 10 },
        }),
      },
      assets: {
        upload: async file => file.name.endsWith(".webp") ? "assets/quick.webp" : "assets/quick.png",
      },
      recordsReady: Promise.resolve(),
      records: {
        upsert: async (orig, comp) => { upserts.push({ orig, comp }); },
        markOperation: async (orig, comp, status) => { markOps.push({ orig, comp, status }); },
      },
      references: {
        commitOccurrence: async (_target, newPath) => {
          commitCalls.push(newPath);
          currentDOM = `<div data-node-id="${blockID}"><img src="${newPath}"></div>`;
          return "replaced";
        },
      },
      ui: { copyablePath() {}, notify() {} },
    };
    mockServices.compressOccurrence = (t, cfg, sig, opts) => compressOccurrence(mockServices, t, cfg, sig, opts);

    const outcome = await compressSelectedImageQuick(
      { element: imgElement },
      { plugin: { i18n: {} }, logger: { warn() {}, debug() {} } },
      scope,
      { rootID, notebook },
      mockServices,
    );
    assert.equal(outcome?.key, "image.single.quickSuccess");
    assert.deepEqual(upserts, [
      { orig: remoteURL, comp: "assets/quick.png" },
      { orig: "assets/quick.png", comp: "assets/quick.webp" },
    ]);
    assert.deepEqual(markOps, [
      { orig: remoteURL, comp: "assets/quick.png", status: "replaced" },
      { orig: "assets/quick.png", comp: "assets/quick.webp", status: "replaced" },
    ]);
    assert.deepEqual(commitCalls, ["assets/quick.png", "assets/quick.webp"]);
  } finally {
    scope.dispose();
    globalThis.document = priorDoc;
  }
});

test("D02 + P1-3: remote localization unknown aborts WebP replacement and compressSelectedImageQuick reports image.single.unknown", async () => {
  const {
    compressSelectedImageCustom,
    compressSelectedImageQuick,
  } = await import("../../../src/features/image-compressor/actions/SingleImageAction.ts");

  const rootID = "20240101000000-abcdefg";
  const notebook = "20240101000000-hijklmn";
  const blockID = "20240101000000-opqrstu";
  const dom = `<div data-node-id="${blockID}"><img src="https://example.com/u.png"></div>`;

  const priorDoc = globalThis.document;
  const img = {
    hasAttribute: attr => attr === "src",
    getAttribute: attr => attr === "src" ? "https://example.com/u.png" : null,
    closest: () => null,
  };
  const block = {
    getAttribute: attr => attr === "data-node-id" ? blockID : null,
    querySelector: () => null,
    querySelectorAll: sel => sel === "img" ? [img] : [],
  };
  globalThis.document = {
    createElement: () => ({ content: { children: [block] }, set innerHTML(_) {} }),
  };

  const scope = new FeatureScope();
  try {
    const imgElement = {
      matches: () => true,
      closest: sel => sel === "[data-node-id]"
        ? { getAttribute: attr => attr === "data-node-id" ? blockID : null, querySelectorAll: () => [imgElement] }
        : null,
      hasAttribute: attr => attr === "src",
      getAttribute: attr => attr === "src" ? "https://example.com/u.png" : null,
    };

    let webpSaved = false;
    const copyPrompts = [];
    let dialogOptions;
    const mockServices = {
      origin: "https://siyuan.test",
      userAgent: () => "OmniKit/Test",
      config: () => defaultImageFeatureConfig(),
      kernel: {
        post: async () => ({ code: 0, data: { id: blockID, dom } }),
      },
      reader: {
        read: async () => ({
          blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: "image/png" }),
          name: "u.png",
        }),
      },
      encoder: {
        encode: async () => ({
          kind: "encoded",
          value: { file: new File(["webp"], "u.webp", { type: "image/webp" }), originalBytes: 8, outputBytes: 4, width: 10, height: 10 },
        }),
      },
      assets: { upload: async () => "assets/u.png" },
      recordsReady: Promise.resolve(),
      records: { upsert: async () => {}, markOperation: async () => {} },
      references: { commitOccurrence: async () => "unknown" },
      compressOccurrence: async () => ({ status: "saved", path: "assets/u.webp", reference: "unknown" }),
      savePreview: async () => { webpSaved = true; return { status: "saved", path: "assets/u.webp", reference: "replaced" }; },
      ui: {
        manualCompression: (opts) => { dialogOptions = opts; },
        copyablePath: (path, key) => { copyPrompts.push({ path, key }); },
        notify: () => {},
      },
    };

    await compressSelectedImageCustom(
      { element: imgElement },
      { plugin: { i18n: {} }, logger: { warn() {} } },
      scope,
      { rootID, notebook },
      mockServices,
    );
    const preview = await dialogOptions.previewEncode(0.8, 100);
    await dialogOptions.save(preview, true);
    assert.equal(webpSaved, false);
    assert.deepEqual(copyPrompts, [{ path: "assets/u.png", key: "image.single.unknown" }]);

    // Quick mode on local asset returning reference === "unknown"
    const localImg = {
      matches: () => true,
      closest: sel => sel === "[data-node-id]"
        ? { getAttribute: attr => attr === "data-node-id" ? blockID : null, querySelectorAll: () => [localImg] }
        : null,
      hasAttribute: attr => attr === "src",
      getAttribute: attr => attr === "src" ? "assets/local.png" : null,
    };
    img.getAttribute = attr => attr === "src" ? "assets/local.png" : null;
    const quickOutcome = await compressSelectedImageQuick(
      { element: localImg },
      { plugin: { i18n: {} }, logger: { warn() {} } },
      scope,
      { rootID, notebook },
      mockServices,
    );
    assert.deepEqual(quickOutcome, { kind: "notify", key: "image.single.unknown" });

    // I-07: rejected localization / commitOccurrence reports image.single.failed
    mockServices.references.commitOccurrence = async () => "failed";
    const remoteImg = {
      matches: () => true,
      closest: sel => sel === "[data-node-id]"
        ? { getAttribute: attr => attr === "data-node-id" ? blockID : null, querySelectorAll: () => [remoteImg] }
        : null,
      hasAttribute: attr => attr === "src",
      getAttribute: attr => attr === "src" ? "https://example.com/u.png" : null,
    };
    img.getAttribute = attr => attr === "src" ? "https://example.com/u.png" : null;
    const failedOutcome = await compressSelectedImageQuick(
      { element: remoteImg },
      { plugin: { i18n: {} }, logger: { warn() {} } },
      scope,
      { rootID, notebook },
      mockServices,
    );
    assert.deepEqual(failedOutcome, { kind: "notify", key: "image.single.failed", type: "error" });
  } finally {
    scope.dispose();
    globalThis.document = priorDoc;
  }
});

test("SingleImageAction rejects local file:// sources as image.single.unmappable in quick and custom modes", async () => {
  const {
    compressSelectedImageCustom,
    compressSelectedImageQuick,
  } = await import("../../../src/features/image-compressor/actions/SingleImageAction.ts");

  const rootID = "20240101000000-abcdefg";
  const notebook = "20240101000000-hijklmn";
  const blockID = "20240101000000-opqrstu";
  const fileURL = "file:///tmp/local.png";
  const dom = `<div data-node-id="${blockID}"><img src="${fileURL}"></div>`;

  const priorDoc = globalThis.document;
  const img = {
    hasAttribute: attr => attr === "src",
    getAttribute: attr => attr === "src" ? fileURL : null,
    closest: () => null,
  };
  const block = {
    getAttribute: attr => attr === "data-node-id" ? blockID : null,
    querySelector: () => null,
    querySelectorAll: sel => sel === "img" ? [img] : [],
  };
  globalThis.document = {
    createElement: () => ({ content: { children: [block] }, set innerHTML(_) {} }),
  };

  const scope = new FeatureScope();
  try {
    const imgElement = {
      matches: () => true,
      closest: sel => sel === "[data-node-id]"
        ? { getAttribute: attr => attr === "data-node-id" ? blockID : null, querySelectorAll: () => [imgElement] }
        : null,
      hasAttribute: attr => attr === "src",
      getAttribute: attr => attr === "src" ? fileURL : null,
    };
    let touchedDownstream = false;
    const mockServices = {
      origin: "https://siyuan.test",
      config: () => defaultImageFeatureConfig(),
      kernel: { post: async () => ({ code: 0, data: { id: blockID, dom } }) },
      reader: { read: async () => { touchedDownstream = true; throw new Error("must not read"); } },
      compressOccurrence: async () => { touchedDownstream = true; return { status: "skipped" }; },
      ui: { manualCompression: () => { touchedDownstream = true; } },
    };

    const quickOutcome = await compressSelectedImageQuick(
      { element: imgElement },
      { plugin: { i18n: {} }, logger: { warn() {}, debug() {} } },
      scope,
      { rootID, notebook },
      mockServices,
    );
    assert.deepEqual(quickOutcome, { kind: "notify", key: "image.single.unmappable", type: "error" });

    const customOutcome = await compressSelectedImageCustom(
      { element: imgElement },
      { plugin: { i18n: {} }, logger: { warn() {}, debug() {} } },
      scope,
      { rootID, notebook },
      mockServices,
    );
    assert.deepEqual(customOutcome, { kind: "notify", key: "image.single.unmappable", type: "error" });
    assert.equal(touchedDownstream, false);
  } finally {
    scope.dispose();
    globalThis.document = priorDoc;
  }
});

test("D-BUG-05: SingleImageAction and ImageController propagate error notification level on invalidTarget, unmappable, and failed", async () => {
  const { ImageController } = await import("../../../src/features/image-compressor/ImageController.ts");
  const { TaskRegistry } = await import("../../../src/features/image-compressor/policy/TaskRegistry.ts");
  const { compressSelectedImageQuick } = await import("../../../src/features/image-compressor/actions/SingleImageAction.ts");

  const scope = new FeatureScope();
  const feedbackCalls = [];
  const ctx = {
    plugin: {
      i18n: {
        "image.single.invalidTarget": "Invalid target",
        "image.single.unmappable": "Unmappable target",
        "image.single.failed": "Compression failed",
        "image.single.noBenefit": "No benefit",
      },
    },
    feedback: {
      notify(msg, type, opts) { feedbackCalls.push({ msg, type, opts }); },
    },
    logger: { warn() {}, error() {}, debug() {} },
  };
  const services = {
    origin: "https://siyuan.test",
    config: () => defaultImageFeatureConfig(),
    kernel: { post: async () => { throw new Error("boom"); } },
    ui: { notify() {}, copyablePath() {}, progress: () => ({ close() {} }) },
  };
  const controller = new ImageController(ctx, scope, services, new TaskRegistry());

  try {
    const disabledOutcome = await compressSelectedImageQuick({}, ctx, scope, {
      rootID: "20240101000000-abcdefg",
      notebook: "20240101000000-hijklmn",
      disabled: true,
    }, services);
    assert.deepEqual(disabledOutcome, { kind: "notify", key: "image.single.invalidTarget", type: "error" });

    controller.present(disabledOutcome);
    controller.present({ kind: "notify", key: "image.single.unmappable", type: "error" });
    controller.present({ kind: "notify", key: "image.single.failed", type: "error" });
    controller.present({ kind: "notify", key: "image.single.noBenefit" });

    assert.deepEqual(
      feedbackCalls.map(c => [c.msg, c.type]),
      [
        ["Invalid target", "error"],
        ["Unmappable target", "error"],
        ["Compression failed", "error"],
        ["No benefit", "info"],
      ],
    );
  } finally {
    scope.dispose();
  }
});

test("single-image quick and custom replace notifications format signed size-change percentage (-xx.x% / +xx.x%)", async () => {
  const { readFile } = await import("node:fs/promises");
  const { translate } = await import("../../../src/i18n/translate.ts");
  const { compressSelectedImageQuick, compressSelectedImageCustom } = await import("../../../src/features/image-compressor/actions/SingleImageAction.ts");
  const zh = JSON.parse(await readFile(new URL("../../../src/i18n/zh-CN.json", import.meta.url), "utf8"));
  const scope = new FeatureScope();
  const rootID = "20240101010101-abcdefg";
  const notebook = "20240101010101-box1234";
  const blockID = "20240101010101-blk1234";
  const assetPath = "assets/single-test.png";
  const dom = `<div data-node-id="${blockID}"><img src="${assetPath}"></div>`;

  const priorDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      innerHTML: "",
      content: {
        children: [{
          getAttribute: attr => attr === "data-node-id" ? blockID : null,
          querySelector: () => null,
          querySelectorAll: () => [{
            hasAttribute: attr => attr === "src",
            getAttribute: attr => attr === "src" ? assetPath : null,
          }],
        }],
      },
    }),
  };

  try {
    const imgElement = {
      matches: () => true,
      closest: sel => sel === "[data-node-id]"
        ? { getAttribute: attr => attr === "data-node-id" ? blockID : null, querySelectorAll: () => [imgElement] }
        : null,
      hasAttribute: attr => attr === "src",
      getAttribute: attr => attr === "src" ? assetPath : null,
    };

    const quickOutcome = await compressSelectedImageQuick(
      { element: imgElement },
      { plugin: { i18n: zh }, logger: { info() {}, warn() {}, debug() {} } },
      scope,
      { rootID, notebook },
      {
        origin: "https://siyuan.test",
        config: () => defaultImageFeatureConfig(),
        kernel: { post: async () => ({ code: 0, data: { id: blockID, dom } }) },
        compressOccurrence: async () => ({
          status: "saved",
          path: "assets/single-test.webp",
          reference: "replaced",
          originalBytes: 2048,
          compressedBytes: 512,
        }),
      },
    );
    assert.deepEqual(quickOutcome, {
      kind: "notify",
      key: "image.single.quickSuccess",
      values: { original: "2.0 KB", compressed: "512 B", ratio: "-75.0%" },
    });
    assert.equal(translate(zh, quickOutcome.key, quickOutcome.values), "图片压缩成功：2.0 KB → 512 B（-75.0%）");

    // Custom dialog with larger WebP allowed shows +20.0%
    const customNotices = [];
    let dialogCallbacks;
    const customPending = compressSelectedImageCustom(
      { element: imgElement },
      { plugin: { i18n: zh }, logger: { info() {}, warn() {}, debug() {} } },
      scope,
      { rootID, notebook },
      {
        origin: "https://siyuan.test",
        config: () => defaultImageFeatureConfig(),
        kernel: { post: async () => ({ code: 0, data: { id: blockID, dom } }) },
        savePreview: async (_target, _file, _signal, _replace, metrics) => ({
          status: "saved",
          path: "assets/single-larger.webp",
          reference: "replaced",
          originalBytes: metrics.originalBytes,
          compressedBytes: metrics.compressedBytes,
        }),
        ui: {
          manualCompression: opts => { dialogCallbacks = opts; },
          notify: msg => customNotices.push(msg),
          copyablePath() {},
        },
      },
    );
    for (let i = 0; i < 10 && !dialogCallbacks; i++) await new Promise(r => setTimeout(r, 2));
    await dialogCallbacks.save({
      file: new File([new Uint8Array(1200)], "single-larger.webp", { type: "image/webp" }),
      originalBlob: new Blob([new Uint8Array(1000)], { type: "image/png" }),
      originalBytes: 1000,
      compressedBytes: 1200,
      width: 10,
      height: 10,
    }, true);
    dialogCallbacks.onClose();
    await customPending;
    assert.deepEqual(customNotices, ["图片压缩成功：1000 B → 1.2 KB（+20.0%）"]);

    // RecordPersistenceError from persistMappedAsset must not emit duplicate failed/saveFailed errors
    const { RecordPersistenceError } = await import("../../../src/features/image-compressor/services/ImageProcessingServices.ts");
    const quickPersistOutcome = await compressSelectedImageQuick(
      { element: imgElement },
      { plugin: { i18n: zh }, logger: { info() {}, warn() {}, debug() {} } },
      scope,
      { rootID, notebook },
      {
        origin: "https://siyuan.test",
        config: () => defaultImageFeatureConfig(),
        kernel: { post: async () => ({ code: 0, data: { id: blockID, dom } }) },
        compressOccurrence: async () => { throw new RecordPersistenceError("assets/orphan.webp", new Error("disk full")); },
      },
    );
    assert.deepEqual(quickPersistOutcome, { kind: "silent" });

    let customPersistDialog;
    const customPersistPending = compressSelectedImageCustom(
      { element: imgElement },
      { plugin: { i18n: zh }, logger: { info() {}, warn() {}, debug() {} } },
      scope,
      { rootID, notebook },
      {
        origin: "https://siyuan.test",
        config: () => defaultImageFeatureConfig(),
        kernel: { post: async () => ({ code: 0, data: { id: blockID, dom } }) },
        savePreview: async () => { throw new RecordPersistenceError("assets/orphan.webp", new Error("disk full")); },
        ui: {
          manualCompression: opts => { customPersistDialog = opts; },
          notify() {},
          copyablePath() {},
        },
      },
    );
    for (let i = 0; i < 10 && !customPersistDialog; i++) await new Promise(r => setTimeout(r, 2));
    // Must resolve without throwing so ImageTaskUI closes dialog cleanly without showing saveFailed
    await customPersistDialog.save({
      file: new File([new Uint8Array(600)], "orphan.webp", { type: "image/webp" }),
      originalBlob: new Blob([new Uint8Array(1000)], { type: "image/png" }),
      originalBytes: 1000,
      compressedBytes: 600,
      width: 10,
      height: 10,
    }, true);
    customPersistDialog.onClose();
    await customPersistPending;
  } finally {
    scope.dispose();
    globalThis.document = priorDoc;
  }
});

async function createDialogStateHarness(props) {
  const { stripTypeScriptTypes } = await import("node:module");
  const svelteSource = await read("../../../src/features/image-compressor/ui/ImageCompressionDialog.svelte");
  const scriptMatch = /<script lang="ts">([\s\S]*?)<\/script>/.exec(svelteSource);
  assert.ok(scriptMatch, "ImageCompressionDialog.svelte script block must exist");

  const stripped = stripTypeScriptTypes(
    scriptMatch[1]
      .replace(/^\s*import[\s\S]*?;\s*$/gm, "")
      .replace(/\$props\(\)/g, "__props")
      .replace(/\$state(?:<[^>]+>)?\((.*?)\)/g, (_m, expr) => expr.trim() || "undefined")
      .replace(/\$derived\((.*?)\)/g, "$1"),
  );

  const factory = new Function(
    "__props",
    "onMount",
    "onDestroy",
    `${stripped}
    return {
      prepare,
      apply,
      stepScale,
      discardPreview,
      get quality() { return quality; },
      set quality(v) { quality = v; },
      get scalePercent() { return scalePercent; },
      set scalePercent(v) { scalePercent = v; },
      get smartEnabled() { return smartEnabled; },
      set smartEnabled(v) { smartEnabled = v; },
      get targetSimilarity() { return targetSimilarity; },
      set targetSimilarity(v) { targetSimilarity = v; },
      get replaceCurrent() { return replaceCurrent; },
      set replaceCurrent(v) { replaceCurrent = v; },
      get allowLarger() { return allowLarger; },
      set allowLarger(v) { allowLarger = v; },
      get preview() { return preview; },
      get previewURL() { return previewURL; },
      get originalURL() { return originalURL; },
      get busy() { return busy; },
      get error() { return error; },
      get saveDisabled() { return busy || Boolean(preview && preview.compressedBytes > preview.originalBytes && !allowLarger); },
    };`,
  );

  let destroyCb;
  const instance = factory(
    props,
    fn => fn(),
    fn => { destroyCb = fn; },
  );
  instance.destroy = () => destroyCb?.();
  return instance;
}

test("ImageCompressionDialog supports direct compression without prior preview, larger-output pause, preview reuse, and scale stepper validation", async () => {
  const encodeCalls = [];
  const saveCalls = [];
  let nextCompressedBytes = 400;

  const makeDialog = () => createDialogStateHarness({
    sourceName: "sample.png",
    defaults: {
      quality: 0.8,
      smartEnabled: false,
      targetSimilarity: 0.99,
      smartSupported: true,
    },
    t: key => key,
    previewEncode: async (quality, scalePercent, smartOptions) => {
      encodeCalls.push({ quality, scalePercent, smartOptions });
      return {
        file: new File([new Uint8Array(nextCompressedBytes)], "sample.webp", { type: "image/webp" }),
        originalBlob: new Blob([new Uint8Array(1000)], { type: "image/png" }),
        originalBytes: 1000,
        compressedBytes: nextCompressedBytes,
        width: Math.round((1000 * scalePercent) / 100),
        height: Math.round((800 * scalePercent) / 100),
        quality,
      };
    },
    save: async (preview, replace) => {
      saveCalls.push({ compressedBytes: preview.compressedBytes, width: preview.width, replace });
    },
  });

  // 1. Direct "Compress" on dialog open without previewing first (compressedBytes <= originalBytes)
  const dlg1 = await makeDialog();
  assert.equal(dlg1.scalePercent, 100);
  assert.equal(dlg1.preview, undefined);
  assert.equal(dlg1.saveDisabled, false, "Compress button must be enabled immediately on dialog open");
  dlg1.replaceCurrent = true;
  await dlg1.apply();
  assert.equal(encodeCalls.length, 1);
  assert.equal(encodeCalls[0].scalePercent, 100);
  assert.equal(saveCalls.length, 1);
  assert.deepEqual(saveCalls[0], { compressedBytes: 400, width: 1000, replace: true });
  dlg1.destroy();

  // 2. Direct "Compress" pauses when compressedBytes > originalBytes, populates preview & URLs, then saves once allowLarger is ticked without re-encoding
  encodeCalls.length = 0;
  saveCalls.length = 0;
  nextCompressedBytes = 1400;
  const dlg2 = await makeDialog();
  await dlg2.apply();
  assert.equal(encodeCalls.length, 1, "direct compress encodes once to check output size");
  assert.equal(saveCalls.length, 0, "must pause before saving when output is larger than original");
  assert.ok(dlg2.preview, "preview must remain populated so comparison cards and checkbox render");
  assert.ok(dlg2.previewURL.startsWith("blob:"));
  assert.ok(dlg2.originalURL.startsWith("blob:"));
  assert.equal(dlg2.saveDisabled, true, "Compress button disabled until allowLarger is checked");

  // Calling apply() while !allowLarger is a no-op
  await dlg2.apply();
  assert.equal(encodeCalls.length, 1);
  assert.equal(saveCalls.length, 0);

  // User ticks allowLarger and clicks Compress -> reuses preview without re-encoding
  dlg2.allowLarger = true;
  assert.equal(dlg2.saveDisabled, false);
  await dlg2.apply();
  assert.equal(encodeCalls.length, 1, "must reuse populated preview without double-encoding");
  assert.equal(saveCalls.length, 1);
  assert.equal(saveCalls[0].compressedBytes, 1400);
  dlg2.destroy();

  // 3. Explicit Preview followed by Compress reuses valid preview; parameter/stepper edits discard preview and re-encode
  encodeCalls.length = 0;
  saveCalls.length = 0;
  nextCompressedBytes = 350;
  const dlg3 = await makeDialog();
  dlg3.stepScale(-10);
  dlg3.stepScale(-10);
  assert.equal(dlg3.scalePercent, 80);
  await dlg3.prepare();
  assert.equal(encodeCalls.length, 1);
  assert.equal(encodeCalls[0].scalePercent, 80);
  assert.ok(dlg3.preview);

  // Clicking Compress without changing parameters reuses preview (no 2nd encode)
  await dlg3.apply();
  assert.equal(encodeCalls.length, 1, "valid preview must be reused without re-encoding");
  assert.equal(saveCalls.length, 1);
  assert.equal(saveCalls[0].width, 800);

  // Stepper clamping [10, 100] and discardPreview() on step
  for (let i = 0; i < 12; i++) dlg3.stepScale(-10);
  assert.equal(dlg3.scalePercent, 10);
  assert.equal(dlg3.preview, undefined);
  for (let i = 0; i < 12; i++) dlg3.stepScale(10);
  assert.equal(dlg3.scalePercent, 100);

  // 4. Validation errors for invalid scalePercent (< 10, > 100, non-integer, NaN)
  encodeCalls.length = 0;
  saveCalls.length = 0;
  for (const invalidScale of [0, 9, 101, 150, 55.5, Number.NaN]) {
    dlg3.scalePercent = invalidScale;
    dlg3.discardPreview();
    await dlg3.prepare();
    assert.equal(dlg3.error, "image.dialog.invalidScale", `prepare should reject scale=${invalidScale}`);
    dlg3.discardPreview();
    await dlg3.apply();
    assert.equal(dlg3.error, "image.dialog.invalidScale", `apply should reject scale=${invalidScale}`);
  }
  assert.equal(encodeCalls.length, 0);
  assert.equal(saveCalls.length, 0);
  dlg3.destroy();
});
