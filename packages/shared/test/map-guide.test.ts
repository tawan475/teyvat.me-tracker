import { describe, expect, it } from 'vitest'
import { GUIDE_MAX_CREDITS, guideInfoUrl, guidePicture, readGuide } from '../src/map-guide'

/** HoYoLAB's point info answer, shaped like a real one (made-up names and text). */
const answer = (info: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  retcode: 0,
  message: 'OK',
  data: {
    info: {
      id: 1,
      map_id: 2,
      content: 'Defeat 2 crabs.',
      img: 'https://webstatic.hoyoverse.com/upload/wiki-ys-map/2023/08/18/1/a.png',
      author_name: 'Writer',
      ctime: '2023-08-16 10:24:52',
      video: null,
      ...info,
    },
    correct_user_list: [{ name: 'Fixer', img: 'https://example.invalid/x.png' }],
    last_update_time: '2023-08-18 08:40:57',
    ...extra,
  },
})

describe('HoYoLAB guide', () => {
  it('keeps the text, the picture and the credits', () => {
    expect(readGuide(answer({}))).toEqual({
      text: 'Defeat 2 crabs.',
      picture: 'https://webstatic.hoyoverse.com/upload/wiki-ys-map/2023/08/18/1/a.png',
      author: 'Writer',
      credits: ['Fixer'],
      updated: '2023-08-18',
    })
  })

  it('shows nothing for a refusal, another shape or an empty guide', () => {
    expect(readGuide({ retcode: -1, data: null })).toBeNull()
    expect(readGuide('nope')).toBeNull()
    expect(readGuide(null)).toBeNull()
    expect(readGuide(answer({ content: '  ', img: '' }))).toBeNull()
  })

  it('loads pictures only over https from HoYoverse hosts', () => {
    expect(guidePicture('http://webstatic.hoyoverse.com/a.png')).toBeUndefined()
    expect(guidePicture('https://evil.example/a.png')).toBeUndefined()
    expect(guidePicture('https://webstatic.hoyoverse.com.evil.example/a.png')).toBeUndefined()
    expect(guidePicture('javascript:alert(1)')).toBeUndefined()
    expect(guidePicture('https://user@act-upload.hoyoverse.com/a.png')).toBeUndefined()
    // A text-only guide stays when the picture is refused.
    expect(readGuide(answer({ img: 'https://evil.example/a.png' }))).toMatchObject({
      text: 'Defeat 2 crabs.',
    })
    expect(readGuide(answer({ img: 'https://evil.example/a.png' }))?.picture).toBeUndefined()
  })

  it('keeps text plain and bounded, credits short and unique', () => {
    const guide = readGuide(
      answer(
        { content: 'line one\nline two\u0007', author_name: 'A' },
        {
          correct_user_list: [
            { name: 'A' },
            ...Array.from({ length: 9 }, (_, i) => ({ name: `P${i}` })),
            { name: 'P1' },
          ],
        },
      ),
    )
    expect(guide?.text).toBe('line one\nline two')
    expect(guide?.credits).toHaveLength(GUIDE_MAX_CREDITS)
    expect(guide?.credits).not.toContain('A')
    expect(readGuide(answer({ content: 'x'.repeat(10_000) }))?.text).toHaveLength(4_000)
  })

  it('asks HoYoLAB in a language it speaks', () => {
    expect(guideInfoUrl(2, 50308, 'ja-jp')).toContain('point_id=50308')
    expect(guideInfoUrl(2, 50308, 'ja-jp')).toContain('lang=ja-jp')
    expect(guideInfoUrl(2, 1, 'xx&y=1')).toContain('lang=en-us')
  })
})
