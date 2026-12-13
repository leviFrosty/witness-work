import {
  type NavigationAction,
  type Router,
  type StackNavigationState,
  useIsFocused,
} from '@react-navigation/native'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Platform, View } from 'react-native'
import { calendarBridgeAvailable } from '../../../../modules/calendar-bridge'
import { accountKeyAvailable } from '@/app/account/accountKey'
import createSystemBackStackNavigator from '@/app/navigation/createSystemBackStackNavigator'
import { cloudSyncOptedOut } from '@/features/onboarding/components/steps/CloudSync'
import { forgetRememberedPasskeys } from '@/features/onboarding/components/steps/SavePasskey'
import { forgetOnboardingAccountState } from '@/features/onboarding/lib/onboardingCloudSyncAccount'
import { OnboardingKeyboardProvider } from '@/features/onboarding/components/OnboardingFooter'
import {
  OnboardingFlowContext,
  type OnboardingFlowContextValue,
  type OnboardingStackParamList,
} from '@/features/onboarding/components/OnboardingFlowContext'
import OnboardingStepScreen from '@/features/onboarding/components/OnboardingStepScreen'
import useOnboardingBuddiesAvailable from '@/features/onboarding/hooks/useOnboardingBuddiesAvailable'
import useOnboardingPasskeysAvailable from '@/features/onboarding/hooks/useOnboardingPasskeysAvailable'
import useOnboardingCloudSyncAvailable from '@/features/onboarding/hooks/useOnboardingCloudSyncAvailable'
import useImportAvailable from '@/features/onboarding/hooks/useImportAvailable'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { hasReportsInCatchUpWindow } from '@/features/service-reports/components/OnboardingBackfillForm'
import { usePreferences } from '@/stores/preferences'
import useServiceReport from '@/stores/serviceReport'
import { useProfile } from '@/stores/profile'
import {
  initialOnboardingStepIds,
  nextLinearStep,
  onboardingSteps,
  reachedStep,
  type StepId,
  type StepShowIfContext,
  visibleOnboardingSteps,
} from '@/features/onboarding/lib/onboardingSteps'
import { completeGuidedOnboarding } from '@/features/onboarding/lib/completeGuidedOnboarding'
import { getLocales } from 'expo-localization'
import { isDataProtectionRegion } from '@/lib/dataProtection'
import { analytics } from '@/lib/analytics'
import { hasCapability } from '@/lib/platformCapabilities'
import { freshSetupPreferences } from '@/lib/syncPreferencePolicy'
import {
  cloudSyncRestoreWaiting,
  prefetchCloudSyncRestore,
} from '@/app/sync/cloudSyncRestore'
import useTheme from '@/contexts/theme'

const OnboardingStack =
  createSystemBackStackNavigator<OnboardingStackParamList>()

const awaitingGdprChoice = () => {
  const prefs = usePreferences.getState()
  return (
    !prefs.dataProtectionModeSetByUser &&
    isDataProtectionRegion(getLocales()[0]?.regionCode)
  )
}

