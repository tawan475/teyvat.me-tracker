import { describe, expect, it } from 'vitest'
import { encodeMarks, toBase64 } from '@gdt/shared'
import {
  MARK_FLUSH_MS,
  MARK_PRESS_MS,
  MARK_RETRY_MS,
  KEEPALIVE_PART,
  MarkQueue,
  changeLocalMark,
  changeLocalMarks,
  foundByKind,
  keepPendingMarks,
  localMarksKey,
  localMarksScene,
  markersNotFound,
  pendingMarksKey,
  readLocalMarks,
  takePendingMarks,
  writeLocalMarks,
  type Changes,
  type MarkTimers,
  type MarksStore,
} from '../map-marks'
import { markerGroup } from '../map-markers'

/** Timers run by hand: `advance(ms)` fires what falls due, in order. */
function fakeTimers() {
  let now = 0
  let next = 1
  const pending = new Map<number, { at: number; run: () => void }>()
  const timers: MarkTimers = {
    now: () => now,
    set(run, ms) {
      const id = next++
      pending.set(id, { at: now + ms, run })
      return id
    },
    clear(handle) {
      pending.delete(handle as number)
    },
  }
  return {
    timers,
    get waiting() {
      return pending.size
    },
    async advance(ms: number) {
      const end = now + ms
      for (;;) {
        const due = [...pending.entries()]
          .filter(([, t]) => t.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        pending.delete(due[0])
        now = due[1].at
        due[1].run()
        await new Promise((r) => setTimeout(r, 0))
      }
      now = end
      await new Promise((r) => setTimeout(r, 0))
    },
  }
}

/** Requests as sent; `fail` makes the next ones throw. */
function recorder() {
  const sent: { scene: number; add: number[]; remove: number[] }[] = []
  const keepalive: boolean[] = []
  let fail = false
  return {
    sent,
    keepalive,
    set fail(value: boolean) {
      fail = value
    },
    send: async (
      scene: number,
      add: number[],
      remove: number[],
      options: { keepalive: boolean } = { keepalive: false },
    ) => {
      keepalive.push(options.keepalive)
      if (fail) throw new Error('offline')
      sent.push({ scene, add, remove })
    },
  }
}

describe('MarkQueue', () => {
  it('saves ordinary changes together a minute after the first', async () => {
    const clock = fakeTimers()
    const server = recorder()
    const queue = new MarkQueue(server.send, clock.timers)
    queue.change(3, 10, true)
    await clock.advance(30_000)
    queue.change(3, 11, true)
    await clock.advance(29_999)
    expect(server.sent).toEqual([])
    await clock.advance(1)
    expect(server.sent).toEqual([{ scene: 3, add: [10, 11], remove: [] }])
    expect(queue.busy).toBe(false)
    expect(clock.waiting).toBe(0)
  })

  it('saves a press of the button within 2 s, presses in that window together', async () => {
    const clock = fakeTimers()
    const server = recorder()
    const queue = new MarkQueue(server.send, clock.timers)
    queue.change(3, 10, true)
    queue.change(3, 12, true, true)
    await clock.advance(1_000)
    queue.change(3, 10, false, true)
    await clock.advance(MARK_PRESS_MS - 1_000)
    expect(server.sent).toEqual([{ scene: 3, add: [12], remove: [10] }])
    expect(MARK_FLUSH_MS).toBe(60_000)
  })

  it('keeps the last change of a marker, and sends each scene apart', async () => {
    const clock = fakeTimers()
    const server = recorder()
    const queue = new MarkQueue(server.send, clock.timers)
    queue.change(3, 5, true)
    queue.change(3, 5, false)
    queue.change(3, 5, true)
    queue.change(7, 1, false)
    expect(await queue.flush()).toBe(true)
    expect(server.sent).toEqual([
      { scene: 3, add: [5], remove: [] },
      { scene: 7, add: [], remove: [1] },
    ])
  })

  it('keeps a failed batch under newer changes and tries again a minute later', async () => {
    const clock = fakeTimers()
    const server = recorder()
    const errors: unknown[] = []
    const queue = new MarkQueue(server.send, clock.timers, (cause) => errors.push(cause))
    queue.change(3, 1, true)
    queue.change(3, 2, true)
    server.fail = true
    expect(await queue.flush()).toBe(false)
    expect(errors).toHaveLength(1)
    // Shown as marked while it waits.
    expect([...queue.overlay(3, new Set([9]))].sort()).toEqual([1, 2, 9])
    queue.change(3, 2, false)
    // Failing again says nothing more.
    await clock.advance(MARK_FLUSH_MS)
    expect(errors).toHaveLength(1)
    server.fail = false
    await clock.advance(MARK_RETRY_MS)
    expect(server.sent).toEqual([{ scene: 3, add: [1], remove: [2] }])
    expect(queue.busy).toBe(false)
  })

  it('shows a change made while a request is on its way, then sends it', async () => {
    const clock = fakeTimers()
    let release: () => void = () => {}
    const sent: number[][] = []
    const queue = new MarkQueue(
      (_scene, add) =>
        new Promise<void>((resolve) => {
          sent.push(add)
          release = resolve
        }),
      clock.timers,
    )
    queue.change(3, 1, true)
    const first = queue.flush()
    queue.change(3, 2, true)
    expect([...queue.overlay(3, new Set())].sort()).toEqual([1, 2])
    const second = queue.flush()
    release()
    await first
    await new Promise((r) => setTimeout(r, 0))
    release()
    expect(await second).toBe(true)
    expect(sent).toEqual([[1], [2]])
  })

  it('splits a big batch into requests of the server limit', async () => {
    const server = recorder()
    const queue = new MarkQueue(server.send, fakeTimers().timers)
    for (let n = 1; n <= 12_000; n++) queue.change(3, n, true)
    await queue.flush()
    expect(server.sent.map((r) => r.add.length)).toEqual([5_000, 5_000, 2_000])
    expect(server.keepalive.every((k) => !k)).toBe(true)
  })

  it('takes a bulk mark as one change set and tells the progress of each request', async () => {
    const server = recorder()
    const clock = fakeTimers()
    const queue = new MarkQueue(server.send, clock.timers)
    queue.changeMany(
      3,
      Array.from({ length: 12_000 }, (_, i) => i + 1),
      true,
    )
    const steps: [number, number][] = []
    expect(await queue.flush({ progress: (done, total) => steps.push([done, total]) })).toBe(true)
    expect(server.sent.map((r) => r.add.length)).toEqual([5_000, 5_000, 2_000])
    expect(steps).toEqual([
      [5_000, 12_000],
      [10_000, 12_000],
      [12_000, 12_000],
    ])
    // Its undo: the same markers back, in one more set.
    queue.changeMany(3, [1, 2], false)
    await queue.flush()
    expect(server.sent.at(-1)).toEqual({ scene: 3, add: [], remove: [1, 2] })
  })

  it('resolves false when a bulk request fails, and keeps the changes for the retry', async () => {
    const server = recorder()
    const clock = fakeTimers()
    const queue = new MarkQueue(server.send, clock.timers)
    server.fail = true
    queue.changeMany(3, [1, 2, 3], true)
    expect(await queue.flush()).toBe(false)
    expect(queue.busy).toBe(true)
    server.fail = false
    await clock.advance(MARK_RETRY_MS)
    expect(server.sent).toEqual([{ scene: 3, add: [1, 2, 3], remove: [] }])
  })

  it('sends a flush on leaving the page as keepalive parts, all at once', async () => {
    let inFlight = 0
    let most = 0
    const parts: { size: number; keepalive: boolean }[] = []
    const queue = new MarkQueue(async (_scene, add, remove, { keepalive }) => {
      inFlight++
      most = Math.max(most, inFlight)
      parts.push({ size: add.length + remove.length, keepalive })
      await new Promise((r) => setTimeout(r, 1))
      inFlight--
    }, fakeTimers().timers)
    for (let n = 1; n <= 2_500; n++) queue.change(3, n, true)
    queue.change(5, 1, false)
    expect(await queue.flush({ keepalive: true })).toBe(true)
    expect(parts.map((p) => p.size)).toEqual([KEEPALIVE_PART, KEEPALIVE_PART, 500, 1])
    expect(parts.every((p) => p.keepalive)).toBe(true)
    // Started together: nothing waits on an answer the closing page may never see.
    expect(most).toBe(4)
  })

  it('keeps what it could not save when it is closed, and never drops it on dispose', async () => {
    const clock = fakeTimers()
    const server = recorder()
    const kept: Changes[] = []
    const queue = new MarkQueue(
      server.send,
      clock.timers,
      () => {},
      (c) => kept.push(c),
    )
    queue.change(3, 10, true)
    queue.change(3, 11, false)
    server.fail = true
    await queue.close()
    expect(kept).toEqual([
      new Map([
        [
          3,
          new Map([
            [10, true],
            [11, false],
          ]),
        ],
      ]),
    ])
    // Closed: no retry later, nothing left waiting.
    expect(clock.waiting).toBe(0)
    expect(queue.busy).toBe(false)

    // Disposed with changes waiting (no flush first): kept, not dropped.
    const other: Changes[] = []
    const second = new MarkQueue(
      server.send,
      clock.timers,
      () => {},
      (c) => other.push(c),
    )
    second.change(7, 1, true)
    second.dispose()
    expect(other).toEqual([new Map([[7, new Map([[1, true]])]])])

    // A request on its way when disposed, that fails: kept too.
    const third: Changes[] = []
    let reject: (e: Error) => void = () => {}
    const slow = new MarkQueue(
      () => new Promise((_, no) => (reject = no)),
      clock.timers,
      () => {},
      (c) => third.push(c),
    )
    slow.change(9, 4, true)
    const flushed = slow.flush()
    slow.dispose()
    expect(third).toEqual([])
    reject(new Error('offline'))
    expect(await flushed).toBe(false)
    expect(third).toEqual([new Map([[9, new Map([[4, true]])]])])
    expect(clock.waiting).toBe(0)
  })

  it('saves everything and keeps nothing when the close works', async () => {
    const server = recorder()
    const kept: Changes[] = []
    const queue = new MarkQueue(
      server.send,
      fakeTimers().timers,
      () => {},
      (c) => kept.push(c),
    )
    queue.change(3, 10, true)
    await queue.close()
    expect(server.sent).toEqual([{ scene: 3, add: [10], remove: [] }])
    expect(kept).toEqual([])
  })
})

describe('changes kept for later (sessionStorage)', () => {
  function memory(): MarksStore & { data: Map<string, string> } {
    const data = new Map<string, string>()
    return {
      data,
      read: (key) => data.get(key) ?? null,
      write: (key, value) => (value === null ? data.delete(key) : data.set(key, value)),
    }
  }

  it('keeps them per account, the newer on top, and hands them out once', () => {
    const store = memory()
    keepPendingMarks(store, 4, new Map([[3, new Map([[10, true]])]]))
    keepPendingMarks(
      store,
      4,
      new Map([
        [
          3,
          new Map([
            [10, false],
            [12, true],
          ]),
        ],
        [5, new Map([[1, true]])],
      ]),
    )
    keepPendingMarks(store, 8, new Map([[3, new Map([[99, true]])]]))
    expect(store.data.has(pendingMarksKey(4))).toBe(true)
    expect(takePendingMarks(store, 4)).toEqual(
      new Map([
        [
          3,
          new Map([
            [10, false],
            [12, true],
          ]),
        ],
        [5, new Map([[1, true]])],
      ]),
    )
    expect(takePendingMarks(store, 4)).toEqual(new Map())
    expect(store.data.has(pendingMarksKey(4))).toBe(false)
    expect(takePendingMarks(store, 8)).toEqual(new Map([[3, new Map([[99, true]])]]))
  })

  it('ignores a value it cannot read', () => {
    const store = memory()
    store.data.set(pendingMarksKey(4), '{not json')
    expect(takePendingMarks(store, 4)).toEqual(new Map())
    store.data.set(pendingMarksKey(4), JSON.stringify({ 3: { 0: true, 5: 'yes', 6: false } }))
    expect(takePendingMarks(store, 4)).toEqual(new Map([[3, new Map([[6, false]])]]))
  })
})

describe('marks in this browser', () => {
  function memory(): MarksStore & { data: Map<string, string> } {
    const data = new Map<string, string>()
    return {
      data,
      read: (key) => data.get(key) ?? null,
      write: (key, value) => (value === null ? data.delete(key) : data.set(key, value)),
    }
  }

  it('keeps a scene as the server blob in base64, and removes an empty one', () => {
    const store = memory()
    expect([...readLocalMarks(store, 3)!]).toEqual([])
    writeLocalMarks(store, 3, [9, 2, 2])
    expect(store.data.get(localMarksKey(3))).toBe(toBase64(encodeMarks([2, 9])))
    expect([...readLocalMarks(store, 3)!]).toEqual([2, 9])
    expect(readLocalMarks(store, 7)!.size).toBe(0)
    writeLocalMarks(store, 3, [])
    expect(store.data.has('map:marks:3')).toBe(false)
  })

  it('reads an unknown format as null', () => {
    const store = memory()
    store.data.set(localMarksKey(3), toBase64(new Uint8Array([9, 1])))
    expect(readLocalMarks(store, 3)).toBeNull()
    store.data.set(localMarksKey(3), '%%%')
    expect(readLocalMarks(store, 3)).toBeNull()
  })

  it('marks over what the browser holds now, so another tab keeps its marks', () => {
    const store = memory()
    // This tab read scene 3 empty; another tab then marked 5 there.
    writeLocalMarks(store, 3, [5])
    expect([...changeLocalMark(store, 3, 9, true)!]).toEqual([5, 9])
    expect([...readLocalMarks(store, 3)!].sort((a, b) => a - b)).toEqual([5, 9])
    expect([...changeLocalMark(store, 3, 5, false)!]).toEqual([9])
    // An unknown format is never overwritten.
    store.data.set(localMarksKey(4), toBase64(new Uint8Array([9, 1])))
    expect(changeLocalMark(store, 4, 1, true)).toBeNull()
    expect(store.data.get(localMarksKey(4))).toBe(toBase64(new Uint8Array([9, 1])))
  })

  it('marks and unmarks many in one write, over what the browser holds', () => {
    const store = memory()
    writeLocalMarks(store, 3, [9])
    expect([...changeLocalMarks(store, 3, [1, 2, 3], true)!].sort((a, b) => a - b)).toEqual([
      1, 2, 3, 9,
    ])
    expect([...changeLocalMarks(store, 3, [1, 2], false)!].sort((a, b) => a - b)).toEqual([3, 9])
    expect([...readLocalMarks(store, 3)!].sort((a, b) => a - b)).toEqual([3, 9])
  })

  it("names the scene of another tab's change (the storage event's key)", () => {
    expect(localMarksScene('gdt:map:marks:3')).toBe(3)
    expect(localMarksScene('gdt:map:marks:99999')).toBe(99_999)
    expect(localMarksScene('gdt:map:marks:pending:3')).toBeNull()
    expect(localMarksScene('map:marks:3')).toBeNull()
    expect(localMarksScene(null)).toBeNull()
  })
})

describe('found counts and Hide found', () => {
  const group = markerGroup(4, {
    n: new Int32Array([1, 2, 3, 4]),
    kind: new Uint16Array([7, 7, 8, 8]),
  })

  it('counts found points by kind', () => {
    expect(foundByKind(group, new Set())).toEqual(new Map())
    expect(foundByKind(group, new Set([1, 3, 4, 99]))).toEqual(
      new Map([
        [7, 1],
        [8, 2],
      ]),
    )
  })

  it('leaves the found points out, but the selected one', () => {
    expect(markersNotFound(group, new Set(), null)).toBe(group)
    expect(markersNotFound(group, new Set([99]), null)).toBe(group)
    const left = markersNotFound(group, new Set([1, 3]), null)
    expect([...left.n]).toEqual([2, 4])
    expect([...left.kind]).toEqual([7, 8])
    expect([...markersNotFound(group, new Set([1, 3]), 3).n]).toEqual([2, 3, 4])
  })
})
