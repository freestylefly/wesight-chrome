import type { TaskSummary } from "~lib/storage"
import {
  claimNextQueuedPlatforms,
  DEFAULT_TASK_CONCURRENCY,
  isActivePlatformStatus,
  isSettledPlatformStatus,
  selectNextQueuedPlatforms
} from "~lib/task-queue"
import { createInitialPlatformStates, type PlatformId, type PlatformTaskStatus } from "~types/protocol"

function makeSummary(targets: PlatformId[]): TaskSummary {
  const now = new Date().toISOString()
  return {
    taskId: "queue-task",
    title: "并发队列测试",
    startedAt: now,
    updatedAt: now,
    targets,
    bridge: { baseUrl: "" },
    platforms: createInitialPlatformStates(targets)
  }
}

const MANY_TARGETS: PlatformId[] = [
  "zhihu",
  "csdn",
  "juejin",
  "bilibili-article",
  "toutiao",
  "weibo-article",
  "weixin-article",
  "baijiahao-article",
  "netease-article",
  "douyin-article",
  "smzdm-article",
  "dongchedi-article"
]

describe("task tab concurrency queue", () => {
  test("claims all targets immediately when target count fits within the concurrency limit", () => {
    const summary = makeSummary(["zhihu", "csdn", "juejin"])
    const claimed = claimNextQueuedPlatforms(summary)

    expect(claimed).toEqual(["zhihu", "csdn", "juejin"])
    expect(summary.platforms.zhihu.status).toBe("opening")
    expect(summary.platforms.csdn.status).toBe("opening")
    expect(summary.platforms.juejin.status).toBe("opening")
    expect(selectNextQueuedPlatforms(summary)).toEqual([])
  })

  test("caps active tabs at DEFAULT_TASK_CONCURRENCY and keeps remaining targets queued with user-visible status", () => {
    const summary = makeSummary(MANY_TARGETS)
    const firstBatch = claimNextQueuedPlatforms(summary)

    expect(firstBatch).toHaveLength(DEFAULT_TASK_CONCURRENCY)
    expect(firstBatch).toEqual(MANY_TARGETS.slice(0, 4))
    for (const id of firstBatch) {
      expect(summary.platforms[id].status).toBe("opening")
      expect(summary.platforms[id].message).toBe("正在打开编辑页")
    }
    for (const id of MANY_TARGETS.slice(4)) {
      expect(summary.platforms[id].status).toBe("queued")
      expect(summary.platforms[id].message).toBe("排队等待中")
    }
    // An overlapping pump while all 4 slots are active must not launch extra tabs.
    expect(claimNextQueuedPlatforms(summary)).toEqual([])
  })

  test("counts both opening and filling as active and refills slots as platforms settle", () => {
    const summary = makeSummary(MANY_TARGETS.slice(0, 8))
    claimNextQueuedPlatforms(summary)
    summary.platforms.zhihu.status = "filling"
    summary.platforms.csdn.status = "filling"
    expect(claimNextQueuedPlatforms(summary)).toEqual([])

    // Each settled status frees one slot for the next queued platform.
    const settlements: Array<[PlatformId, PlatformTaskStatus, PlatformId]> = [
      ["zhihu", "ready", "toutiao"],
      ["csdn", "failed", "weibo-article"],
      ["juejin", "login_required", "weixin-article"],
      ["bilibili-article", "cancelled", "baijiahao-article"]
    ]
    for (const [doneId, status, expectedNext] of settlements) {
      expect(isSettledPlatformStatus(status)).toBe(true)
      expect(isActivePlatformStatus(status)).toBe(false)
      summary.platforms[doneId].status = status
      expect(claimNextQueuedPlatforms(summary)).toEqual([expectedNext])
      expect(summary.platforms[expectedNext].status).toBe("opening")
    }
    expect(claimNextQueuedPlatforms(summary)).toEqual([])
  })

  test("drains a 12-platform sync without ever exceeding max concurrent active tabs", () => {
    const summary = makeSummary(MANY_TARGETS)
    const openedOrder: PlatformId[] = []
    let maxConcurrent = 0

    const recordConcurrency = () => {
      const active = MANY_TARGETS.filter(id => isActivePlatformStatus(summary.platforms[id].status)).length
      maxConcurrent = Math.max(maxConcurrent, active)
    }

    openedOrder.push(...claimNextQueuedPlatforms(summary))
    recordConcurrency()

    for (const id of MANY_TARGETS) {
      expect(summary.platforms[id].status).toBe("opening")
      summary.platforms[id].status = "filling"
      recordConcurrency()
      summary.platforms[id].status = "ready"
      openedOrder.push(...claimNextQueuedPlatforms(summary))
      recordConcurrency()
    }

    expect(maxConcurrent).toBe(DEFAULT_TASK_CONCURRENCY)
    expect(openedOrder).toEqual(MANY_TARGETS)
    expect(MANY_TARGETS.every(id => summary.platforms[id].status === "ready")).toBe(true)
  })
})
