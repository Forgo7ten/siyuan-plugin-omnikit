import { mount, unmount } from "svelte";
import { defineFeature, featureConfigFile } from "../../core/framework/FeatureRegistration.ts";
import { LINK_HEALTH_FRONTENDS, LinkHealthFeature } from "./LinkHealthFeature.ts";
import { linkHealthSettingsCodec, type LinkHealthConfig } from "./model/settings.ts";
import { openLinkHealthFallbackDialog } from "./ui/LinkHealthDialogs.ts";
import LinkHealthDock from "./ui/LinkHealthDock.svelte";
import LinkHealthSettingsPanel from "./ui/LinkHealthSettingsPanel.svelte";

export const linkHealthRegistration = defineFeature<LinkHealthConfig>({
  id: LinkHealthFeature.ID,
  titleKey: "feature.linkHealth.title",
  descriptionKey: "feature.linkHealth.description",
  defaultEnabled: true,
  frontends: LINK_HEALTH_FRONTENDS,
  file: featureConfigFile(LinkHealthFeature.ID),
  codec: linkHealthSettingsCodec,
  create: (plugin, settings) =>
    new LinkHealthFeature(plugin, settings, {
      openFallbackDialog: (scope, { title, context, t, onClose }) =>
        openLinkHealthFallbackDialog(scope, {
          title,
          onClose,
          mountView: target => {
            const instance = mount(LinkHealthDock, { target, props: { context, t } });
            return () => {
              void unmount(instance);
            };
          },
        }),
    }),
  settingsView: LinkHealthSettingsPanel,
  dockView: LinkHealthDock,
});
