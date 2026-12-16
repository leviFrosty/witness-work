import { useIsFocused } from '@react-navigation/native'
import {
  ComponentType,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Platform, View } from 'react-native'
import { calendarBridgeAvailable } from '../../../../modules/calendar-bridge'
import { accountKeyAvailable } from '@/app/account/accountKey'
import StepOne from '@/features/onboarding/components/steps/One'
import StepTwo from '@/features/onboarding/components/steps/Two'
import StepHoursLogging from '@/features/onboarding/components/steps/HoursLogging'
import StepThree from '@/features/onboarding/components/steps/Three'
import CalendarSync from '@/features/onboarding/components/steps/CalendarSync'
import StepDefaultNav from '@/features/onboarding/components/steps/DefaultNav'
import DataProtection from '@/features/onboarding/components/steps/DataProtection'
import CloudSync, {
  cloudSyncOptedOut,
} from '@/features/onboarding/components/steps/CloudSync'
import ProfileSetup from '@/features/onboarding/components/steps/ProfileSetup'
import { OnboardingKeyboardProvider } from '@/features/onboarding/components/OnboardingFooter'
import ProfileSetupPioneerDate from '@/features/onboarding/components/steps/ProfileSetupPioneerDate'
import WelcomeBack from '@/features/onboarding/components/steps/WelcomeBack'
import ImportRecords from '@/features/onboarding/components/steps/ImportRecords'
import FounderNote from '@/features/onboarding/components/steps/FounderNote'
import FeatureTour from '@/features/onboarding/components/steps/FeatureTour'
import PlanMonth from '@/features/onboarding/components/steps/PlanMonth'
import Buddies from '@/features/onboarding/components/steps/Buddies'
import SavePasskey, {
  forgetRememberedPasskeys,
} from '@/features/onboarding/components/steps/SavePasskey'
import SaveRecoveryKey from '@/features/onboarding/components/steps/SaveRecoveryKey'
import { forgetOnboardingAccountState } from '@/features/onboarding/lib/onboardingCloudSyncAccount'
import useOnboardingBuddiesAvailable from '@/features/onboarding/hooks/useOnboardingBuddiesAvailable'
import useOnboardingPasskeysAvailable from '@/features/onboarding/hooks/useOnboardingPasskeysAvailable'
import useOnboardingCloudSyncAvailable from '@/features/onboarding/hooks/useOnboardingCloudSyncAvailable'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import OnboardingBackfill from '@/features/onboarding/components/steps/OnboardingBackfill'
import { hasReportsInCatchUpWindow } from '@/features/service-reports/components/OnboardingBackfillForm'
import { usePreferences } from '@/stores/preferences'
import useServiceReport from '@/stores/serviceReport'
import {
  nextLinearStep,
  previousLinearStep,
  reachedStep,
  resumeStepIndex,
  type StepId,
  type StepShowIfContext,
  visibleOnboardingSteps,
} from '@/features/onboarding/lib/onboardingSteps'
import {
  OnboardingProgress,
  OnboardingProgressContext,
} from '@/features/onboarding/components/OnboardingProgressContext'
import { completeGuidedOnboarding } from '@/features/onboarding/lib/completeGuidedOnboarding'
import { useProfile } from '@/stores/profile'
import { getLocales } from 'expo-localization'
import { isDataProtectionRegion } from '@/lib/dataProtection'
import { analytics } from '@/lib/analytics'
import { hasCapability } from '@/lib/platformCapabilities'
import { freshSetupPreferences } from '@/lib/syncPreferencePolicy'
import {
  cloudSyncRestoreWaiting,
  prefetchCloudSyncRestore,
} from '@/app/sync/cloudSyncRestore'
import useImportAvailable from '@/features/onboarding/hooks/useImportAvailable'
import { useShallow } from 'zustand/react/shallow'

interface StepProps {
  goBack: () => void
  goNext: () => void

  buddiesAvailable: boolean

  resumed: boolean
}

const STEP_COMPONENTS: Record<StepId, ComponentType<StepProps>> = {
  hero: StepOne,
  featureTour: FeatureTour,
  pickUpWhereLeftOff: WelcomeBack,
  publisherType: StepTwo,
  hoursLogging: StepHoursLogging,
  pioneerDate: ProfileSetupPioneerDate,
  planMonth: PlanMonth,
  dataProtection: DataProtection,
  importRecords: ImportRecords,
  cloudSync: CloudSync,
  passkeys: SavePasskey,
  recoveryKey: SaveRecoveryKey,
  buddies: Buddies,
  notifications: StepThree,
  calendarSync: CalendarSync,
  defaultNav: StepDefaultNav,
  onboardingBackfill: OnboardingBackfill,
  profileSetup: ProfileSetup,
  founderNote: FounderNote,
}

