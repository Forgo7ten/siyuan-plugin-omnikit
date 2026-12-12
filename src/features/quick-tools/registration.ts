import { defineFeature, featureConfigFile } from "../../core/framework/FeatureRegistration.ts";
import { KernelClient } from "../../core/host/KernelClient.ts";
import { QUICK_TOOLS_FRONTENDS, QuickToolsFeature } from "./QuickToolsFeature.ts";
import { quickToolsSettingsCodec, type QuickToolsConfig } from "./model/settings.ts";
import QuickToolsSettingsPanel from "./ui/QuickToolsSettingsPanel.svelte";

export const quickToolsRegistration = defineFeature<QuickToolsConfig>({
  id: QuickToolsFeature.ID,
  titleKey: "feature.quickTools.title",
  descriptionKey: "feature.quickTools.description",
  defaultEnabled: true,
  frontends: QUICK_TOOLS_FRONTENDS,
  file: featureConfigFile(QuickToolsFeature.ID),
  codec: quickToolsSettingsCodec,
  create: (plugin, settings) =>
    new QuickToolsFeature(plugin, settings, {
      kernel: new KernelClient(),
    }),
  settingsView: QuickToolsSettingsPanel,
});
