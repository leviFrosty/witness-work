import { describe, expect, it } from 'vitest'
import {
  initialOnboardingStepIds,
  nextLinearStep,
  previousLinearStep,
  reachedStep,
  resumeStepIndex,
  stepProgressForId,
  type StepShowIfContext,
  visibleOnboardingSteps,
} from '@/features/onboarding/lib/onboardingSteps'
import type { Publisher } from '@/types/publisher'

const ctx = (
  publisher: Publisher,
  overrides: Partial<StepShowIfContext> = {}
): StepShowIfContext => ({
  publisher,
  publisherHours: {
    publisher: 0,
    regularAuxiliary: 30,
    regularPioneer: 50,
    circuitOverseer: 50,
    specialPioneer: 100,
    custom: 50,
  },
  logsHours: false,

  installedOn: new Date(2026, 1, 10),
  userSpecifiedHasAnnualGoal: 'default',
  hasCatchUpReports: false,
  buddiesAvailable: true,
  passkeysAvailable: false,
  recoveryKeyAvailable: false,
  cloudSyncAvailable: false,
  cloudSyncOptedIn: false,
  calendarAvailable: true,
  notificationsAvailable: true,
  importAvailable: true,
  ...overrides,
})

const ids = (c: StepShowIfContext) => visibleOnboardingSteps(c).map((s) => s.id)

describe('visibleOnboardingSteps', () => {
  it('asks a publisher whether to log hours, and for maps but not a report method', () => {
    expect(ids(ctx('publisher'))).toEqual([
      'hero',
      'featureTour',
      'pickUpWhereLeftOff',
      'publisherType',
      'hoursLogging',
      'dataProtection',
      'importRecords',
      'buddies',
      'notifications',
      'calendarSync',
      'defaultNav',
      'profileSetup',
      'founderNote',
    ])
  })

  it('offers Save a Passkey before Buddies when Cloud Sync is unavailable and an account can add one', () => {
    expect(ids(ctx('publisher'))).not.toContain('passkeys')
    const offered = ids(ctx('publisher', { passkeysAvailable: true }))
    expect(offered.slice(offered.indexOf('importRecords'))).toEqual([
      'importRecords',
      'passkeys',
      'buddies',
      'notifications',
      'calendarSync',
      'defaultNav',
      'profileSetup',
      'founderNote',
    ])
  })

  it('places Save a Passkey and Save Your Recovery Key immediately after Cloud Sync when opted in', () => {
    expect(ids(ctx('publisher'))).not.toContain('cloudSync')
    const optedIn = ids(
      ctx('publisher', {
        cloudSyncAvailable: true,
        cloudSyncOptedIn: true,
        passkeysAvailable: true,
        recoveryKeyAvailable: true,
      })
    )
    expect(
      optedIn.slice(
        optedIn.indexOf('dataProtection'),
        optedIn.indexOf('dataProtection') + 6
      )
    ).toEqual([
      'dataProtection',
      'importRecords',
      'cloudSync',
      'passkeys',
      'recoveryKey',
      'buddies',
    ])
  })

  it('skips passkey and recovery key steps when the user opts out of Cloud Sync', () => {
    const optedOut = ids(
      ctx('publisher', {
        cloudSyncAvailable: true,
        cloudSyncOptedIn: false,
        passkeysAvailable: true,
        recoveryKeyAvailable: true,
      })
    )
    expect(optedOut).not.toContain('passkeys')
    expect(optedOut).not.toContain('recoveryKey')
    expect(
      optedOut.slice(
        optedOut.indexOf('dataProtection'),
        optedOut.indexOf('dataProtection') + 4
      )
    ).toEqual(['dataProtection', 'importRecords', 'cloudSync', 'buddies'])
  })

  it('still shows Save Your Recovery Key after Cloud Sync when passkeys are unavailable', () => {
    const noPasskeys = ids(
      ctx('publisher', {
        cloudSyncAvailable: true,
        cloudSyncOptedIn: true,
        passkeysAvailable: false,
        recoveryKeyAvailable: true,
      })
    )
    expect(
      noPasskeys.slice(
        noPasskeys.indexOf('cloudSync'),
        noPasskeys.indexOf('cloudSync') + 3
      )
    ).toEqual(['cloudSync', 'recoveryKey', 'buddies'])
  })

  it('adds tenure, planning, and backfill for a mid-year regular pioneer', () => {
    expect(ids(ctx('regularPioneer'))).toEqual([
      'hero',
      'featureTour',
      'pickUpWhereLeftOff',
      'publisherType',
      'pioneerDate',
      'planMonth',
      'dataProtection',
      'importRecords',
      'buddies',
      'notifications',
      'calendarSync',
      'defaultNav',
      'onboardingBackfill',
      'profileSetup',
      'founderNote',
    ])
  })

  it('keeps the hours question in place once a publisher says yes', () => {
    const yes = ids(ctx('publisher', { logsHours: true }))
    expect(yes.indexOf('hoursLogging')).toBe(yes.indexOf('publisherType') + 1)
    expect(yes).not.toContain('planMonth')
  })

  it('plans the month for a publisher logging hours toward a goal', () => {
    const steps = ids(
      ctx('publisher', {
        logsHours: true,
        publisherHours: { ...ctx('publisher').publisherHours, publisher: 10 },
      })
    )
    expect(steps.indexOf('planMonth')).toBe(steps.indexOf('hoursLogging') + 1)
  })

  it('never asks an hours-mode role whether to log hours', () => {
    expect(ids(ctx('regularAuxiliary'))).not.toContain('hoursLogging')
    expect(ids(ctx('custom'))).not.toContain('hoursLogging')
  })

  it('drops the backfill step for a September install', () => {
    expect(
      ids(ctx('regularPioneer', { installedOn: new Date(2026, 8, 3) }))
    ).not.toContain('onboardingBackfill')
  })
})

