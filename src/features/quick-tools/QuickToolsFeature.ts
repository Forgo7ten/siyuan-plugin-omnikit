import { BaseFeature } from "../../core/framework/BaseFeature.ts";
import type { FeatureContext } from "../../core/framework/FeatureContext.ts";
import type { FeatureScope } from "../../core/framework/FeatureScope.ts";
import type { KernelClient } from "../../core/host/KernelClient.ts";
import type { SiyuanFrontend } from "../../core/host/Platform.ts";
import type { JsonStore } from "../../core/store/JsonStore.ts";
import type { SettingsManager } from "../../core/store/SettingsManager.ts";
import { translate } from "../../i18n/translate.ts";
import type { QuickToolsConfig } from "./model/settings.ts";
import { DocEditLockController } from "./tools/docEditLock.ts";

export const QUICK_TOOLS_FRONTENDS: readonly SiyuanFrontend[] = ["all"];

export interface QuickToolsFeatureDeps {
  kernel: Pick<KernelClient, "post">;
}

export class QuickToolsFeature extends BaseFeature {
  static readonly ID = "quick-tools";

  private readonly store: JsonStore<QuickToolsConfig>;
  private readonly kernel: Pick<KernelClient, "post">;

  constructor(
    plugin: FeatureContext["plugin"],
    settings: SettingsManager,
    deps: QuickToolsFeatureDeps,
  ) {
    super({
      id: QuickToolsFeature.ID,
      title: translate(plugin.i18n as Record<string, unknown>, "feature.quickTools.title"),
      description: translate(plugin.i18n as Record<string, unknown>, "feature.quickTools.description"),
      category: "other",
      icon: "iconPlugin",
      defaultEnabled: true,
      minimumAppVersion: "3.8.4",
      frontends: QUICK_TOOLS_FRONTENDS,
    });
    this.store = settings.store<QuickToolsConfig>(QuickToolsFeature.ID);
    this.kernel = deps.kernel;
  }

  protected onEnable(ctx: FeatureContext, scope: FeatureScope): void {
    const docEditLock = new DocEditLockController({
      kernel: this.kernel,
      getScope: () => scope,
      getFeedback: () => ctx.feedback,
      getSettings: () => this.store.snapshot(),
      t: (key, values) => translate(ctx.plugin.i18n as Record<string, unknown>, key, values),
    });

    ctx.menus.contribute(scope, this.meta.id, "doc-tree", "doc-edit-lock", menuContext =>
      docEditLock.buildMenuItems(menuContext),
    );
  }
}
