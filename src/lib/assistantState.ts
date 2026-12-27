import type { AssistantEvent } from '@/types/assistant'

export type RecommendationInputsHashInput = {
  loggedAdjustedMinutes: number
  monthlyGoalMinutes: number
  dayPlanFingerprints: string[]
  recurringPlanFingerprints: string[]
  conversationDayKeys: string[]
  offDays: number[]
  meetingDays?: number[]
}

export const computeRecommendationInputsHash = (
  input: RecommendationInputsHashInput
): string => {
  const parts: (string | number)[] = [
    'v3',
    input.loggedAdjustedMinutes,
    input.monthlyGoalMinutes,
    input.dayPlanFingerprints.slice().sort().join('|'),
    input.recurringPlanFingerprints.slice().sort().join('|'),
    input.conversationDayKeys.slice().sort().join('|'),
    input.offDays
      .slice()
      .sort((a, b) => a - b)
      .join(','),
    (input.meetingDays ?? [])
      .slice()
      .sort((a, b) => a - b)
      .join(','),
  ]
  return parts.join('::')
}

export const appendAssistantEventCapped = (
  history: AssistantEvent[],
  next: AssistantEvent,
  cap: number
): AssistantEvent[] => {
  const appended = [...history, next]
  if (appended.length <= cap) return appended
  return appended.slice(appended.length - cap)
}