const OnBoarding = () => {
  const theme = useTheme()
  const isOuterFocused = useIsFocused()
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
  } = usePreferences()
  const { serviceReports } = useServiceReport()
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

  const [initialStepIds] = useState<StepId[]>(() =>
    initialOnboardingStepIds(
      onboardingStepId,
      visibleOnboardingSteps(showIfCtx),
      hasCompletedProfileSetup
    )
  )

  const [activeStepId, setActiveStepId] = useState<StepId>(
    () => initialStepIds[initialStepIds.length - 1] ?? 'hero'
  )

  const initialStepIdRef = useRef(onboardingStepId)
  const skipFirstPersist = useRef(true)
  const onboardingStartedAt = useRef(Date.now())
  const stepViewedAt = useRef(Date.now())
  const lastViewedStep = useRef<StepId | null>(null)

  const cloudSyncConfigEnabled = usePreferences(
    (s) => s.cloudSyncConfig?.enabled === true
  )
  const welcoming = activeStepId === 'hero' || activeStepId === 'featureTour'
  useEffect(() => {
    if (welcoming) prefetchCloudSyncRestore()
  }, [welcoming, cloudSyncConfigEnabled])

  const onStepFocused = useCallback(
    (stepId: StepId) => {
      setActiveStepId(stepId)

      if (skipFirstPersist.current) {
        skipFirstPersist.current = false
      } else if (stepId !== usePreferences.getState().onboardingStepId) {
        set({ onboardingStepId: stepId })
      }

      if (!isOuterFocused || lastViewedStep.current === stepId) return
      if (lastViewedStep.current === null && !awaitingGdprChoice()) {
        analytics.capture(
          initialStepIdRef.current
            ? 'onboarding_resumed'
            : 'onboarding_started',
          {
            step_id: stepId,
          }
        )
      }
      lastViewedStep.current = stepId
      stepViewedAt.current = Date.now()
    },
    [isOuterFocused, set]
  )

  const advanceStep = useCallback<OnboardingFlowContextValue['advanceStep']>(
    (fromStepId, branchOriginId, pushNext) => {
      const preferences = usePreferences.getState()
      let stepIndex = visibleSteps.findIndex((s) => s.id === fromStepId)
      const step = stepIndex >= 0 ? visibleSteps[stepIndex] : undefined

      const welcomeBack = visibleSteps.findIndex(
        (s) => s.id === 'pickUpWhereLeftOff'
      )
      const redirect =
        (fromStepId === 'hero' || fromStepId === 'featureTour') &&
        welcomeBack >= 0 &&
        cloudSyncRestoreWaiting()

      let originIndex = stepIndex
      if (step?.branch) {
        const foundOrigin = branchOriginId
          ? visibleSteps.findIndex((s) => s.id === branchOriginId)
          : -1
        originIndex = foundOrigin >= 0 ? foundOrigin : 0
      } else if (stepIndex < 0) {
        const canonicalOrder = onboardingSteps.findIndex(
          (s) => s.id === fromStepId
        )
        const nextIdx = visibleSteps.findIndex(
          (s) => onboardingSteps.indexOf(s) > canonicalOrder
        )
        stepIndex = nextIdx >= 0 ? nextIdx - 1 : visibleSteps.length - 1
        originIndex = stepIndex
      }

      const target = redirect
        ? welcomeBack
        : nextLinearStep(visibleSteps, originIndex)

      if (!awaitingGdprChoice()) {
        analytics.capture('onboarding_step_completed', {
          step_id: fromStepId,
          elapsed_ms: Date.now() - stepViewedAt.current,
          next_step_id: visibleSteps[target]?.id ?? 'complete',
          ...(preferences.dataProtectionMode
            ? {}
            : { publisher_role: preferences.role }),
          ...(fromStepId === 'hoursLogging'
            ? { selected_option: preferences.logsHours ? 'yes' : 'no' }
            : {}),
          ...(fromStepId === 'defaultNav'
            ? { selected_option: preferences.defaultNavigationMapProvider }
            : {}),
          ...(fromStepId === 'cloudSync'
            ? { selected_option: cloudSyncOptedOut(preferences) ? 'off' : 'on' }
            : {}),
          ...(fromStepId === 'buddies'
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
        pushNext({ stepId: 'pickUpWhereLeftOff', branchOriginId: fromStepId })
        return
      }
      if (target < 0) {
        completeGuidedOnboarding()
        return
      }
      if (fromStepId === 'featureTour') {
        usePreferences.getState().set(freshSetupPreferences(preferences))
      }
      const nextStep = visibleSteps[target]
      if (nextStep) pushNext({ stepId: nextStep.id })
    },
    [visibleSteps]
  )

  const goToBranchStep = useCallback<
    OnboardingFlowContextValue['goToBranchStep']
  >((fromStepId, targetStepId, pushNext) => {
    pushNext({ stepId: targetStepId, branchOriginId: fromStepId })
  }, [])

  const initialStackRouter = useCallback(
    <Action extends NavigationAction>(
      original: Router<StackNavigationState<OnboardingStackParamList>, Action>
    ) => ({
      getInitialState(options: Parameters<typeof original.getInitialState>[0]) {
        const base = original.getInitialState(options)
        if (initialStepIds.length <= 1) {
          return {
            ...base,
            routes: base.routes.map((route) => ({
              ...route,
              params: { stepId: initialStepIds[0] ?? 'hero' },
            })),
          }
        }
        const baseKey = base.routes[0]?.key ?? 'Onboarding'
        const routes = initialStepIds.map((stepId, index) => ({
          key: `${baseKey}-${index}-${stepId}`,
          name: 'Onboarding' as const,
          params: { stepId },
        }))
        return {
          ...base,
          index: routes.length - 1,
          routes,
        }
      },
    }),
    [initialStepIds]
  )

  const flowValue = useMemo<OnboardingFlowContextValue>(
    () => ({
      visibleSteps,
      buddiesAvailable,
      initialStepId: initialStepIdRef.current,
      advanceStep,
      goToBranchStep,
      onStepFocused,
    }),
    [visibleSteps, buddiesAvailable, advanceStep, goToBranchStep, onStepFocused]
  )

  return (
    <OnboardingFlowContext.Provider value={flowValue}>
      <OnboardingKeyboardProvider>
        <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
          <OnboardingStack.Navigator
            initialRouteName='Onboarding'
            UNSTABLE_router={initialStackRouter}
            screenOptions={({ route }) => {
              const stepId = route.params?.stepId ?? 'hero'
              const subView = route.params?.subView
              const isFade = stepId === 'featureTour' && !subView
              const pushAnimation = Platform.select({
                ios: 'default' as const,
                android: 'slide_from_right' as const,
                web: 'default' as const,
                default: 'default' as const,
              })
              return {
                headerShown: false,
                contentStyle: { backgroundColor: theme.colors.background },
                gestureEnabled: stepId !== 'hero' || Boolean(subView),
                animation: isFade ? 'fade' : pushAnimation,
              }
            }}
          >
            <OnboardingStack.Screen
              name='Onboarding'
              component={OnboardingStepScreen}
              initialParams={{ stepId: initialStepIds[0] ?? 'hero' }}
            />
          </OnboardingStack.Navigator>
        </View>
      </OnboardingKeyboardProvider>
    </OnboardingFlowContext.Provider>
  )
}

export default OnBoarding
