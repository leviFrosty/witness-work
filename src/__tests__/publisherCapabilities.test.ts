import { describe, it, expect } from 'vitest'
import {
  creditCapMinutesFor,
  derivePublisherCapabilities,
  tracksHours,
} from '@/lib/publisherCapabilities'
import type { Publisher } from '@/types/publisher'

const baseInput = {
  publisherHours: {
    publisher: 0,
    regularAuxiliary: 30,
    regularPioneer: 50,
    circuitOverseer: 50,
    specialPioneer: 100,
    custom: 50,
  },
  userSpecifiedHasAnnualGoal: 'default' as boolean | 'default',
  milestoneOverrides: null as number[] | null,
  overrideCreditLimit: false,
  customCreditLimitHours: 55,
  logsHours: false,
}

const derive = (
  publisher: Publisher,
  overrides: Partial<typeof baseInput> = {}
) => derivePublisherCapabilities({ publisher, ...baseInput, ...overrides })

describe('derivePublisherCapabilities', () => {
  describe('streakKind', () => {
    it('counts months for the Kingdom Publisher, even logging hours', () => {
      expect(derive('publisher').streakKind).toBe('months')
      expect(derive('publisher', { logsHours: true }).streakKind).toBe('months')
    })
  })

  describe('creditCapMinutes (user override)', () => {
    it('respects an enabled override with positive hours', () => {
      const caps = derive('regularPioneer', {
        overrideCreditLimit: true,
        customCreditLimitHours: 80,
      })
      expect(caps.creditCapMinutes).toBe(80 * 60)
    })

    it('treats an enabled override of 0 hours as unlimited', () => {
      const caps = derive('custom', {
        overrideCreditLimit: true,
        customCreditLimitHours: 0,
      })
      expect(caps.creditCapMinutes).toBeNull()
    })

    it('overrides the role default — even for special pioneer', () => {
      const caps = derive('specialPioneer', {
        overrideCreditLimit: true,
        customCreditLimitHours: 40,
      })
      expect(caps.creditCapMinutes).toBe(40 * 60)
    })

    it('falls back to the role default when override is disabled', () => {
      const caps = derive('regularPioneer', {
        overrideCreditLimit: false,
        customCreditLimitHours: 80,
      })
      expect(caps.creditCapMinutes).toBe(55 * 60)
    })

    it.each(['publisher', 'regularAuxiliary'] as const)(
      'ignores a saved override for %s',
      (publisher) => {
        for (const customCreditLimitHours of [0, 80]) {
          const caps = derive(publisher, {
            overrideCreditLimit: true,
            customCreditLimitHours,
          })
          expect(caps.creditCapMinutes).toBe(55 * 60)
          expect(
            creditCapMinutesFor(publisher, {
              enabled: true,
              customLimitHours: customCreditLimitHours,
            })
          ).toBe(caps.creditCapMinutes)
        }
      }
    )
  })

  describe('hasAnnualGoal', () => {
    it("uses the role default when user setting is 'default'", () => {
      expect(derive('regularPioneer').hasAnnualGoal).toBe(true)
      expect(derive('circuitOverseer').hasAnnualGoal).toBe(true)
      expect(derive('custom').hasAnnualGoal).toBe(true)

      expect(derive('publisher').hasAnnualGoal).toBe(false)
      expect(derive('regularAuxiliary').hasAnnualGoal).toBe(false)
      expect(derive('specialPioneer').hasAnnualGoal).toBe(false)
    })

    it('honors a user override of true', () => {
      const caps = derive('publisher', { userSpecifiedHasAnnualGoal: true })
      expect(caps.hasAnnualGoal).toBe(true)
    })

    it('honors a user override of false', () => {
      const caps = derive('regularPioneer', {
        userSpecifiedHasAnnualGoal: false,
      })
      expect(caps.hasAnnualGoal).toBe(false)
    })
  })

  describe('hours-mode affordances', () => {
    it('hides time entry, timer and year tabs for the checkbox-mode role', () => {
      const caps = derive('publisher')
      expect(caps.showsTimeEntry).toBe(false)
      expect(caps.showsTimer).toBe(false)
      expect(caps.showsYearTabs).toBe(false)
    })

    it('reveals time entry, timer and year tabs when a publisher opts into logging hours', () => {
      const caps = derive('publisher', { logsHours: true })
      expect(caps.showsTimeEntry).toBe(true)
      expect(caps.showsTimer).toBe(true)
      expect(caps.showsYearTabs).toBe(true)
    })

    it('keeps checkbox entry mode when a publisher opts into logging hours', () => {
      expect(derive('publisher', { logsHours: true }).entryMode).toBe(
        'checkbox'
      )
    })

    it('shows time entry, timer and year tabs for every hours-mode role', () => {
      for (const role of [
        'regularAuxiliary',
        'regularPioneer',
        'specialPioneer',
        'circuitOverseer',
        'custom',
      ] as const) {
        const caps = derive(role)
        expect(caps.showsTimeEntry).toBe(true)
        expect(caps.showsTimer).toBe(true)
        expect(caps.showsYearTabs).toBe(true)
      }
    })

    it('ignores logsHours for hours-mode roles (already tracking)', () => {
      expect(tracksHours('regularPioneer', false)).toBe(true)
      expect(tracksHours('publisher', false)).toBe(false)
      expect(tracksHours('publisher', true)).toBe(true)
    })
  })

  describe('milestones', () => {
    it('always ends the milestone ladder at the annual goal', () => {
      const caps = derive('regularPioneer')
      expect(caps.milestones[caps.milestones.length - 1]).toBe(50 * 12)
    })

    it('honors a milestoneOverrides list when provided', () => {
      const caps = derive('regularPioneer', {
        milestoneOverrides: [100, 200, 300],
      })

      expect(caps.milestones).toContain(100)
      expect(caps.milestones).toContain(200)
      expect(caps.milestones).toContain(300)
      expect(caps.milestones[caps.milestones.length - 1]).toBe(50 * 12)
    })
  })

  describe('hasUnlimitedCreditDefault', () => {
    it("ignores the user's override (it's a base-role question)", () => {
      const caps = derive('specialPioneer', {
        overrideCreditLimit: true,
        customCreditLimitHours: 40,
      })
      expect(caps.hasUnlimitedCreditDefault).toBe(true)
    })
  })
})
