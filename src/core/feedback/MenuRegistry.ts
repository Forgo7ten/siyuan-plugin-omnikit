import type { FeatureScope } from "../framework/FeatureScope.ts";
import type { Logger } from "../host/Logger.ts";

export type MenuLocation = "topbar" | "doc-title" | "doc-tree" | "image" | "link" | "blockicon";

export interface HostMenuContext {
  location: MenuLocation;
  rootID?: string;
  selectedDocumentIDs?: readonly string[];
  selectedDocumentCount?: number;
  protyle?: any;
  targetElement?: HTMLElement;
  blockID?: string;
  /** Original host detail, for feature actions that need the full host context. */
  detail?: any;

  /** Resolved image element and URL when triggered from an image menu. */
  imageElement?: HTMLElement;
  imageURL?: string;
}

export type MenuContext = HostMenuContext;

export type MenuMatcher = (context: HostMenuContext) => boolean;

export interface OmniMenuActionUpdate {
  label?: string;
  icon?: string;
  disabled?: boolean;
  checked?: boolean;
}

export interface OmniMenuActionHandle {
  readonly isConnected: () => boolean;
  update(patch: OmniMenuActionUpdate): void;
}

export interface OmniMenuActionItem {
  id: string;
  label: string;
  icon?: string;
  iconHTML?: string;
  disabled?: boolean;
  checked?: boolean;
  submenu?: never;
  onMount?: (handle: OmniMenuActionHandle) => void;
  run?: () => void | Promise<void>;
}

export interface OmniMenuSubmenuItem {
  id: string;
  label: string;
  icon?: string;
  iconHTML?: string;
  disabled?: boolean;
  checked?: never;
  submenu: readonly OmniMenuItem[];
  run?: never;
}

export type OmniMenuItem = OmniMenuActionItem | OmniMenuSubmenuItem;

export type MenuProvider = (context: HostMenuContext) => readonly OmniMenuItem[];

export interface HostMenuItemSpec {
  id?: string;
  label: string;
  icon?: string;
  iconHTML?: string;
  disabled?: boolean;
  bind?: (element: HTMLElement) => void;
  click?: () => void;
  submenu?: HostMenuItemSpec[];
}

export interface HostMenu {
  addItem(item: HostMenuItemSpec): unknown;
}

const OMNIKIT_MENU_PREFIX = "[OmniKit] ";

interface Entry {
  owner: string;
  id: string;
  location: MenuLocation;
  scope: FeatureScope;
  provider: MenuProvider;
  matcher?: MenuMatcher;
}

function applyCheckboxState(element: HTMLElement, checked: boolean): void {
  element.classList?.add("omnikit-checkbox-menu-item");
  element.setAttribute?.("role", "menuitemcheckbox");
  element.setAttribute?.("aria-checked", String(checked));
  if (
    typeof document !== "undefined" &&
    typeof document.createElement === "function" &&
    typeof element.appendChild === "function"
  ) {
    const existing = typeof element.querySelector === "function"
      ? element.querySelector(".omnikit-menu-checkbox")
      : null;
    if (!existing) {
      const checkbox = document.createElement("span");
      checkbox.className = "omnikit-menu-checkbox";
      checkbox.setAttribute("aria-hidden", "true");
      element.appendChild(checkbox);
    }
  }
}

function stripOmniKitMenuPrefix(rawLabel: string): string {
  return rawLabel.startsWith(OMNIKIT_MENU_PREFIX)
    ? rawLabel.slice(OMNIKIT_MENU_PREFIX.length)
    : rawLabel;
}

function isSubmenuItem(item: OmniMenuItem): item is OmniMenuSubmenuItem {
  return Array.isArray((item as OmniMenuSubmenuItem).submenu);
}

/**
 * @design This class only owns business menu contributions. It never creates the OmniKit
 * top-bar icon and never listens to host events; `MenuRouter` is the host adapter.
 * @invariant A contribution is rendered only while its scope is active and its owner is
 * runtime-running. Configuration alone never authorizes an action.
 * @invariant Contribution identity is `location/owner/id`: one feature may legitimately
 * expose the same action id in several host menus.
 * @safety Entries leave the registry when their scope expires, and an already-open host
 * menu re-checks authorization on click (both top-level and nested submenu items).
 */
export class MenuRegistry {
  private readonly entries: Entry[] = [];

  constructor(
    private readonly isFeatureRunning: (id: string) => boolean,
    private readonly reportError: (error: unknown) => void,
    private readonly logger?: Logger,
    private readonly notifyInactive?: () => void,
  ) {}

  contribute(
    scope: FeatureScope,
    owner: string,
    location: MenuLocation,
    id: string,
    provider: MenuProvider,
    matcherOrOptions?: MenuMatcher | { matcher?: MenuMatcher },
  ): void {
    if (!scope.active) return;
    if (this.entries.some(entry => entry.location === location && entry.owner === owner && entry.id === id)) {
      this.reportError(new Error(`菜单项重复：${location}/${owner}/${id}`));
      return;
    }
    const matcher = typeof matcherOrOptions === "function"
      ? matcherOrOptions
      : matcherOrOptions?.matcher;
    const entry: Entry = { scope, owner, location, id, provider, matcher };
    this.entries.push(entry);
    scope.own(() => {
      const index = this.entries.indexOf(entry);
      if (index >= 0) this.entries.splice(index, 1);
    });
  }