const OnBoarding = () => {
  const {
    set,
    role,
    publisherHours,
    logsHours,
    onboardingStepId,
    installedOn,
    userSpecifiedHasAnnualGoal,
    iCloudSyncSetByUser,
    iCloudSyncEnabled,
  } = usePreferences(
    useShallow((s) => ({
      set: s.set,
      role: s.role,
      publisherHours: s.publisherHours,
      logsHours: s.logsHours,
      onboardingStepId: s.onboardingStepId,
      installedOn: s.installedOn,
      userSpecifiedHasAnnualGoal: s.userSpecifiedHasAnnualGoal,
      iCloudSyncSetByUser: s.iCloudSyncSetByUser,
      iCloudSyncEnabled: s.iCloudSyncEnabled,
    }))
  )
  const serviceReports = useServiceReport((s) => s.serviceReports)
  const hasCompletedProfileSetup = useProfile((s) => s.hasCompletedProfileSetup)

  useEffect(
    () => () => {
      forgetOnboardingAccountState()
      forgetRememberedPasskeys()
    },
    []
  )

  const buddiesAvailable = useOnboardingBuddiesAvailable(
    reachedStep(onboardingStepId, 'buddies', hasCompletedProfileSetup)
  )
  const importAvailable = useImportAvailable()
  const cloudSyncAvailable = useOnboardingCloudSyncAvailable(
    reachedStep(onboardingStepId, 'cloudSync', hasCompletedProfileSetup)
  )
  const cloudSyncOptedIn = !cloudSyncOptedOut({
    iCloudSyncSetByUser,
    iCloudSyncEnabled,
  })
  const passkeysAvailable = useOnboardingPasskeysAvailable(
    reachedStep(onboardingStepId, 'passkeys', hasCompletedProfileSetup),
    { cloudSyncAvailable, cloudSyncOptedIn }
  )
  const recoveryKeyAvailable = Platform.OS !== 'web' && accountKeyAvailable()

  const showIfCtx: StepShowIfContext = useMemo(
    () => ({
      publisher: role,
      publisherHours,
      logsHours,
      installedOn,
      userSpecifiedHasAnnualGoal,
      hasCatchUpReports: hasReportsInCatchUpWindow(serviceReports, installedOn),
      buddiesAvailable,
      passkeysAvailable,
      recoveryKeyAvailable,
      cloudSyncAvailable,
      cloudSyncOptedIn,
      calendarAvailable:
        hasCapability('calendarBridge') && calendarBridgeAvailable,
      notificationsAvailable: hasCapability('deviceNotifications'),
      importAvailable,
    }),
    [
      role,
      publisherHours,
      logsHours,
      installedOn,
      userSpecifiedHasAnnualGoal,
      serviceReports,
      buddiesAvailable,
      passkeysAvailable,
      recoveryKeyAvailable,
      importAvailable,
      cloudSyncAvailable,
      cloudSyncOptedIn,
    ]
  )

  const visibleSteps = useMemo(
    () => visibleOnboardingSteps(showIfCtx),
    [showIfCtx]
  )

  const [stepIndex, setStepIndex] = useState(() =>
    resumeStepIndex(
      onboardingStepId,
      visibleOnboardingSteps(showIfCtx),
      hasCompletedProfileSetup
    )
  )

  useEffect(() => {
    setStepIndex((idx) => Math.min(idx, Math.max(0, visibleSteps.length - 1)))
  }, [visibleSteps.length])

  const skipFirstPersist = useRef(true)
  useEffect(() => {
    if (skipFirstPersist.current) {
      skipFirstPersist.current = false
      return
    }
    const id = visibleSteps[stepIndex]?.id
    if (id && id !== onboardingStepId) {
      set({ onboardingStepId: id })
    }
  }, [stepIndex, visibleSteps, onboardingStepId, set])

  const isFocused = useIsFocused()
  const onboardingStartedAt = useRef(Date.now())
  const stepViewedAt = useRef(Date.now())
  const lastViewedStep = useRef<StepId | null>(null)
  const initialStepId = useRef(onboardingStepId)
  const awaitingGdprChoice = () => {
    const prefs = usePreferences.getState()
    return (
      !prefs.dataProtectionModeSetByUser &&
      isDataProtectionRegion(getLocales()[0]?.regionCode)
    )
  }

  useEffect(() => {
    const step = visibleSteps[stepIndex]
    if (!isFocused || !step || lastViewedStep.current === step.id) return
    if (lastViewedStep.current === null && !awaitingGdprChoice()) {
      analytics.capture(
        initialStepId.current ? 'onboarding_resumed' : 'onboarding_started',
        {
          step_id: step.id,
        }
      )
    }
    lastViewedStep.current = step.id
    stepViewedAt.current = Date.now()
  }, [stepIndex, visibleSteps, isFocused])

  const branchOrigin = useRef<number | null>(null)
  const cloudSyncConfigEnabled = usePreferences(
    (s) => s.cloudSyncConfig?.enabled === true
  )
  const currentId = visibleSteps[stepIndex]?.id
  const welcoming = currentId === 'hero' || currentId === 'featureTour'
  useEffect(() => {
    if (welcoming) prefetchCloudSyncRestore()
  }, [welcoming, cloudSyncConfigEnabled])

  const goNext = useCallback(() => {
    const preferences = usePreferences.getState()
    const step = visibleSteps[stepIndex]
    const welcomeBack = visibleSteps.findIndex(
      (s) => s.id === 'pickUpWhereLeftOff'
    )
    const redirect =
      (step?.id === 'hero' || step?.id === 'featureTour') &&
      welcomeBack >= 0 &&
      cloudSyncRestoreWaiting()
    const target = redirect
      ? welcomeBack
      : nextLinearStep(
          visibleSteps,
          step?.branch ? (branchOrigin.current ?? 0) : stepIndex
        )
    if (!awaitingGdprChoice()) {
      analytics.capture('onboarding_step_completed', {
        step_id: step?.id,
        elapsed_ms: Date.now() - stepViewedAt.current,
        next_step_id: visibleSteps[target]?.id ?? 'complete',
        ...(preferences.dataProtectionMode
          ? {}
          : { publisher_role: preferences.role }),
        ...(visibleSteps[stepIndex]?.id === 'hoursLogging'
          ? { selected_option: preferences.logsHours ? 'yes' : 'no' }
          : {}),
        ...(visibleSteps[stepIndex]?.id === 'defaultNav'
          ? { selected_option: preferences.defaultNavigationMapProvider }
          : {}),
        ...(visibleSteps[stepIndex]?.id === 'cloudSync'
          ? { selected_option: cloudSyncOptedOut(preferences) ? 'off' : 'on' }
          : {}),
        ...(visibleSteps[stepIndex]?.id === 'buddies'
          ? {
              selected_option: useBuddies
                .getState()
                .outgoingInvites.some(
                  (invite) => invite.createdAt >= onboardingStartedAt.current
                )
                ? 'invited'
                : 'skipped',
            }
          : {}),
      })
    }
    if (redirect) {
      branchOrigin.current = stepIndex
      setStepIndex(welcomeBack)
      return
    }
    if (target < 0) {
      completeGuidedOnboarding()
      return
    }
    if (step?.id === 'featureTour')
      usePreferences.getState().set(freshSetupPreferences(preferences))
    setStepIndex(target)
  }, [stepIndex, visibleSteps])

  const goBack = useCallback(() => {
    setStepIndex((idx) => {
      if (visibleSteps[idx]?.branch) return branchOrigin.current ?? 0
      return previousLinearStep(visibleSteps, idx)
    })
  }, [visibleSteps])

  const goToStep = useCallback(
    (id: StepId) => {
      const target = visibleSteps.findIndex((s) => s.id === id)
      if (target >= 0) {
        if (visibleSteps[target].branch) branchOrigin.current = stepIndex
        setStepIndex(target)
      }
    },
    [visibleSteps, stepIndex]
  )

  const current = visibleSteps[stepIndex]

  const progress = useMemo<OnboardingProgress>(() => {
    if (!current?.countsTowardProgress) return {}
    const totalSteps = visibleSteps.filter((s) => s.countsTowardProgress).length
    const currentStep = visibleSteps
      .slice(0, stepIndex + 1)
      .filter((s) => s.countsTowardProgress).length
    return { currentStep, totalSteps }
  }, [visibleSteps, stepIndex, current])

  if (!current) return null
  const StepComponent = STEP_COMPONENTS[current.id]

  return (
    <OnboardingProgressContext.Provider value={progress}>
      <OnboardingKeyboardProvider>
        <View style={{ flexGrow: 1 }}>
          {current.id === 'hero' ? (
            <StepOne goBack={goBack} goNext={goNext} goToStep={goToStep} />
          ) : (
            <StepComponent
              goBack={goBack}
              goNext={goNext}
              buddiesAvailable={buddiesAvailable}
              resumed={initialStepId.current === current.id}
            />
          )}
        </View>
      </OnboardingKeyboardProvider>
    </OnboardingProgressContext.Provider>
  )
}

export default OnBoarding
