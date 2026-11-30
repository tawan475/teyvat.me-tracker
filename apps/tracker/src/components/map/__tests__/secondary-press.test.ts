import { describe, expect, it } from 'vitest'
import { isContextMenuKey, LONG_PRESS_SLOP, MENU_ECHO_MS, SecondaryPress } from '../secondary-press'

function clock() {
  let t = 1000
  return { now: () => t, wait: (ms: number) => (t += ms) }
}

describe('the right-click gesture (R1)', () => {
  it('knows the context-menu key and Shift+F10 only', () => {
    expect(isContextMenuKey({ key: 'ContextMenu' })).toBe(true)
    expect(isContextMenuKey({ key: 'F10', shiftKey: true })).toBe(true)
    expect(isContextMenuKey({ key: 'F10' })).toBe(false)
    expect(isContextMenuKey({ key: 'F10', shiftKey: true, ctrlKey: true })).toBe(false)
    expect(isContextMenuKey({ key: 'Enter', shiftKey: true })).toBe(false)
  })

  it('a mouse right-click acts each time', () => {
    const c = clock()
    const press = new SecondaryPress(c.now)
    expect(press.down(0, 0, 'mouse')).toBe(false)
    expect(press.menu()).toBe(true)
    c.wait(50)
    expect(press.menu()).toBe(true)
    // A left click after it is a plain click.
    expect(press.click()).toBe(true)
  })

  it('a long press acts once and swallows its click', () => {
    const c = clock()
    const press = new SecondaryPress(c.now)
    expect(press.down(10, 10, 'touch')).toBe(true)
    c.wait(500)
    expect(press.timeout()).toBe(true)
    expect(press.timeout()).toBe(false)
    // Android's own contextmenu after it is the same gesture.
    c.wait(100)
    expect(press.menu()).toBe(false)
    press.up()
    expect(press.click()).toBe(false)
    // The next tap is a click again.
    expect(press.down(10, 10, 'touch')).toBe(true)
    press.up()
    expect(press.click()).toBe(true)
  })

  it("takes the browser's long press when it comes first, and the timer then does nothing", () => {
    const c = clock()
    const press = new SecondaryPress(c.now)
    press.down(0, 0, 'touch')
    c.wait(450)
    expect(press.menu()).toBe(true)
    c.wait(50)
    expect(press.timeout()).toBe(false)
    expect(press.click()).toBe(false)
  })

  it('moving cancels the long press', () => {
    const press = new SecondaryPress(clock().now)
    press.down(0, 0, 'pen')
    expect(press.move(LONG_PRESS_SLOP - 1, 0)).toBe(false)
    expect(press.move(LONG_PRESS_SLOP + 1, 0)).toBe(true)
    expect(press.timeout()).toBe(false)
    expect(press.click()).toBe(true)
  })

  it('the key acts once, its contextmenu echo does not, a later menu does', () => {
    const c = clock()
    const press = new SecondaryPress(c.now)
    expect(press.key({ key: 'ContextMenu' })).toBe(true)
    c.wait(20)
    expect(press.menu()).toBe(false)
    c.wait(MENU_ECHO_MS)
    expect(press.menu()).toBe(true)
    expect(press.key({ key: 'a' })).toBe(false)
  })
})
