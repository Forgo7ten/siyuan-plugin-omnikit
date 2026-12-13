import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dockViewState } from "../../src/ui/dock/registerDock.ts";

test("one active feature view renders directly and none shows guidance", () => {
  const image = { id: "image", title: "Images" };
  assert.deepEqual(dockViewState([image]), { selected: image, showTabs: false, empty: false });
  assert.deepEqual(dockViewState([]), { selected: undefined, showTabs: false, empty: true });
});

test("multiple feature views show tabs and retain valid selection", () => {
  const image = { id: "image" }, second = { id: "second" };
  assert.deepEqual(dockViewState([image, second], "second"),
    { selected: second, showTabs: true, empty: false });
  assert.deepEqual(dockViewState([image, second], "disabled"),
    { selected: image, showTabs: true, empty: false });
});


test("registerDock returns refresh/dispose handle and calls removeDock only on mobile", async () => {
  const { registerDock } = await import("../../src/ui/dock/registerDock.ts");
  const { setFrontendResolver } = await import("../../src/core/host/Platform.ts");
  const removedTypes = [];
  let registeredDef;
  const mockPlugin = {
    addDock(def) { registeredDef = def; },
    removeDock(type) { removedTypes.push(type); },
  };
  try {
    setFrontendResolver(() => "desktop");
    const desktopHandle = registerDock(mockPlugin, {
      type: "omnikit-dock",
      icon: "iconOmnikitMenu",
      title: "OmniKit",
      context: {},
      views: () => [],
      t: k => k,
      openSettings: () => {},
    });
    assert.equal(typeof desktopHandle.refresh, "function");
    assert.equal(typeof desktopHandle.dispose, "function");
    assert.equal(typeof registeredDef.destroy, "function");
    desktopHandle.dispose();
    assert.deepEqual(removedTypes, []);

    setFrontendResolver(() => "mobile");
    const mobileHandle = registerDock(mockPlugin, {
      type: "omnikit-dock",
      icon: "iconOmnikitMenu",
      title: "OmniKit",
      context: {},
      views: () => [],
      t: k => k,
      openSettings: () => {},
    });
    mobileHandle.dispose();
    assert.deepEqual(removedTypes, ["omnikit-dock"]);
  } finally {
    setFrontendResolver(undefined);
  }
});

test("registerDock activate reveals desktop and mobile host docks and selects target view", async () => {
  const { registerDock } = await import("../../src/ui/dock/registerDock.ts");
  const { setFrontendResolver } = await import("../../src/core/host/Platform.ts");

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const toggled = [];
  let shownFloating = 0;
  const mobileDispatched = [];

  try {
    setFrontendResolver(() => "desktop");
    globalThis.window = {
      siyuan: {
        layout: {
          rightDock: {
            data: { "siyuan-plugin-omnikitomnikit-dock": true },
            toggleModel(type, show, close) {
              toggled.push({ type, show, close });
            },
            isFloating: () => true,
            showDock() {
              shownFloating += 1;
            },
          },
        },
      },
    };
    const mockPlugin = {
      name: "siyuan-plugin-omnikit",
      addDock() {},
      removeDock() {},
    };
    const handle = registerDock(mockPlugin, {
      type: "omnikit-dock",
      icon: "iconOmnikitMenu",
      title: "OmniKit",
      context: {},
      views: () => [],
      t: k => k,
    });
    assert.equal(handle.activate("link-health"), true);
    assert.deepEqual(toggled, [
      { type: "siyuan-plugin-omnikitomnikit-dock", show: true, close: false },
    ]);
    assert.equal(shownFloating, 1);

    // desktop-window pop-out window has no leftDock/rightDock/bottomDock -> returns false
    setFrontendResolver(() => "desktop-window");
    globalThis.window = { siyuan: { layout: { centerLayout: {} } } };
    assert.equal(handle.activate("link-health"), false);

    setFrontendResolver(() => "mobile");
    globalThis.window = { siyuan: { zIndex: 20 } };
    const maskClasses = new Set(["side-mask", "fn__none"]);
    const sideMask = {
      classList: {
        remove: cls => maskClasses.delete(cls),
        contains: cls => maskClasses.has(cls),
      },
      style: { zIndex: "", opacity: "" },
    };
    const leftSidebar = { style: { transform: "translateX(0px)", zIndex: "" } };
    const rightSidebar = {
      style: { transform: "", zIndex: "" },
      firstElementChild: {
        dispatchEvent(ev) {
          mobileDispatched.push(ev.detail);
        },
      },
    };
    const tabEl = {
      classList: { contains: () => false },
      closest: sel => (sel === ".side-panel" ? rightSidebar : null),
    };
    globalThis.document = {
      querySelector(sel) {
        if (sel === '[data-type="sidebar-siyuan-plugin-omnikitomnikit-dock-tab"]') return tabEl;
        if (sel === ".side-mask") return sideMask;
        return null;
      },
      querySelectorAll(sel) {
        return sel === "#sidebar, #sidebarRight" ? [leftSidebar, rightSidebar] : [];
      },
    };
    assert.equal(handle.activate("link-health"), true);
    assert.equal(leftSidebar.style.transform, "");
    assert.equal(rightSidebar.style.transform, "translateX(0px)");
    assert.equal(sideMask.classList.contains("fn__none"), false);
    assert.equal(sideMask.style.opacity, "1");
    assert.equal(sideMask.style.zIndex, "21");
    assert.equal(rightSidebar.style.zIndex, "22");
    assert.deepEqual(mobileDispatched, ["siyuan-plugin-omnikitomnikit-dock"]);

    // Mobile without matching .side-panel returns false
    globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
    assert.equal(handle.activate("link-health"), false);
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    setFrontendResolver(undefined);
  }
});

test("omnikit-dock-view prevents flex shrinking so settings button never overlaps overflowing records", async () => {
  const scss = await readFile(new URL("../../src/styles/index.scss", import.meta.url), "utf8");
  const viewBlock = scss.match(/\.omnikit-dock-view\s*\{([^}]*)\}/);
  assert.ok(viewBlock, "expected .omnikit-dock-view rule in src/styles/index.scss");
  assert.match(viewBlock[1], /flex:\s*1\s+0\s+auto\s*;/);
});
