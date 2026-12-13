import { createContext, useContext } from 'react'
import type { StepDef, StepId } from '@/features/onboarding/lib/onboardingSteps'

export type OnboardingSubView = 'icloud' | 'cloud_sync' | 'mytime'

export type OnboardingStackParamList = {
  Onboarding: {
    stepId: StepId
    subView?: OnboardingSubView
    branchOriginId?: StepId
  }
}

export interface OnboardingFlowContextValue {
  visibleSteps: StepDef[]
  buddiesAvailable: boolean
  initialStepId: string | null
  advanceStep: (
    fromStepId: StepId,
    branchOriginId: StepId | undefined,
    pushNext: (params: OnboardingStackParamList['Onboarding']) => void
  ) => void
  goToBranchStep: (
    fromStepId: StepId,
    targetStepId: StepId,
    pushNext: (params: OnboardingStackParamList['Onboarding']) => void
  ) => void
  onStepFocused: (stepId: StepId) => void
}

export const OnboardingFlowContext =
  createContext<OnboardingFlowContextValue | null>(null)

export const useOnboardingFlow = (): OnboardingFlowContextValue => {
  const value = useContext(OnboardingFlowContext)
  if (!value) {
    throw new Error(
      'useOnboardingFlow must be used inside OnboardingFlowContext'
    )
  }
  return value
}
