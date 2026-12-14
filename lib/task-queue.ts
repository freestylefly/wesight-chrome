import type { TaskSummary } from "~lib/storage"
import { PLATFORM_IDS, type PlatformId, type PlatformTaskStatus } from "~types/protocol"

/**
 * Maximum number of platform tabs actively opening or filling at once.
 * Opening 10–28 heavy SPA tabs simultaneously triggers Chrome background-tab
 * throttling and causes false timeouts on slow editors.
 */
export const DEFAULT_TASK_CONCURRENCY = 4

export function isActivePlatformStatus(status: PlatformTaskStatus): boolean {
  return status === "opening" || status === "filling"
}

export function isSettledPlatformStatus(status: PlatformTaskStatus): boolean {
  return status === "ready" || status === "failed" || status === "login_required" || status === "cancelled"
}

export function taskTargets(summary: TaskSummary): PlatformId[] {
  if (summary.targets?.length) return summary.targets
  return PLATFORM_IDS.filter(platformId => summary.platforms[platformId].status !== "cancelled")
}

/**
 * Select the next queued platforms that can start without exceeding `limit`
 * concurrent active (opening/filling) platform tabs.
 */
export function selectNextQueuedPlatforms(
  summary: TaskSummary,
  limit = DEFAULT_TASK_CONCURRENCY
): PlatformId[] {
  const targets = taskTargets(summary)
  const maxActive = Math.max(1, Math.floor(limit))
  const activeCount = targets.filter(platformId => isActivePlatformStatus(summary.platforms[platformId].status)).length
  const available = Math.max(0, maxActive - activeCount)
  if (available === 0) return []
  return targets.filter(platformId => summary.platforms[platformId].status === "queued").slice(0, available)
}

/**
 * Atomically claim the next queued platforms in `summary` by transitioning
 * them to `"opening"` before creating tabs, so overlapping queue pumps never
 * exceed `limit` or open the same platform twice.
 */
export function claimNextQueuedPlatforms(
  summary: TaskSummary,
  limit = DEFAULT_TASK_CONCURRENCY,
  openingMessage = "正在打开编辑页",
  queuedMessage = "排队等待中"
): PlatformId[] {
  const next = selectNextQueuedPlatforms(summary, limit)
  for (const platformId of next) {
    summary.platforms[platformId] = {
      ...summary.platforms[platformId],
      status: "opening",
      message: openingMessage
    }
  }
  for (const platformId of taskTargets(summary)) {
    const state = summary.platforms[platformId]
    if (state.status === "queued" && !state.message) {
      summary.platforms[platformId] = { ...state, message: queuedMessage }
    }
  }
  return next
}
