import type { PlatformId } from "~types/protocol"

/**
 * How long a platform may stay in "filling" without any message from its tab
 * (progress, asset reads, diagnostics) before the fill is given up.
 */
export const FILL_IDLE_TIMEOUT_MS = 10 * 60_000

interface Watch {
  taskId: string
  platformId: PlatformId
  tabId: number
  timer: ReturnType<typeof setTimeout>
}

/**
 * Gives up on a fill that stops making progress, so it cannot hold one of the
 * limited concurrent tab slots forever and starve the queued platforms. Every
 * message from the tab restarts the countdown, so a long upload that keeps
 * reporting is never cut off.
 */
export class FillWatchdog {
  private readonly watches = new Map<string, Watch>()

  constructor(
    private readonly onIdle: (taskId: string, platformId: PlatformId, tabId: number) => void,
    private readonly idleMs = FILL_IDLE_TIMEOUT_MS
  ) {}

  arm(taskId: string, platformId: PlatformId, tabId: number): void {
    this.clear(taskId, platformId)
    const key = `${taskId}:${platformId}`
    const timer = setTimeout(() => {
      this.watches.delete(key)
      this.onIdle(taskId, platformId, tabId)
    }, this.idleMs)
    this.watches.set(key, { taskId, platformId, tabId, timer })
  }

  /** Restarts the countdown of every fill running in this tab. */
  touch(tabId: number): void {
    for (const watch of Array.from(this.watches.values())) {
      if (watch.tabId === tabId) this.arm(watch.taskId, watch.platformId, watch.tabId)
    }
  }

  clear(taskId: string, platformId: PlatformId): void {
    const key = `${taskId}:${platformId}`
    const watch = this.watches.get(key)
    if (!watch) return
    clearTimeout(watch.timer)
    this.watches.delete(key)
  }

  clearTab(tabId: number): void {
    for (const watch of Array.from(this.watches.values())) {
      if (watch.tabId === tabId) this.clear(watch.taskId, watch.platformId)
    }
  }
}
