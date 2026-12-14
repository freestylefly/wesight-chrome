import type { PlatformId } from "~types/protocol"

/**
 * Remembers that a retry is running so a second trigger for the same platform
 * (the page's own retry and the permissions.onAdded retry) does not open a
 * second editor tab. A retry that fails must call `release` so the user can
 * try again at once.
 */
export class RetryDedup {
  private readonly started = new Map<string, number>()

  constructor(private readonly windowMs: number) {}

  /** Returns false when the same key started less than `windowMs` ago. */
  begin(key: string, now = Date.now()): boolean {
    const last = this.started.get(key)
    if (last !== undefined && now - last < this.windowMs) return false
    this.started.set(key, now)
    return true
  }

  release(key: string): void {
    this.started.delete(key)
  }
}

/**
 * Counts how often an adapter asks to reopen the same editor URL. The count
 * restarts whenever the platform reaches its editor (a result without
 * editorPending) or the user retries.
 */
export class EditorRedirectCounter {
  private readonly counts = new Map<string, { url: string; count: number }>()

  constructor(private readonly limit: number) {}

  /** Records one editorPending hop; true once the same URL repeats past the limit. */
  repeated(key: string, url: string): boolean {
    const previous = this.counts.get(key)
    const count = previous?.url === url ? previous.count + 1 : 1
    this.counts.set(key, { url, count })
    return count > this.limit
  }

  reset(key: string): void {
    this.counts.delete(key)
  }
}

/** A 授权并重试 click whose permission prompt may close the page that asked. */
export interface GrantRetryIntent {
  taskId: string
  platformId: PlatformId
  at: number
}

export const GRANT_RETRY_TTL_MS = 2 * 60_000

/** Adds an intent, replacing an older one for the same task and platform and dropping expired ones. */
export function addGrantRetry(list: readonly GrantRetryIntent[] | null, intent: GrantRetryIntent): GrantRetryIntent[] {
  return [
    ...(list ?? []).filter(item => intent.at - item.at < GRANT_RETRY_TTL_MS
      && !(item.taskId === intent.taskId && item.platformId === intent.platformId)),
    intent
  ]
}

/** Intents still fresh at `now`; the caller clears the stored list after taking them. */
export function freshGrantRetries(list: readonly GrantRetryIntent[] | null, now: number): GrantRetryIntent[] {
  return (list ?? []).filter(item => now - item.at < GRANT_RETRY_TTL_MS)
}
