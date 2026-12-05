import { describe, expect, test } from "vitest"

import { addGrantRetry, EditorRedirectCounter, freshGrantRetries, GRANT_RETRY_TTL_MS, RetryDedup } from "~lib/retry-state"

describe("RetryDedup", () => {
  test("blocks a second retry inside the window", () => {
    const dedup = new RetryDedup(3_000)
    expect(dedup.begin("t:x-post", 1_000)).toBe(true)
    expect(dedup.begin("t:x-post", 2_000)).toBe(false)
    expect(dedup.begin("t:x-post", 4_001)).toBe(true)
  })

  test("lets the user retry at once after a retry that failed early", () => {
    const dedup = new RetryDedup(3_000)
    expect(dedup.begin("t:x-post", 1_000)).toBe(true)
    dedup.release("t:x-post")
    expect(dedup.begin("t:x-post", 1_500)).toBe(true)
  })
})

describe("EditorRedirectCounter", () => {
  test("fails only when the same URL repeats past the limit", () => {
    const counter = new EditorRedirectCounter(2)
    expect(counter.repeated("t:x-post", "https://x.com/compose/post")).toBe(false)
    expect(counter.repeated("t:x-post", "https://x.com/compose/post")).toBe(false)
    expect(counter.repeated("t:x-post", "https://x.com/compose/post")).toBe(true)
  })

  test("starts over after the platform reaches its editor", () => {
    const counter = new EditorRedirectCounter(2)
    counter.repeated("t:x-post", "https://x.com/compose/post")
    counter.repeated("t:x-post", "https://x.com/compose/post")
    counter.reset("t:x-post")
    expect(counter.repeated("t:x-post", "https://x.com/compose/post")).toBe(false)
    expect(counter.repeated("t:x-post", "https://x.com/compose/post")).toBe(false)
  })
})

describe("grant retry intents", () => {
  test("keeps one intent per task and platform and drops expired ones", () => {
    const old = { taskId: "old", platformId: "bilibili-post" as const, at: 0 }
    const first = { taskId: "t", platformId: "bilibili-post" as const, at: GRANT_RETRY_TTL_MS }
    const again = { ...first, at: GRANT_RETRY_TTL_MS + 10 }
    expect(addGrantRetry([old, first], again)).toEqual([again])
  })

  test("returns nothing when no 授权并重试 click recorded an intent", () => {
    expect(freshGrantRetries(null, 1_000)).toEqual([])
    expect(freshGrantRetries([{ taskId: "t", platformId: "bilibili-post", at: 0 }], GRANT_RETRY_TTL_MS)).toEqual([])
  })
})
