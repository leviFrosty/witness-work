import { ComponentType, useCallback, useEffect, useMemo } from 'react'
import { StackActions, useIsFocused } from '@react-navigation/native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import StepOne from '@/features/onboarding/components/steps/One'
import StepTwo from '@/features/onboarding/components/steps/Two'
import StepHoursLogging from '@/features/onboarding/components/steps/HoursLogging'
import StepThree from '@/features/onboarding/components/steps/Three'
import CalendarSync from '@/features/onboarding/components/steps/CalendarSync'
import StepDefaultNav from '@/features/onboarding/components/steps/DefaultNav'
import DataProtection from '@/features/onboarding/components/steps/DataProtection'
import CloudSync from '@/features/onboarding/components/steps/CloudSync'
import ProfileSetup from '@/features/onboarding/components/steps/ProfileSetup'
import ProfileSetupPioneerDate from '@/features/onboarding/components/steps/ProfileSetupPioneerDate'
import WelcomeBack from '@/features/onboarding/components/steps/WelcomeBack'
import ImportRecords from '@/features/onboarding/components/steps/ImportRecords'
import FounderNote from '@/features/onboarding/components/steps/FounderNote'
import FeatureTour from '@/features/onboarding/components/steps/FeatureTour'
import PlanMonth from '@/features/onboarding/components/steps/PlanMonth'
import Buddies from '@/features/onboarding/components/steps/Buddies'
import SavePasskey from '@/features/onboarding/components/steps/SavePasskey'
import SaveRecoveryKey from '@/features/onboarding/components/steps/SaveRecoveryKey'
import OnboardingBackfill from '@/features/onboarding/components/steps/OnboardingBackfill'
import ICloudRestore from '@/features/onboarding/components/steps/iCloudRestore'
import MytimeImport from '@/features/onboarding/components/steps/MytimeImport'
import {
  OnboardingProgress,
  OnboardingProgressContext,
} from '@/features/onboarding/components/OnboardingProgressContext'
import {
  type OnboardingStackParamList,
  type OnboardingSubView,
  useOnboardingFlow,
} from '@/features/onboarding/components/OnboardingFlowContext'
import {
  type StepId,
  stepProgressForId,
} from '@/features/onboarding/lib/onboardingSteps'

export interface StepProps {
  goBack: () => void
  goNext: () => void
  buddiesAvailable: boolean
  resumed: boolean
  openSubView?: (subView: OnboardingSubView) => void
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

type ScreenProps = NativeStackScreenProps<
  OnboardingStackParamList,
  'Onboarding'
>

const OnboardingStepScreen = ({ route, navigation }: ScreenProps) => {
  const stepId = route.params?.stepId ?? 'hero'
  const subView = route.params?.subView
  const branchOriginId = route.params?.branchOriginId
  const flow = useOnboardingFlow()
  const isFocused = useIsFocused()

  const {
    visibleSteps,
    buddiesAvailable,
    initialStepId,
    advanceStep,
    goToBranchStep,
    onStepFocused,
  } = flow

  useEffect(() => {
    if (isFocused && !subView) onStepFocused(stepId)
  }, [isFocused, subView, stepId, onStepFocused])

  const pushNext = useCallback(
    (params: OnboardingStackParamList['Onboarding']) => {
      navigation.dispatch(StackActions.push('Onboarding', params))
    },
    [navigation]
  )

  const goNext = useCallback(() => {
    advanceStep(stepId, branchOriginId, pushNext)
  }, [advanceStep, stepId, branchOriginId, pushNext])

  const goBack = useCallback(() => {
    if (navigation.canGoBack()) navigation.goBack()
  }, [navigation])

  const goToStep = useCallback(
    (targetStepId: StepId) => {
      goToBranchStep(stepId, targetStepId, pushNext)
    },
    [goToBranchStep, stepId, pushNext]
  )

  const openSubView = useCallback(
    (nextSubView: OnboardingSubView) => {
      pushNext({ stepId, subView: nextSubView, branchOriginId })
    },
    [pushNext, stepId, branchOriginId]
  )

  const resumed = initialStepId === stepId

  const progress = useMemo<OnboardingProgress>(() => {
    const computed = stepProgressForId(visibleSteps, stepId)
    if (resumed || subView) {
      return {
        currentStep: computed.currentStep,
        totalSteps: computed.totalSteps,
      }
    }
    return computed
  }, [visibleSteps, stepId, resumed, subView])

  const renderContent = () => {
    if (subView === 'icloud') {
      return <ICloudRestore goBack={goBack} goNext={goNext} />
    }
    if (subView === 'cloud_sync') {
      return <ICloudRestore provider='cloud' goBack={goBack} goNext={goNext} />
    }
    if (subView === 'mytime') {
      return <MytimeImport goBack={goBack} goNext={goNext} />
    }
    if (stepId === 'hero') {
      return <StepOne goBack={goBack} goNext={goNext} goToStep={goToStep} />
    }
    const StepComponent = STEP_COMPONENTS[stepId]
    return (
      <StepComponent
        goBack={goBack}
        goNext={goNext}
        openSubView={openSubView}
        buddiesAvailable={buddiesAvailable}
        resumed={resumed}
      />
    )
  }

  return (
    <OnboardingProgressContext.Provider value={progress}>
      {renderContent()}
    </OnboardingProgressContext.Provider>
  )
}

export default OnboardingStepScreen
