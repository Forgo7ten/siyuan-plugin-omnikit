import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { FeatureScope } from "../../../src/core/framework/FeatureScope.ts";
import { TaskRegistry } from "../../../src/features/image-compressor/policy/TaskRegistry.ts";
import { ImageController } from "../../../src/features/image-compressor/ImageController.ts";
import { defaultImageFeatureConfig } from "../../../src/features/image-compressor/policy/parseImageConfig.ts";
import { translate } from "../../../src/i18n/translate.ts";

const uiSource = await readFile(
  new URL("../../../src/features/image-compressor/ui/ImageTaskUI.ts", import.meta.url),
  "utf8",
);
const zh = JSON.parse(
  await readFile(new URL("../../../src/i18n/zh-CN.json", import.meta.url), "utf8"),
);
const en = JSON.parse(
  await readFile(new URL("../../../src/i18n/en.json", import.meta.url), "utf8"),
);

function loadImageTaskUI() {
  const dialogs = [];

  class MockDialog {
    constructor(options) {
      this.options = options;
      this.destroyed = false;
      this.destroyCalls = 0;
      const nodes = {
        ".omnikit-batch-confirm-message": { textContent: "" },
        ".omnikit-batch-confirm-cancel": {
          textContent: "",
          onclick: null,
          focused: false,
          focus() {
            this.focused = true;
          },
        },
        ".omnikit-batch-confirm-submit": {
          textContent: "",
          onclick: null,
        },
      };
      this.nodes = nodes;
      this.element = {
        querySelector: selector => nodes[selector] ?? null,
      };
      dialogs.push(this);
    }

    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.destroyCalls += 1;
      setTimeout(() => {
        this.options.destroyCallback?.();
      }, 0);
    }
  }

  const transformed = stripTypeScriptTypes(
    uiSource
      .replace('import { Dialog } from "siyuan";', "const { Dialog, mount, unmount, ImageTaskPanel, ImageCompressionDialog } = globalThis.__batchConfirmUIDeps;")
      .replace('import { mount, unmount, type Component } from "svelte";', "")
      .replace('import ImageTaskPanel from "./ImageTaskPanel.svelte";', "")
      .replace('import ImageCompressionDialog from "./ImageCompressionDialog.svelte";', "")
      .replace(/import type .*?;\n/g, ""),
  );

  return { dialogs, MockDialog, transformed };
}

test("createImageUI.confirmBatchCompression handles confirm button, cancel button, backdrop scrim dismissal, and scope disposal", async () => {
  const env = loadImageTaskUI();
  globalThis.__batchConfirmUIDeps = {
    Dialog: env.MockDialog,
    mount: () => ({}),
    unmount: () => {},
    ImageTaskPanel: {},
    ImageCompressionDialog: {},
  };

  try {
    const { createImageUI } = await import(
      `data:text/javascript,${encodeURIComponent(env.transformed)}`
    );

    // 1. Clicking Confirm button resolves true, destroys dialog, and ignores async destroyCallback
    const scope1 = new FeatureScope();
    const zhUI = createImageUI(
      scope1,
      (key, values) => translate(zh, key, values),
      { notify() {} },
    );
    const p1 = zhUI.confirmBatchCompression();
    assert.equal(env.dialogs.length, 1);
    const d1 = env.dialogs[0];
    assert.equal(d1.options.title, "压缩当前文档全部图片");
    assert.equal(d1.options.disableClose, undefined, "disableClose must remain unset so clicking outside scrim closes dialog");
    assert.match(d1.options.content, /b3-button--cancel/);
    assert.match(d1.options.content, /b3-button--text/);
    assert.equal(d1.nodes[".omnikit-batch-confirm-message"].textContent, "确定要压缩当前文档的全部图片吗？");
    assert.equal(d1.nodes[".omnikit-batch-confirm-cancel"].textContent, "取消");
    assert.equal(d1.nodes[".omnikit-batch-confirm-submit"].textContent, "确定");
    assert.equal(d1.nodes[".omnikit-batch-confirm-cancel"].focused, true);

    d1.nodes[".omnikit-batch-confirm-submit"].onclick();
    assert.equal(await p1, true);
    assert.equal(d1.destroyed, true);
    assert.equal(d1.destroyCalls, 1);
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(d1.destroyCalls, 1);
    scope1.dispose();

    // 2. Clicking Cancel button resolves false and closes dialog
    const scope2 = new FeatureScope();
    const enUI = createImageUI(
      scope2,
      (key, values) => translate(en, key, values),
      { notify() {} },
    );
    const p2 = enUI.confirmBatchCompression();
    const d2 = env.dialogs[1];
    assert.equal(d2.options.title, "Compress all images in this document");
    assert.equal(d2.nodes[".omnikit-batch-confirm-message"].textContent, "Are you sure you want to compress all images in this document?");
    assert.equal(d2.nodes[".omnikit-batch-confirm-cancel"].textContent, "Cancel");
    assert.equal(d2.nodes[".omnikit-batch-confirm-submit"].textContent, "Confirm");

    d2.nodes[".omnikit-batch-confirm-cancel"].onclick();
    assert.equal(await p2, false);
    assert.equal(d2.destroyed, true);
    scope2.dispose();

    // 3. Clicking outside dialog (backdrop scrim / Esc triggers SiYuan Dialog.destroy() -> destroyCallback) resolves false
    const scope3 = new FeatureScope();
    const scrimUI = createImageUI(
      scope3,
      (key, values) => translate(zh, key, values),
      { notify() {} },
    );
    const p3 = scrimUI.confirmBatchCompression();
    const d3 = env.dialogs[2];
    d3.destroy(); // Simulates SiYuan's .b3-dialog__scrim click calling this.destroy()
    assert.equal(await p3, false);
    assert.equal(d3.destroyCalls, 1);
    scope3.dispose();

    // 4. Disposing FeatureScope while confirm dialog is open destroys dialog and resolves false
    const scope4 = new FeatureScope();
    const disposeUI = createImageUI(
      scope4,
      (key, values) => translate(zh, key, values),
      { notify() {} },
    );
    const p4 = disposeUI.confirmBatchCompression();
    const d4 = env.dialogs[3];
    scope4.dispose();
    assert.equal(await p4, false);
    assert.equal(d4.destroyed, true);

    // 5. Inactive scope immediately resolves false without creating a Dialog
    const countBefore = env.dialogs.length;
    assert.equal(await disposeUI.confirmBatchCompression(), false);
    assert.equal(env.dialogs.length, countBefore);
  } finally {
    delete globalThis.__batchConfirmUIDeps;
  }
});

