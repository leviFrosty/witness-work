import { formatStartTime } from '@/lib/dates'
import i18n from '@/lib/locales'
import { DAY_MINUTES, minutesOfDay } from '@/lib/layoutTimeBlocks'

export { DAY_MINUTES, minutesOfDay }

export const clockLabel = (minutes: number) => {
  const label = formatStartTime(minutes % DAY_MINUTES)
  return minutes >= DAY_MINUTES
    ? i18n.t('planForm_nextDayTime', { time: label })
    : label
}

export const planTimeLabel = (date: Date, minutes: number) => {
  const start = minutesOfDay(date)
  return minutes
    ? i18n.t('planForm_timeRange', {
        start: clockLabel(start),
        end: clockLabel(start + minutes),
      })
    : clockLabel(start)
}