  private buildHostMenuItem(
    entry: Entry,
    location: MenuLocation,
    item: OmniMenuItem,
    isTopLevel: boolean,
    idPrefix: string,
  ): HostMenuItemSpec | undefined {
    let currentDisabled = item.disabled === true;
    let currentCleanLabel = stripOmniKitMenuPrefix(item.label);
    const shouldPrefix = isTopLevel && location !== "topbar";
    const formatLabel = (clean: string) => (shouldPrefix ? `${OMNIKIT_MENU_PREFIX}${clean}` : clean);
    const label = formatLabel(currentCleanLabel);
    const fullId = `${idPrefix}-${item.id}`;

    if (isSubmenuItem(item)) {
      const childItems: HostMenuItemSpec[] = [];
      for (const child of item.submenu) {
        const built = this.buildHostMenuItem(entry, location, child, false, fullId);
        if (built) childItems.push(built);
      }
      if (childItems.length === 0) return undefined;
      return {
        id: fullId,
        label,
        icon: item.icon,
        iconHTML: item.iconHTML,
        disabled: currentDisabled,
        submenu: childItems,
      };
    }

    const bind = item.checked !== undefined || item.onMount !== undefined
      ? (element: HTMLElement) => {
        if (item.checked !== undefined) {
          applyCheckboxState(element, item.checked);
        }
        if (item.onMount) {
          const isElementAlive = () =>
            entry.scope.active
            && this.isFeatureRunning(entry.owner)
            && (element as { isConnected?: boolean } | null | undefined)?.isConnected !== false;
          const handle: OmniMenuActionHandle = {
            isConnected: isElementAlive,
            update: (patch: OmniMenuActionUpdate) => {
              if (!isElementAlive()) return;
              if (typeof patch.disabled === "boolean") {
                currentDisabled = patch.disabled;
                if (patch.disabled) {
                  element.setAttribute?.("disabled", "disabled");
                } else {
                  element.removeAttribute?.("disabled");
                }
              }
              if (typeof patch.label === "string") {
                currentCleanLabel = stripOmniKitMenuPrefix(patch.label);
                const labelEl = typeof element.querySelector === "function"
                  ? element.querySelector(".b3-menu__label")
                  : null;
                if (labelEl) {
                  labelEl.textContent = formatLabel(currentCleanLabel);
                }
              }
              if (typeof patch.icon === "string") {
                const useEl = typeof element.querySelector === "function"
                  ? element.querySelector(".b3-menu__icon use")
                  : null;
                if (useEl) {
                  useEl.setAttribute?.("xlink:href", `#${patch.icon}`);
                }
              }
              if (typeof patch.checked === "boolean") {
                applyCheckboxState(element, patch.checked);
              }
            },
          };
          try {
            item.onMount(handle);
          } catch (error) {
            this.reportError(error);
          }
        }
      }
      : undefined;
    return {
      id: fullId,
      label,
      icon: item.icon,
      iconHTML: item.iconHTML,
      disabled: currentDisabled,
      ...(bind ? { bind } : {}),
      click: () => {
        this.logger?.debug("点击菜单项", {
          owner: entry.owner,
          location,
          itemId: item.id,
          label: currentCleanLabel,
          active: entry.scope.active,
          running: this.isFeatureRunning(entry.owner),
          disabled: currentDisabled,
        });
        // @invariant An already-open menu may outlive the contribution.
        if (!entry.scope.active || !this.isFeatureRunning(entry.owner)) {
          this.notifyInactive?.();
          return;
        }
        if (currentDisabled || !item.run) return;
        try {
          Promise.resolve(item.run()).catch(error => this.reportError(error));
        } catch (error) {
          this.reportError(error);
        }
      },
    };
  }

  /** Every host menu expansion reads live state; no menu DOM is cached. */
  render(location: MenuLocation, host: HostMenu, context: HostMenuContext): number {
    let declared = 0;
    let rendered = 0;
    const skippedFor: string[] = [];

    const selectedDocumentIDs = context.selectedDocumentIDs ?? (context.rootID ? [context.rootID] : []);
    const selectedDocumentCount = context.selectedDocumentCount ?? selectedDocumentIDs.length;
    const normalizedContext: HostMenuContext = {
      ...context,
      selectedDocumentIDs,
      selectedDocumentCount,
    };

    for (const entry of [...this.entries]) {
      if (entry.location !== location) continue;
      declared++;
      if (!entry.scope.active) { skippedFor.push(`${entry.owner}：功能作用域已停用`); continue; }
      if (!this.isFeatureRunning(entry.owner)) { skippedFor.push(`${entry.owner}：功能未运行`); continue; }
      if (entry.matcher) {
        let matched = false;
        try {
          matched = entry.matcher(normalizedContext);
        } catch (error) {
          this.reportError(error);
          skippedFor.push(`${entry.owner}：Matcher 抛错`);
          continue;
        }
        if (!matched) {
          skippedFor.push(`${entry.owner}：Matcher 条件不满足`);
          continue;
        }
      }

      let items: readonly OmniMenuItem[];
      try { items = entry.provider(normalizedContext); }
      catch (error) { this.reportError(error); continue; }

      for (const item of items) {
        const spec = this.buildHostMenuItem(entry, location, item, true, `omnikit-${entry.owner}`);
        if (!spec) continue;
        rendered++;
        host.addItem(spec);
      }
    }
    this.logger?.debug("菜单绘制完成", {
      location,
      声明项数: declared,
      绘制项数: rendered,
      跳过项: skippedFor,
      rootID: normalizedContext.rootID,
      hasImage: Boolean(normalizedContext.imageURL),
    });
    return rendered;
  }
}
