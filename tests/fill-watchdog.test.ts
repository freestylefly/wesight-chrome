import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import { FillWatchdog } from "~lib/fill-watchdog"

describe("FillWatchdog", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  test("gives up on a fill that stays quiet for the whole idle window", () => {
    const onIdle = vi.fn()
    const watchdog = new FillWatchdog(onIdle, 1_000)
    watchdog.arm("task", "csdn", 7)
    vi.advanceTimersByTime(999)
    expect(onIdle).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onIdle).toHaveBeenCalledWith("task", "csdn", 7)
  })

  test("restarts the countdown whenever the filling tab sends a message", () => {
    const onIdle = vi.fn()
    const watchdog = new FillWatchdog(onIdle, 1_000)
    watchdog.arm("task", "csdn", 7)
    watchdog.arm("task", "juejin", 8)
    vi.advanceTimersByTime(800)
    watchdog.touch(7)
    vi.advanceTimersByTime(800)
    expect(onIdle).toHaveBeenCalledTimes(1)
    expect(onIdle).toHaveBeenCalledWith("task", "juejin", 8)
    vi.advanceTimersByTime(200)
    expect(onIdle).toHaveBeenCalledWith("task", "csdn", 7)
  })

  test("stops watching once the fill settles or its tab closes", () => {
    const onIdle = vi.fn()
    const watchdog = new FillWatchdog(onIdle, 1_000)
    watchdog.arm("task", "csdn", 7)
    watchdog.arm("task", "juejin", 8)
    watchdog.clear("task", "csdn")
    watchdog.clearTab(8)
    vi.advanceTimersByTime(5_000)
    expect(onIdle).not.toHaveBeenCalled()
  })
})
