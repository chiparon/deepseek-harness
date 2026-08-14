/**
 * Bounded multi-producer, single-consumer queue for UI-local messages. The
 * queue knows only admission and optional key-based coalescing; message
 * meaning and reduction stay with the owning UI loop.
 * @module @deepseek-ai/dsh-tui/chat/ui-message-queue
 */

/** Stable identity for one explicitly coalescible stream of UI updates. */
export type UiMessageCoalescingKey = string | number | symbol

/**
 * Combine one admitted update with a newer update for the same key.
 * @param current - value already occupying the key's queue position.
 * @param incoming - newer value sent for that key.
 * @returns the single value retained at the existing queue position.
 */
export type UiMessageMerger<T> = (current: T, incoming: T) => T

/** Result returned by the queue's sole consumer. */
export type UiMessageReceiveResult<T> =
  | { readonly done: false; readonly value: T }
  | { readonly done: true }

/** The single receive capability issued for a {@link UiMessageQueue}. */
export interface UiMessageConsumer<T> {
  /**
   * Receive the next admitted value, waiting when the queue is empty.
   * @returns the next value, or `done` after a closed queue has drained.
   */
  receive(): Promise<UiMessageReceiveResult<T>>
}

interface QueueEntry<T> {
  value: T
  readonly key: UiMessageCoalescingKey | undefined
}

interface ReceiveWaiter<T> {
  readonly settle: (result: UiMessageReceiveResult<T>) => void
}

/**
 * Bounded single-consumer queue with synchronous admission and explicit
 * key-based coalescing.
 *
 * Plain {@link UiMessageQueue.trySend} calls always occupy their own FIFO slot.
 * {@link UiMessageQueue.trySendCoalesced} may replace or merge only a value
 * sent with the same key, retaining that key's original FIFO position. Full
 * queues reject immediately, so synchronous producers cannot create an
 * unbounded waiter list; the caller must define its drop, catch-up, or fatal
 * overflow policy. Exactly one consumer capability can be claimed.
 */
export class UiMessageQueue<T> {
  private readonly capacity: number
  private readonly entries: Array<QueueEntry<T>> = []
  private readonly queuedByKey = new Map<UiMessageCoalescingKey, QueueEntry<T>>()
  private consumerClaimed = false
  private receiveWaiter: ReceiveWaiter<T> | undefined
  private closed = false

  /**
   * Create a queue with a fixed number of admitted values.
   * @param capacity - positive integer count of queue slots.
   */
  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError('UiMessageQueue capacity must be a positive integer')
    }
    this.capacity = capacity
  }

  /** Whether this queue rejects new admissions. */
  get isClosed(): boolean {
    return this.closed
  }

  /**
   * Try to admit one non-coalescible value without creating a waiting sender.
   * This is the safe ingress for synchronous producers that cannot observe a
   * backpressure promise: `false` requires the caller's explicit overflow
   * policy.
   * @param value - value to admit immediately.
   * @returns whether the value was delivered or queued immediately.
   */
  trySend(value: T): boolean {
    return this.tryAdmit({ value, key: undefined })
  }

  /**
   * Try to admit or fold one coalescible value without creating a waiting
   * sender. A matching queued value can still update while the queue is full.
   * @param key - stable identity shared only by updates safe to coalesce.
   * @param value - newer value for that identity.
   * @param merge - optional combiner; omission replaces the retained value.
   * @returns whether the value was folded, delivered, or queued immediately.
   * @throws Any error raised by `merge`; the admitted value stays unchanged.
   */
  trySendCoalesced(key: UiMessageCoalescingKey, value: T, merge?: UiMessageMerger<T>): boolean {
    if (this.closed) return false

    const queued = this.queuedByKey.get(key)
    if (queued !== undefined) {
      queued.value = merge === undefined ? value : merge(queued.value, value)
      return true
    }

    return this.tryAdmit({ value, key })
  }

  /**
   * Claim the queue's only receive capability. The capability is permanent so
   * reducer ownership cannot move silently during the queue lifecycle.
   * @returns the sole consumer capability.
   */
  claimConsumer(): UiMessageConsumer<T> {
    if (this.consumerClaimed) throw new Error('UiMessageQueue already has a consumer')
    this.consumerClaimed = true
    return Object.freeze({ receive: () => this.receive() })
  }

  /**
   * Stop new admissions. A waiting receiver settles `done`; already admitted
   * values remain available in FIFO order.
   */
  close(): void {
    if (this.closed) return
    this.closed = true

    if (this.receiveWaiter !== undefined) {
      const { settle } = this.receiveWaiter
      this.receiveWaiter = undefined
      settle({ done: true })
    }
  }

  /** Immediate admission with a hard queue-capacity bound. */
  private tryAdmit(entry: QueueEntry<T>): boolean {
    if (this.closed) return false

    if (this.receiveWaiter !== undefined) {
      const { settle } = this.receiveWaiter
      this.receiveWaiter = undefined
      settle({ done: false, value: entry.value })
      return true
    }

    if (this.entries.length >= this.capacity) return false
    this.enqueue(entry)
    return true
  }

  private enqueue(entry: QueueEntry<T>): void {
    this.entries.push(entry)
    if (entry.key !== undefined) this.queuedByKey.set(entry.key, entry)
  }

  private receive(): Promise<UiMessageReceiveResult<T>> {
    const entry = this.entries.shift()
    if (entry !== undefined) {
      if (entry.key !== undefined && this.queuedByKey.get(entry.key) === entry) {
        this.queuedByKey.delete(entry.key)
      }
      return Promise.resolve({ done: false, value: entry.value })
    }

    if (this.closed) return Promise.resolve({ done: true })
    if (this.receiveWaiter !== undefined) {
      return Promise.reject(new Error('UiMessageQueue consumer already has a pending receive'))
    }
    return new Promise((resolve) => {
      this.receiveWaiter = { settle: resolve }
    })
  }
}
