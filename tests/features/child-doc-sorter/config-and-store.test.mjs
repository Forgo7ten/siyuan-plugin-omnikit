import assert from "node:assert/strict";
import { test } from "node:test";
import { featureConfigFile, featureDataFile } from "../../../src/core/framework/FeatureRegistration.ts";
import {
  CHILD_DOC_SORTER_ID,
  childDocSorterSettingsCodec,
  defaultChildDocSorterConfig,
} from "../../../src/features/child-doc-sorter/policy/settings.ts";
import {
  AutoSortRuleStore,
  getOrCreateAutoSortRuleStore,
  reloadLoadedAutoSortRules,
} from "../../../src/features/child-doc-sorter/store/AutoSortRuleStore.ts";

function createMockStorageEnv() {
  const files = new Map();
  let readCalls = 0;
  const plugin = {
    name: "siyuan-plugin-omnikit",
    async saveData(file, content) {
      files.set(file, typeof content === "string" ? content : JSON.stringify(content));
    },
  };
  const fetchFn = async (_url, init) => {
    readCalls++;
    const body = JSON.parse(init.body);
    const name = body.path.split("/").pop();
    if (!files.has(name)) {
      return {
        status: 202,
        ok: true,
        text: async () => JSON.stringify({ code: 404, msg: "not found" }),
      };
    }
    return {
      status: 200,
      ok: true,
      text: async () => files.get(name),
    };
  };
  return { files, plugin, fetchFn, getReadCalls: () => readCalls };
}

test("childDocSorterSettingsCodec derives isolated filenames, defaults, and rejects malformed configs", () => {
  assert.equal(featureConfigFile(CHILD_DOC_SORTER_ID), "feature-child-doc-sorter-settings.json");
  assert.equal(featureDataFile(CHILD_DOC_SORTER_ID, "rules"), "feature-child-doc-sorter-rules.json");

  const defaults = defaultChildDocSorterConfig();
  assert.deepEqual(defaults, {
    schemaVersion: 1,
    unreferencedPosition: "bottom",
    sameNotebookOnly: false,
    autoEnableCustomSortMode: false,
  });

  const parsed = childDocSorterSettingsCodec.parse({
    schemaVersion: 1,
    unreferencedPosition: "top",
    sameNotebookOnly: true,
    autoEnableCustomSortMode: true,
  });
  assert.equal(parsed.unreferencedPosition, "top");
  assert.equal(parsed.sameNotebookOnly, true);
  assert.equal(parsed.autoEnableCustomSortMode, true);

  assert.throws(() => childDocSorterSettingsCodec.parse(null));
  assert.throws(() => childDocSorterSettingsCodec.parse({ ...defaults, schemaVersion: 2 }));
  assert.throws(() => childDocSorterSettingsCodec.parse({ ...defaults, unreferencedPosition: "middle" }));
  assert.throws(() => childDocSorterSettingsCodec.parse({ ...defaults, sameNotebookOnly: "yes" }));
});

test("AutoSortRuleStore maintains O(1) index, counts child rules per root, and skips reload I/O until lazily initialized", async () => {
  const { files, plugin, fetchFn, getReadCalls } = createMockStorageEnv();

  // Calling `reloadLoadedAutoSortRules` before initialization performs zero disk reads
  await reloadLoadedAutoSortRules(plugin);
  assert.equal(getReadCalls(), 0);

  const store = new AutoSortRuleStore(plugin, { fetchFn });
  await store.init();
  assert.deepEqual(store.snapshot(), []);
  assert.equal(files.size, 0);

  const DOC_1 = "20261201010000-doc0001";
  const DOC_2 = "20261201010000-doc0002";
  const AV_BLOCK = "20261201010000-avblk01";
  const AV_ID = "20261201010000-avid001";
  const LIST_BLOCK = "20261201010000-lstbk01";

  await store.upsert({
    blockID: DOC_1,
    rootID: DOC_1,
    targetKind: "document",
    now: 1000,
  });
  await store.upsert({
    blockID: AV_BLOCK,
    rootID: DOC_1,
    targetKind: "av",
    avID: AV_ID,
    now: 2000,
  });
  await store.upsert({
    blockID: LIST_BLOCK,
    rootID: DOC_1,
    targetKind: "block",
    now: 3000,
  });

  assert.equal(store.has(DOC_1), true);
  assert.equal(store.has(AV_BLOCK), true);
  assert.equal(store.get(AV_BLOCK)?.avID, AV_ID);
  assert.equal(store.countChildRulesInRoot(DOC_1), 2);
  assert.equal(store.snapshot().length, 3);

  // Migrate child block to DOC_2
  const updated = await store.updateRootID(AV_BLOCK, DOC_2, 4000);
  assert.equal(updated, true);
  assert.equal(store.get(AV_BLOCK)?.rootID, DOC_2);
  assert.equal(store.countChildRulesInRoot(DOC_1), 1);
  assert.equal(store.countChildRulesInRoot(DOC_2), 1);

  // Document-kind rule never diverges blockID vs rootID
  const docMutated = await store.updateRootID(DOC_1, DOC_2, 5000);
  assert.equal(docMutated, false);
  assert.equal(store.get(DOC_1)?.rootID, DOC_1);

  // Remove single & batch
  assert.equal(await store.remove(LIST_BLOCK), true);
  assert.equal(store.has(LIST_BLOCK), false);
  assert.equal(await store.removeMany([DOC_1, AV_BLOCK]), 2);
  assert.equal(store.snapshot().length, 0);

  // Singleton reload helper after lazy creation
  const singleton = getOrCreateAutoSortRuleStore(plugin, { fetchFn });
  await singleton.init();
  files.set(
    "feature-child-doc-sorter-rules.json",
    JSON.stringify({
      schemaVersion: 1,
      rules: [{ blockID: DOC_2, rootID: DOC_2, targetKind: "document", updatedAt: 9000 }],
    }),
  );
  await reloadLoadedAutoSortRules(plugin);
  assert.equal(singleton.has(DOC_2), true);

  // `syncRuleLocations` backfills `notebookID` without mutating document `rootID` and skips no-op writes
  const BOX_A = "20261201010000-box000a";
  let saveCalls = 0;
  const origSave = plugin.saveData;
  plugin.saveData = async (f, c) => {
    saveCalls++;
    return origSave(f, c);
  };
  const backfilled = await singleton.syncRuleLocations(
    new Map([[DOC_2, { rootID: DOC_1, notebookID: BOX_A }]]),
    9500,
  );
  assert.equal(backfilled, true);
  assert.equal(singleton.get(DOC_2)?.rootID, DOC_2);
  assert.equal(singleton.get(DOC_2)?.notebookID, BOX_A);
  assert.equal(saveCalls, 1);

  const noop = await singleton.syncRuleLocations(
    new Map([[DOC_2, { notebookID: BOX_A }]]),
    9600,
  );
  assert.equal(noop, false);
  assert.equal(saveCalls, 1);
});
