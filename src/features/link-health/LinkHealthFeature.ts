import type { Plugin } from "siyuan";
import { BaseFeature } from "../../core/framework/BaseFeature.ts";
import type { FeatureContext } from "../../core/framework/FeatureContext.ts";
import type { FeatureScope } from "../../core/framework/FeatureScope.ts";
import type { HostMenuContext, OmniMenuItem } from "../../core/feedback/MenuRegistry.ts";
import { isPublishService, type SiyuanFrontend } from "../../core/host/Platform.ts";
import type { SettingsManager } from "../../core/store/SettingsManager.ts";
import { translate } from "../../i18n/translate.ts";
import type { LinkHealthConfig } from "./model/settings.ts";
import { isValidBlockId } from "./policy/uri.ts";
import { linkHealthCoordinatorFor } from "./services/LinkHealthCoordinator.ts";

export const LINK_HEALTH_FRONTENDS: readonly SiyuanFrontend[] = ["all"];

export interface LinkHealthFeatureDeps {
  readonly openFallbackDialog?: (
    scope: FeatureScope,
    options: {
      readonly title: string;
      readonly context: FeatureContext;
      readonly t: (key: string, values?: Record<string, string | number>) => string;
      readonly onClose: () => void;
    },
  ) => { close(): void } | undefined;
}

function resolveSingleMenuDocumentId(menuContext: HostMenuContext): string | undefined {
  if (menuContext.location === "doc-tree") {
    const unique = [
      ...new Set((menuContext.selectedDocumentIDs ?? []).filter(id => isValidBlockId(id))),
    ];
    return unique.length === 1 ? unique[0] : undefined;
  }
  return isValidBlockId(menuContext.rootID) ? menuContext.rootID : undefined;
}

export class LinkHealthFeature extends BaseFeature {
  static readonly ID = "link-health";

  constructor(
    private readonly plugin: Plugin,
    private readonly settings: SettingsManager,
    private readonly deps: LinkHealthFeatureDeps = {},
  ) {
    const i18n = (plugin as { i18n?: Record<string, unknown> }).i18n ?? {};
    super({
      id: LinkHealthFeature.ID,
      title: translate(i18n, "feature.linkHealth.title"),
      description: translate(i18n, "feature.linkHealth.description"),
      category: "document",
      icon: "iconLink",
      defaultEnabled: true,
      frontends: LINK_HEALTH_FRONTENDS,
    });
  }

  private t(key: string, values?: Record<string, string | number>): string {
    return translate((this.plugin as { i18n?: Record<string, unknown> }).i18n ?? {}, key, values);
  }

  protected override onEnable(context: FeatureContext, scope: FeatureScope): void {
    const store = this.settings.store<LinkHealthConfig>(LinkHealthFeature.ID);
    const coordinator = linkHealthCoordinatorFor(this.plugin);
    let fallbackDialog: { close(): void } | undefined;

    const revealPanel = (): void => {
      if (context.activateDockView?.(LinkHealthFeature.ID) !== false) return;
      if (fallbackDialog) return;
      fallbackDialog = this.deps.openFallbackDialog?.(scope, {
        title: this.t("feature.linkHealth.title"),
        context,
        t: (key, values) => this.t(key, values),
        onClose: () => {
          fallbackDialog = undefined;
        },
      });
    };

    context.menus.contribute(
      scope,
      LinkHealthFeature.ID,
      "topbar",
      "check-broken-references",
      menuContext => {
        if (isPublishService()) return [];
        const item: OmniMenuItem = {
          id: "check-broken-references",
          label: this.t("linkHealth.menu.topbar"),
          icon: "iconLink",
          run: () => {
            const configuredScope = store.snapshot().defaultScope;
            const activeRoot = isValidBlockId(menuContext.rootID) ? menuContext.rootID : undefined;
            const effectiveScope =
              configuredScope === "document" && !activeRoot ? "workspace" : configuredScope;
            coordinator.triggerScan({
              scope: effectiveScope,
              rootID: effectiveScope === "document" ? activeRoot : undefined,
            });
            revealPanel();
          },
        };
        return [item];
      },
    );

    const buildDocumentMenu = (menuContext: HostMenuContext): OmniMenuItem[] => {
      if (isPublishService()) return [];
      const targetRootID = resolveSingleMenuDocumentId(menuContext);
      if (!targetRootID) return [];
      return [
        {
          id: "check-doc-broken-references",
          label: this.t("linkHealth.menu.document"),
          icon: "iconLink",
          run: () => {
            coordinator.triggerScan({
              scope: "document",
              rootID: targetRootID,
            });
            revealPanel();
          },
        },
      ];
    };

    context.menus.contribute(
      scope,
      LinkHealthFeature.ID,
      "doc-title",
      "check-doc-broken-references",
      buildDocumentMenu,
    );
    context.menus.contribute(
      scope,
      LinkHealthFeature.ID,
      "doc-tree",
      "check-doc-broken-references",
      buildDocumentMenu,
    );
  }
}
