import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/locales', async () => {
  const { I18n } = await import('i18n-js')
  const { default: enUS } = await import('@/locales/en-US.json')
  const i18n = new I18n({ 'en-us': enUS })
  i18n.locale = 'en-us'
  return { default: i18n }
})

const { sealingStatusCopy } = await import(
  '@/features/settings/lib/sealingStatusCopy'
)

describe('sealingStatusCopy', () => {
  it('shows On when sealed without other accounts', () => {
    expect(
      sealingStatusCopy({ state: 'sealed', otherAccount: false }, {})
    ).toEqual({
      value: 'On',
      footer: null,
    })
  })

  it('shows Off with no misleading footer when the rollout switch is off', () => {
    expect(
      sealingStatusCopy(
        { state: 'plain', waitingFor: 'switch', holdups: [] },
        {}
      )
    ).toEqual({
      value: 'Off',
      footer: null,
    })
  })

  it('shows Pending with a concrete next-sync explanation while waiting for a full read', () => {
    expect(
      sealingStatusCopy({ state: 'plain', waitingFor: 'read', holdups: [] }, {})
    ).toEqual({
      value: 'Pending',
      footer: 'Turns on automatically after your next sync.',
    })
  })

  it('shows Off with a specific reason when this device or another device blocks encryption', () => {
    expect(
      sealingStatusCopy({ state: 'plain', waitingFor: 'key', holdups: [] }, {})
    ).toEqual({
      value: 'Off',
      footer:
        'Finish setting up your WitnessWork account on this device to turn on encryption.',
    })

    expect(
      sealingStatusCopy(
        {
          state: 'plain',
          waitingFor: 'devices',
          holdups: [{ filename: 'witness-work-ipad.json', reason: 'update' }],
        },
        {
          'witness-work-ipad.json': {
            deviceId: 'ipad',
            deviceName: 'iPad Air',
            modifiedAt: 1,
            writtenAt: 1,
            seenAt: 1,
            status: 'ok',
          },
        }
      )
    ).toEqual({
      value: 'Off',
      footer: 'Encryption starts when iPad Air has the latest WitnessWork.',
    })
  })
})
