import useToday from '@/hooks/useToday'
import useServiceReport from '@/stores/serviceReport'
import { recurringInvitations } from '@/features/buddies/lib/recurringInvites'

export default function useInvitedPlans() {
  const dayPlans = useServiceReport((state) => state.dayPlans)
  const recurringPlans = useServiceReport((state) => state.recurringPlans)
  const today = useToday()
  return [...dayPlans, ...recurringInvitations(recurringPlans, today.getTime())]
}
