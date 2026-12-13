import { Dialog } from "siyuan";

export interface DialogLifecycleScope {
  readonly active: boolean;
  own(dispose: () => void): () => void;
}

export interface UnlinkConfirmDialogOptions {
  readonly title: string;
  readonly message: string;
  readonly confirmText: string;
  readonly cancelText: string;
}

export interface CopyableReportDialogOptions {
  readonly title: string;
  readonly hintText: string;
  readonly content: string;
}

export function openUnlinkBatchConfirmDialog(
  scope: DialogLifecycleScope,
  options: UnlinkConfirmDialogOptions,
): Promise<boolean> {
  if (!scope.active) return Promise.resolve(false);
  return new Promise<boolean>(resolve => {
    let settled = false;
    let release: () => void = () => undefined;
    let dialog: Dialog | undefined;

    const finish = (confirmed: boolean, fromDestroy = false) => {
      if (settled) return;
      settled = true;
      release();
      if (!fromDestroy) {
        dialog?.destroy?.();
      }
      resolve(confirmed);
    };

    dialog = new Dialog({
      title: options.title,
      content:
        '<div class="b3-dialog__content"><div class="ft__breakword omnikit-link-health-confirm-msg"></div></div>' +
        '<div class="b3-dialog__action">' +
        '<button type="button" class="b3-button b3-button--cancel omnikit-link-health-confirm-cancel"></button>' +
        '<div class="fn__space"></div>' +
        '<button type="button" class="b3-button b3-button--text omnikit-link-health-confirm-ok"></button>' +
        "</div>",
      width: "min(480px, 92vw)",
      destroyCallback: () => finish(false, true),
    });

    if (settled) return;
    release = scope.own(() => finish(false, false));

    const msgEl = dialog.element?.querySelector?.<HTMLElement>(".omnikit-link-health-confirm-msg");
    const cancelBtn = dialog.element?.querySelector?.<HTMLButtonElement>(".omnikit-link-health-confirm-cancel");
    const okBtn = dialog.element?.querySelector?.<HTMLButtonElement>(".omnikit-link-health-confirm-ok");
    if (!msgEl || !cancelBtn || !okBtn) {
      finish(false, false);
      return;
    }
    msgEl.textContent = options.message;
    cancelBtn.textContent = options.cancelText;
    okBtn.textContent = options.confirmText;
    cancelBtn.onclick = () => finish(false, false);
    okBtn.onclick = () => finish(true, false);
    cancelBtn.focus?.({ preventScroll: true });
  });
}

export function openCopyableReportDialog(
  scope: DialogLifecycleScope,
  options: CopyableReportDialogOptions,
): { close(): void } | undefined {
  if (!scope.active) return undefined;
  let closed = false;
  let release: () => void = () => undefined;

  const dialog = new Dialog({
    title: options.title,
    content:
      '<div class="b3-dialog__content">' +
      '<p class="omnikit-link-health-report-hint" style="margin:0 0 8px;font-size:12px;color:var(--b3-theme-on-surface);"></p>' +
      '<textarea class="b3-text-field fn__block omnikit-link-health-report-text" rows="12" readonly style="resize:vertical;font-family:var(--b3-font-family-code);font-size:12px;"></textarea>' +
      "</div>",
    width: "min(640px, 94vw)",
    destroyCallback: () => {
      if (closed) return;
      closed = true;
      release();
    },
  });

  release = scope.own(() => {
    if (!closed) {
      closed = true;
      dialog.destroy?.();
    }
  });

  const hintEl = dialog.element?.querySelector?.<HTMLElement>(".omnikit-link-health-report-hint");
  const textarea = dialog.element?.querySelector?.<HTMLTextAreaElement>(".omnikit-link-health-report-text");
  if (hintEl) hintEl.textContent = options.hintText;
  if (textarea) {
    textarea.value = options.content;
    textarea.onclick = () => textarea.select();
    textarea.focus();
    textarea.select();
  }

  return {
    close: () => {
      if (!closed) {
        closed = true;
        dialog.destroy?.();
        release();
      }
    },
  };
}

export interface LinkHealthFallbackDialogOptions {
  readonly title: string;
  readonly mountView: (target: HTMLElement) => () => void;
  readonly onClose?: () => void;
}

export function openLinkHealthFallbackDialog(
  scope: DialogLifecycleScope,
  options: LinkHealthFallbackDialogOptions,
): { close(): void } | undefined {
  if (!scope.active) return undefined;
  let closed = false;
  let release: () => void = () => undefined;
  let unmountView: (() => void) | undefined;

  const cleanup = (fromDestroy: boolean) => {
    if (closed) return;
    closed = true;
    release();
    const teardown = unmountView;
    unmountView = undefined;
    teardown?.();
    if (!fromDestroy) {
      dialog.destroy?.();
    }
    options.onClose?.();
  };

  const dialog = new Dialog({
    title: options.title,
    content:
      '<div class="b3-dialog__content" style="max-height:min(76vh, 680px);overflow:auto;">' +
      '<div class="omnikit-link-health-dialog-host"></div>' +
      "</div>",
    width: "min(520px, 94vw)",
    destroyCallback: () => cleanup(true),
  });

  if (closed) return undefined;
  const host = dialog.element?.querySelector?.<HTMLElement>(".omnikit-link-health-dialog-host");
  if (!host) {
    cleanup(false);
    return undefined;
  }

  release = scope.own(() => cleanup(false));
  unmountView = options.mountView(host);
  return {
    close: () => cleanup(false),
  };
}