describe('the notifications step', () => {
  it('shows only where the device has notifications', () => {
    const ids = (available: boolean) =>
      visibleOnboardingSteps(
        ctx('publisher', { notificationsAvailable: available })
      ).map((step) => step.id)
    expect(ids(true)).toContain('notifications')
    expect(ids(false)).not.toContain('notifications')
  })
})

describe('resumeStepIndex', () => {
  const resume = (saved: string | null, c: StepShowIfContext) => {
    const visible = visibleOnboardingSteps(c)
    return visible[resumeStepIndex(saved, visible, false)]?.id
  }

  it('resumes a saved defaultExportMethod on the backfill step when it shows', () => {
    expect(resume('defaultExportMethod', ctx('regularPioneer'))).toBe(
      'onboardingBackfill'
    )
  })

  it('resumes a saved defaultExportMethod on the name step when backfill is hidden', () => {
    expect(resume('defaultExportMethod', ctx('publisher'))).toBe('profileSetup')
  })

  it('resumes a saved defaultNav on the maps step', () => {
    expect(resume('defaultNav', ctx('publisher'))).toBe('defaultNav')
  })

  it('starts at the beginning with nothing saved', () => {
    expect(resume(null, ctx('publisher'))).toBe('hero')
  })

  it('resumes on a step that still exists', () => {
    expect(resume('notifications', ctx('publisher'))).toBe('notifications')
  })
})

