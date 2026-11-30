import { describe, expect, it } from 'vitest'
import { encodeMarks, toBase64 } from '@gdt/shared'
import {
  MARK_FLUSH_MS,
  MARK_PRESS_MS,
  MARK_RETRY_MS,
  MarkQueue,
  foundByKind,
  localMarksKey,
  markersNotFound,
  readLocalMarks,
  writeLocalMarks,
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
  let fail = false
  return {
    sent,
    set fail(value: boolean) {
      fail = value
    },
    send: async (scene: number, add: number[], remove: number[]) => {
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