test("ImageController.compressDocument gates batch execution behind secondary confirmation and avoids locking activeDocuments while prompting", async () => {
  const rootID = "20260101000000-abcdef0";
  const scope = new FeatureScope();
  const tasks = new TaskRegistry();
  const notices = [];
  let kernelCalls = 0;
  let progressCalls = 0;
  let confirmCalls = 0;
  let nextConfirmResult = false;

  const ctx = {
    plugin: { i18n: zh },
    feedback: { notify(msg, type) { notices.push({ msg, type }); } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    statusBar: { update() {}, clear() {} },
  };

  let unblockScan;
  let blockScan = false;
  const services = {
    origin: "http://localhost:6806",
    mobile: false,
    config: () => defaultImageFeatureConfig(),
    kernel: {
      async post(url) {
        kernelCalls += 1;
        if (blockScan) {
          blockScan = false;
          await new Promise(resolve => {
            unblockScan = resolve;
          });
        }
        if (url === "/api/block/getBlockInfo") {
          return { code: 0, data: { id: rootID, rootID, box: "nb-1", type: "d" } };
        }
        if (url === "/api/block/getBlockDOM") {
          return { code: 0, data: { id: rootID, dom: `<div data-node-id="${rootID}"></div>` } };
        }
        throw new Error(`Unexpected kernel call: ${url}`);
      },
    },
    ui: {
      async confirmBatchCompression() {
        confirmCalls += 1;
        return nextConfirmResult;
      },
      progress() {
        progressCalls += 1;
        return { close() {} };
      },
      notify(msg, type = "info") {
        notices.push({ msg, type });
      },
      copyablePath() {},
    },
  };

  const controller = new ImageController(ctx, scope, services, tasks);
  const priorDOMParser = globalThis.DOMParser;
  globalThis.DOMParser = class {
    parseFromString() {
      return {
        querySelector: () => null,
        querySelectorAll: () => [],
      };
    }
  };

  try {
    // 1. Invalid document fails fast before opening confirmation dialog
    await controller.compressDocument({}, "invalid-id");
    assert.equal(confirmCalls, 0);
    assert.equal(notices.at(-1)?.msg, zh["image.batch.invalidDocument"]);
    notices.length = 0;

    // 2. User cancels confirmation (Cancel button / scrim click / Esc) -> no progress dialog, no kernel scan, no toast
    nextConfirmResult = false;
    await controller.compressDocument({}, rootID);
    assert.equal(confirmCalls, 1);
    assert.equal(progressCalls, 0);
    assert.equal(kernelCalls, 0);
    assert.equal(notices.length, 0);

    // 3. User confirms -> opens progress dialog and scans document (also proves activeDocuments was not leaked on cancel)
    nextConfirmResult = true;
    await controller.compressDocument({}, rootID);
    assert.equal(confirmCalls, 2);
    assert.equal(progressCalls, 1);
    assert.ok(kernelCalls > 0);
    assert.equal(notices.at(-1)?.msg, zh["image.batch.noImages"]);
    notices.length = 0;

    // 4. When document already has an active batch task, notifies alreadyRunning immediately without popping confirm dialog
    blockScan = true;
    const runningPromise = controller.compressDocument({}, rootID);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(confirmCalls, 3);

    await controller.compressDocument({}, rootID);
    assert.equal(confirmCalls, 3, "must not open confirm dialog when batch task is already running");
    assert.equal(notices.at(-1)?.msg, zh["image.batch.alreadyRunning"]);

    unblockScan();
    await runningPromise;
  } finally {
    globalThis.DOMParser = priorDOMParser;
    scope.dispose();
  }
});
