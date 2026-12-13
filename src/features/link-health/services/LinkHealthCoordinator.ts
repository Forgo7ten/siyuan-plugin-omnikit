import type { ScanRequest, ScanResult } from "../model/types.ts";

export interface PendingScanTrigger {
  readonly requestId: number;
  readonly request: ScanRequest;
}

type TriggerListener = (trigger: PendingScanTrigger) => void;

export class LinkHealthCoordinator {
  private nextRequestId = 0;
  private pendingTrigger: PendingScanTrigger | null = null;
  private lastResult: ScanResult | null = null;
  private readonly listeners = new Set<TriggerListener>();

  triggerScan(request: ScanRequest): PendingScanTrigger {
    const trigger: PendingScanTrigger = {
      requestId: ++this.nextRequestId,
      request,
    };
    this.pendingTrigger = trigger;
    for (const listener of this.listeners) {
      listener(trigger);
    }
    return trigger;
  }

  consumePendingTrigger(lastHandledId: number): PendingScanTrigger | null {
    if (!this.pendingTrigger || this.pendingTrigger.requestId <= lastHandledId) {
      return null;
    }
    const trigger = this.pendingTrigger;
    this.pendingTrigger = null;
    return trigger;
  }

  markHandled(requestId: number): void {
    if (this.pendingTrigger && this.pendingTrigger.requestId <= requestId) {
      this.pendingTrigger = null;
    }
  }

  subscribe(listener: TriggerListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getLastResult(): ScanResult | null {
    return this.lastResult;
  }

  setLastResult(result: ScanResult | null): void {
    this.lastResult = result;
  }
}

const coordinators = new WeakMap<object, LinkHealthCoordinator>();

export function linkHealthCoordinatorFor(pluginKey: object): LinkHealthCoordinator {
  let coordinator = coordinators.get(pluginKey);
  if (!coordinator) {
    coordinator = new LinkHealthCoordinator();
    coordinators.set(pluginKey, coordinator);
  }
  return coordinator;
}
