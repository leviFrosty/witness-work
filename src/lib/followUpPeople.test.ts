import { describe, it, expect } from 'vitest'
import { followUpPeople } from '@/lib/followUpPeople'

const guest = (id: string) => ({
  name: id,
  inboxId: id,
  memberId: id,
  role: 'guest' as const,
  joinedAt: 0,
})
const visit = {
  id: 'v',
  followUp: {
    date: new Date(),
    notifyMe: false,
    buddies: ['anna', 'ben', 'cara'],
  },
}
const shared = { members: ['anna', 'ben', 'cara'].map(guest) }
const context = {
  buddies: [],
  followUpAttendance: () => ({
    former: [],
    statusFor: (id: string) =>
      id === 'ben'
        ? ('declined' as const)
        : id === 'cara'
          ? ('unsent' as const)
          : ('invited' as const),
  }),
}

describe('Follow-up attendance', () => {
  it('uses contact membership for names without promoting anyone to Going', () => {
    expect(
      followUpPeople(visit, shared, {}, context).map((person) => person.status)
    ).toEqual(['invited', 'declined', 'unsent'])
  })

  it('keeps the name on a failed invitation when the buddy is gone', () => {
    expect(
      followUpPeople(
        { id: 'v' },
        undefined,
        {},
        {
          buddies: [],
          followUpAttendance: () => ({
            statusFor: () => 'invited',
            former: [{ inboxId: 'a', formerName: 'Anna' }],
          }),
        }
      )
    ).toMatchObject([{ name: 'Anna', status: 'unsent' }])
  })

  it('counts members of this visit once, respects explicit answers and keeps invitations separate', () => {
    const space = { spaceId: 's', contactId: 'c', visitId: 'v', createdAt: 0 }
    const people = followUpPeople(
      visit,
      shared,
      {
        current: {
          ...space,
          members: ['anna', 'ben', 'cara', 'dee'].map(guest),
          pendingInvites: [
            {
              inviteId: 'e',
              inboxId: 'eve',
              name: 'eve',
              createdAt: 1,
              expiresAt: 2,
            },
          ],
        },
        other: { ...space, visitId: 'other', members: [guest('other')] },
      },
      context
    )
    expect(people.map(({ id, status }) => [id, status])).toEqual([
      ['anna', 'going'],
      ['ben', 'declined'],
      ['cara', 'unsent'],
      ['dee', 'going'],
      ['eve', 'invited'],
    ])
  })
})
