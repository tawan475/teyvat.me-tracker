import { beforeAll, describe, expect, it } from 'vitest'
import type { GiPlayer } from '@gdt/shared'
import { loadGameIcons } from '@/lib/assets'
import { buildProfileCard, loadProfileArt } from '../profile-card'

describe('buildProfileCard', () => {
  beforeAll(loadGameIcons)

  const avatar = async (profilePicture: GiPlayer['profilePicture']) =>
    buildProfileCard({ uid: 812345678, profilePicture }, await loadProfileArt(), 'Player', 'F')

  it('shows the picture by its id', async () => {
    const card = await avatar({ id: 11, frameId: 100_000 })
    expect(card.avatar).toContain('UI_AvatarIcon_PlayerBoyCostumeCWXR_Circle')
    expect(card.frame).not.toBe('')
  })

  it('shows a picture chosen before they had ids by its outfit, else its character', async () => {
    const skin = await avatar({ avatarId: 10_000_005, costumeId: 200_501, frameId: 100_000 })
    expect(skin.avatar).toContain('UI_AvatarIcon_PlayerBoyCostumeCWXR_Circle')
    expect(skin.frame).not.toBe('')
    const plain = await avatar({ avatarId: 10_000_015 })
    expect(plain.avatar).toContain('UI_AvatarIcon_Kaeya_Circle')
    // An outfit the data doesn't know yet: the character, not the Traveler.
    const newer = await avatar({ avatarId: 10_000_015, costumeId: 299_999 })
    expect(newer.avatar).toContain('UI_AvatarIcon_Kaeya_Circle')
  })

  it("stands in with the account's Traveler when the capture has no picture", async () => {
    const card = await avatar(undefined)
    expect(card.avatar).toContain('UI_AvatarIcon_PlayerGirl_Circle')
    expect(card.frame).toBe('')
  })
})
