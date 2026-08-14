import { describe, expect, it } from 'vitest'
import { UiMessageQueue } from '../src/chat/ui-message-queue.ts'

describe('UiMessageQueue', () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects invalid capacity %s', (capacity) => {
    expect(() => new UiMessageQueue(capacity)).toThrow('capacity must be a positive integer')
  })

  it('keeps every semantic message in FIFO order', async () => {
    const queue = new UiMessageQueue<string>(3)
    const consumer = queue.claimConsumer()

    expect(queue.trySend('session:first')).toBe(true)
    expect(queue.trySend('session:first')).toBe(true)
    expect(queue.trySend('semantic:last')).toBe(true)

    await expect(consumer.receive()).resolves.toEqual({ done: false, value: 'session:first' })
    await expect(consumer.receive()).resolves.toEqual({ done: false, value: 'session:first' })
    await expect(consumer.receive()).resolves.toEqual({ done: false, value: 'semantic:last' })
  })

  it('replaces only an explicitly coalesced key and retains its FIFO position', async () => {
    const queue = new UiMessageQueue<string>(2)
    const consumer = queue.claimConsumer()

    expect(queue.trySendCoalesced('status', 'status:old')).toBe(true)
    expect(queue.trySend('session:event')).toBe(true)
    expect(queue.trySendCoalesced('status', 'status:new')).toBe(true)

    await expect(consumer.receive()).resolves.toEqual({ done: false, value: 'status:new' })
    await expect(consumer.receive()).resolves.toEqual({ done: false, value: 'session:event' })
  })

  it('batches a coalesced key with its caller-provided merger', async () => {
    const queue = new UiMessageQueue<string>(1)
    const consumer = queue.claimConsumer()
    const append = (current: string, incoming: string): string => current + incoming

    expect(queue.trySendCoalesced('chunks', 'a', append)).toBe(true)
    expect(queue.trySendCoalesced('chunks', 'b', append)).toBe(true)
    expect(queue.trySendCoalesced('chunks', 'c', append)).toBe(true)

    await expect(consumer.receive()).resolves.toEqual({ done: false, value: 'abc' })
  })

  it('reports immediate overflow without retaining a synchronous sender', async () => {
    const queue = new UiMessageQueue<string>(1)
    const consumer = queue.claimConsumer()
    expect(queue.trySend('head')).toBe(true)
    expect(queue.trySend('overflow')).toBe(false)

    await expect(consumer.receive()).resolves.toEqual({ done: false, value: 'head' })
    const waiting = consumer.receive()
    expect(queue.trySend('later')).toBe(true)
    await expect(waiting).resolves.toEqual({ done: false, value: 'later' })
  })

  it('coalesces an immediate update in place while rejecting an unrelated full-queue value', async () => {
    const queue = new UiMessageQueue<string>(1)
    const consumer = queue.claimConsumer()
    expect(queue.trySendCoalesced('status', 'old')).toBe(true)
    expect(queue.trySendCoalesced('status', 'new')).toBe(true)
    expect(queue.trySendCoalesced('render', 'render')).toBe(false)

    await expect(consumer.receive()).resolves.toEqual({ done: false, value: 'new' })
  })

  it('delivers directly to the sole waiting consumer', async () => {
    const queue = new UiMessageQueue<string>(1)
    const consumer = queue.claimConsumer()
    const received = consumer.receive()

    expect(queue.trySend('ready')).toBe(true)
    await expect(received).resolves.toEqual({ done: false, value: 'ready' })
  })

  it('rejects late admissions on close and drains admitted values', async () => {
    const queue = new UiMessageQueue<string>(1)
    const consumer = queue.claimConsumer()
    expect(queue.trySend('admitted')).toBe(true)

    queue.close()
    queue.close()

    expect(queue.isClosed).toBe(true)
    expect(queue.trySend('late')).toBe(false)
    expect(queue.trySendCoalesced('status', 'late')).toBe(false)
    await expect(consumer.receive()).resolves.toEqual({ done: false, value: 'admitted' })
    await expect(consumer.receive()).resolves.toEqual({ done: true })
  })

  it('settles a waiting receive when closed', async () => {
    const queue = new UiMessageQueue<string>(1)
    const consumer = queue.claimConsumer()
    const waiting = consumer.receive()

    queue.close()

    await expect(waiting).resolves.toEqual({ done: true })
  })

  it('issues one consumer and rejects concurrent receives', async () => {
    const queue = new UiMessageQueue<string>(1)
    const consumer = queue.claimConsumer()
    expect(() => queue.claimConsumer()).toThrow('already has a consumer')

    const waiting = consumer.receive()
    await expect(consumer.receive()).rejects.toThrow('already has a pending receive')
    queue.close()
    await expect(waiting).resolves.toEqual({ done: true })
  })

  it('keeps the admitted value when a merger fails', async () => {
    const queue = new UiMessageQueue<string>(1)
    const consumer = queue.claimConsumer()
    expect(queue.trySendCoalesced('status', 'stable')).toBe(true)

    expect(() => queue.trySendCoalesced('status', 'bad', () => {
      throw new Error('merge failed')
    })).toThrow('merge failed')

    await expect(consumer.receive()).resolves.toEqual({ done: false, value: 'stable' })
  })
})
