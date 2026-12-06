import i18n from '@/lib/locales'
import { habitLabel } from '@/lib/routine/labels'
import type { RoutineHabit } from '@/types/routine'

export const habitName = habitLabel

export const habitList = (habits: readonly RoutineHabit[]): string =>
  habits.map(habitLabel).join(i18n.t('routine.reminder.separator'))