describe('retired step ids', () => {
  const resume = (
    saved: string,
    c: StepShowIfContext,
    hasCompletedProfileSetup = false
  ) => {
    const visible = visibleOnboardingSteps(c)
    return visible[resumeStepIndex(saved, visible, hasCompletedProfileSetup)]
      ?.id
  }

  it.each([
    ['privacyFirst', 'publisherType'],
    ['intentPicker', 'pioneerDate'],
    ['yourPlanPreview', 'planMonth'],
    ['badges', 'notifications'],
    ['defaultExportMethod', 'onboardingBackfill'],
    ['supporter', 'founderNote'],
  ])('resumes a saved %s on %s', (saved, expected) => {
    expect(resume(saved, ctx('regularPioneer'))).toBe(expected)
  })

  it('resumes an early founder note before personalizing, a late one in place', () => {
    expect(resume('founderNote', ctx('publisher'))).toBe('publisherType')
    expect(resume('founderNote', ctx('publisher'), true)).toBe('founderNote')
  })

  it('resumes a plan preview on notifications when planning is hidden', () => {
    expect(resume('yourPlanPreview', ctx('publisher'))).toBe('notifications')
  })

  it('counts a saved defaultExportMethod as past Buddies, so its answer holds', () => {
    expect(reachedStep('defaultExportMethod', 'buddies', false)).toBe(true)
  })

  it('counts a relaunch at or after Save a Passkey as reached, and before it as not', () => {
    expect(reachedStep('passkeys', 'passkeys', false)).toBe(true)
    expect(reachedStep('recoveryKey', 'passkeys', false)).toBe(true)
    expect(reachedStep('buddies', 'passkeys', false)).toBe(true)
    expect(reachedStep('notifications', 'passkeys', false)).toBe(true)
    expect(reachedStep('founderNote', 'passkeys', true)).toBe(true)
    expect(reachedStep('cloudSync', 'passkeys', false)).toBe(false)
    expect(reachedStep(null, 'passkeys', false)).toBe(false)
  })

  it('resumes on Save a Passkey when it was offered, and after it when not', () => {
    const offered = visibleOnboardingSteps(
      ctx('publisher', { passkeysAvailable: true })
    )
    expect(offered[resumeStepIndex('passkeys', offered, false)]?.id).toBe(
      'passkeys'
    )
    const skipped = visibleOnboardingSteps(ctx('publisher'))
    expect(skipped[resumeStepIndex('passkeys', skipped, false)]?.id).toBe(
      'buddies'
    )
  })

  it.each(['privacyFirst', 'intentPicker', 'yourPlanPreview'])(
    'counts a saved %s as before Buddies',
    (saved) => {
      expect(reachedStep(saved, 'buddies', false)).toBe(false)
    }
  )

  it('keeps the backfill step when Buddies drops out after resuming', () => {
    const withoutBuddies = ctx('regularPioneer', { buddiesAvailable: false })
    expect(resume('defaultExportMethod', withoutBuddies)).toBe(
      'onboardingBackfill'
    )
  })
})

describe('the Welcome back branch', () => {
  const steps = visibleOnboardingSteps(ctx('publisher'))
  const at = (id: string) => steps.findIndex((s) => s.id === id)

  it('skips Welcome back on the way into setup, and on the way back', () => {
    expect(steps[nextLinearStep(steps, at('featureTour'))]?.id).toBe(
      'publisherType'
    )
    expect(steps[previousLinearStep(steps, at('publisherType'))]?.id).toBe(
      'featureTour'
    )
  })

  it('leaves Welcome back for the step after the one it was opened from', () => {
    expect(steps[nextLinearStep(steps, at('hero'))]?.id).toBe('featureTour')
  })

  it('hides Bring in your records when nothing can be imported', () => {
    expect(ids(ctx('publisher', { importAvailable: false }))).not.toContain(
      'importRecords'
    )
  })
})

describe('initialOnboardingStepIds', () => {
  const steps = visibleOnboardingSteps(ctx('regularPioneer'))

  it('starts with only hero on a fresh install', () => {
    expect(initialOnboardingStepIds(null, steps, false)).toEqual(['hero'])
  })

  it('seeds the linear back-stack up to a resumed step without branches', () => {
    expect(initialOnboardingStepIds('planMonth', steps, false)).toEqual([
      'hero',
      'featureTour',
      'publisherType',
      'pioneerDate',
      'planMonth',
    ])
  })

  it('places a resumed branch step directly on top of hero', () => {
    expect(
      initialOnboardingStepIds('pickUpWhereLeftOff', steps, false)
    ).toEqual(['hero', 'pickUpWhereLeftOff'])
  })
})

describe('stepProgressForId', () => {
  const steps = visibleOnboardingSteps(ctx('publisher'))

  it('returns empty progress for non-counted steps', () => {
    expect(stepProgressForId(steps, 'hero')).toEqual({})
    expect(stepProgressForId(steps, 'featureTour')).toEqual({})
    expect(stepProgressForId(steps, 'pickUpWhereLeftOff')).toEqual({})
    expect(stepProgressForId(steps, 'founderNote')).toEqual({})
  })

  it('computes per-step current, total, and previousRatio independently', () => {
    const first = stepProgressForId(steps, 'publisherType')
    const second = stepProgressForId(steps, 'hoursLogging')
    expect(first).toEqual({
      currentStep: 1,
      totalSteps: 9,
      previousRatio: 0,
    })
    expect(second).toEqual({
      currentStep: 2,
      totalSteps: 9,
      previousRatio: 1 / 9,
    })
  })
})
