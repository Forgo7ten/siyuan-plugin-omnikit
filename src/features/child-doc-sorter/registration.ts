import { getAllEditor } from "siyuan";
import { defineFeature, featureConfigFile } from "../../core/framework/FeatureRegistration.ts";
import { KernelClient } from "../../core/host/KernelClient.ts";
import { ChildDocSorterFeature } from "./ChildDocSorterFeature.ts";
import {
  CHILD_DOC_SORTER_ID,
  childDocSorterSettingsCodec,
  type ChildDocSorterConfig,
} from "./policy/settings.ts";
import { reloadLoadedAutoSortRules } from "./store/AutoSortRuleStore.ts";
import ChildDocSorterSettingsPanel from "./ui/ChildDocSorterSettingsPanel.svelte";

export type { ChildDocSorterConfig } from "./policy/settings.ts";

export const childDocSorterRegistration = defineFeature<ChildDocSorterConfig>({
  id: CHILD_DOC_SORTER_ID,
  titleKey: "feature.childDocSorter.title",
  descriptionKey: "feature.childDocSorter.description",
  defaultEnabled: true,
  frontends: ["all"],
  file: featureConfigFile(CHILD_DOC_SORTER_ID),
  codec: childDocSorterSettingsCodec,
  create: (plugin, settings) =>
    new ChildDocSorterFeature(plugin, settings, {
      kernel: new KernelClient(),
      getOpenEditors: () => getAllEditor(),
    }),
  settingsView: ChildDocSorterSettingsPanel,
  reloadData: plugin => reloadLoadedAutoSortRules(plugin),
});
