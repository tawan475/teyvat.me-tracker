import { describe, expect, it } from 'vitest'
import { MEDIA_PER_COMMENT, readComment, shortLink, youtubeId } from '../comment-links'

describe('comment links', () => {
  it('splits text and https links, leaving sentence punctuation outside', () => {
    const { parts, media } = readComment(
      'See https://example.com/guide. Then go (https://example.com/b).',
    )
    expect(parts).toEqual([
      { type: 'text', text: 'See ' },
      { type: 'link', text: 'https://example.com/guide', url: 'https://example.com/guide' },
      { type: 'text', text: '. Then go (' },
      { type: 'link', text: 'https://example.com/b', url: 'https://example.com/b' },
      { type: 'text', text: ').' },
    ])
    expect(media).toEqual([])
  })

  it('links nothing that is not a plain https address', () => {
    for (const text of [
      'http://example.com/a.png',
      'javascript:alert(1)',
      'https://user:secret@example.com/',
      'https://localhost/a.png',
      'www.example.com',
    ]) {
      expect(readComment(text).parts, text).toEqual([{ type: 'text', text }])
    }
  })

  it('reads YouTube ids from every link shape', () => {
    const id = 'dQw4w9WgXcQ'
    for (const link of [
      `https://www.youtube.com/watch?v=${id}&t=10s`,
      `https://youtu.be/${id}?si=abc`,
      `https://youtube.com/shorts/${id}`,
      `https://m.youtube.com/watch?v=${id}`,
      `https://www.youtube.com/embed/${id}`,
      `https://www.youtube.com/live/${id}`,
    ]) {
      expect(youtubeId(new URL(link)), link).toBe(id)
    }
    expect(youtubeId(new URL('https://www.youtube.com/watch?v=short'))).toBeNull()
    expect(youtubeId(new URL(`https://notyoutube.com/watch?v=${id}`))).toBeNull()
    expect(youtubeId(new URL(`https://youtube.com.example.net/watch?v=${id}`))).toBeNull()
  })

  it('shows a picture at once only from a listed host', () => {
    const { media } = readComment(
      'https://i.imgur.com/abc.png and https://example-host.net/shot.JPG?x=1 and https://example.com/page',
    )
    expect(media).toEqual([
      { kind: 'picture', url: 'https://i.imgur.com/abc.png', host: 'i.imgur.com', auto: true },
      {
        kind: 'picture',
        url: 'https://example-host.net/shot.JPG?x=1',
        host: 'example-host.net',
        auto: false,
      },
    ])
    // A host that only ends like a listed one is not it.
    expect(readComment('https://evil-i.imgur.com.example.net/a.png').media[0]).toMatchObject({
      auto: false,
    })
  })

  it('shows each address once and a few media at most', () => {
    const one = 'https://i.imgur.com/a.png'
    expect(readComment(`${one} ${one}`).media).toHaveLength(1)
    const many = Array.from({ length: 6 }, (_, i) => `https://i.imgur.com/${i}.png`).join(' ')
    const read = readComment(many)
    expect(read.media).toHaveLength(MEDIA_PER_COMMENT)
    expect(read.parts.filter((part) => part.type === 'link')).toHaveLength(6)
  })

  it('shortens a link for display', () => {
    expect(shortLink('https://www.example.com/a')).toBe('example.com/a')
    expect(shortLink(`https://example.com/${'x'.repeat(80)}`)).toHaveLength(38)
  })
})
