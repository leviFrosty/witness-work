import { useMemo, useRef, type ReactNode } from 'react'
import { Platform, Pressable, ScrollView, View, StyleSheet } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { Check, Minus, X, UserPlus, ChevronDown } from 'lucide-react-native'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import Avatar, { AvatarBadge } from '@/components/ui/Avatar'
import LucideIcon from '@/components/ui/LucideIcon'
import IconButton from '@/components/ui/IconButton'
import Text from '@/components/ui/MyText'
import useReadableAccent from '@/hooks/useReadableAccent'
import { formatMinutesConcise } from '@/lib/minutes'
import useTheme from '@/contexts/theme'
import { formatStartTime, formatDisplay } from '@/lib/dates'
import { alignText, forwardSign } from '@/lib/direction'
import i18n from '@/lib/locales'
import { formatPlainNumber } from '@/lib/numbers'
import { buddyColor } from '../lib/buddyColors'
import { buddyDisplayName } from '../lib/buddyProfile'
import {
  adjustTime,
  layoutSchedule,
  covers,
  SNAP,
  DAY_MINUTES,
  type DragPart,
  type PlanTime,
  type ScheduleDay,
} from '../lib/findTimeTogether'
import type { Buddy } from '../lib/state'
import { ScheduleGrip } from './ScheduleWeek'
import { useProfile } from '@/stores/profile'
import { buddyProfileAvatar } from './BuddyAvatar'

const compactIOS = (wide: boolean) => Platform.OS === 'ios' && !wide
const stepFor = (wide: boolean) => (compactIOS(wide) ? 5 : SNAP)
const ROW = 44
const PEOPLE = 290
const HEADING = 80
const hourWidth = (wide: boolean) => (wide ? 62 : compactIOS(wide) ? 60 : 46)
const clock = (minute: number) =>
  formatPlainNumber(Math.floor(minute / 60) % 24).padStart(2, '0') +
  ':' +
  formatPlainNumber(minute % 60).padStart(2, '0')
const hours = Array.from({ length: 24 }, (_, i) => i)
const range = (time: PlanTime) =>
  i18n.t('planDetails_timeRange', {
    start: formatStartTime(time.s),
    end: formatStartTime(time.s + time.m),
  })

type Props = {
  day: ScheduleDay
  people: Buddy[]
  time: PlanTime
  wide: boolean
  now?: number
  anytime: boolean
  onChange: (time: PlanTime) => void
  showPlans: (index: number) => void
  editPeople: () => void
  remove: (buddy: Buddy) => void
}

function DragTarget({
  part,
  time,
  onChange,
  wide,
  children,
}: Pick<Props, 'time' | 'onChange' | 'wide'> & {
  part: DragPart
  children: ReactNode
}) {
  const ios = compactIOS(wide)
  const step = stepFor(wide)
  const scale = hourWidth(wide) / 60
  const origin = useRef(time)
  const pan = Gesture.Pan()
    .runOnJS(true)
    .minDistance(1)
    .onBegin(() => {
      origin.current = time
    })
    .onUpdate((e) =>
      onChange(
        adjustTime(
          origin.current,
          part,
          (wide ? e.translationX * forwardSign() : e.translationY) / scale,
          step
        )
      )
    )
  const start = part === 'start'
  const edge = (time.s + (start ? 0 : time.m)) * scale - 22
  return (
    <GestureDetector gesture={pan} touchAction='none'>
      <View
        testID={'schedule-' + part}
        accessible
        accessibilityRole='adjustable'
        accessibilityLabel={i18n.t(
          part === 'move'
            ? 'buddies_proposedTime'
            : start
              ? 'planForm_startTime'
              : 'buddies_scheduleEnd'
        )}
        accessibilityValue={{ text: range(time) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) =>
          onChange(
            adjustTime(
              time,
              part,
              e.nativeEvent.actionName === 'increment' ? step : -step,
              step
            )
          )
        }
        style={
          part === 'move'
            ? {
                position: 'absolute',
                ...(wide
                  ? {
                      left: time.s * scale,
                      width: time.m * scale,
                      top: 0,
                      bottom: 0,
                    }
                  : {
                      top: time.s * scale,
                      height: time.m * scale,
                      left: 0,
                      right: 0,
                    }),
              }
            : {
                position: 'absolute',
                width: 44,
                height: 44,
                alignItems: 'center',
                justifyContent: 'center',
                ...(wide
                  ? start
                    ? { left: edge, top: ROW * 2 - 22 }
                    : { left: edge, bottom: ROW / 2 - 22 }
                  : start
                    ? { top: edge, right: ios ? 15 : 2 }
                    : { top: edge, left: ios ? 15 : 2 }),
              }
        }
      >
        {children}
      </View>
    </GestureDetector>
  )
}

function Selection(
  props: Pick<Props, 'wide' | 'time' | 'onChange'> & {
    matched: boolean
    outside: number
  }
) {
  const { time, wide, matched } = props
  const theme = useTheme()
  const duration = [
    time.m >= 60 &&
      formatPlainNumber(Math.floor(time.m / 60)) + i18n.t('hoursCompact'),
    time.m % 60 > 0 &&
      formatPlainNumber(time.m % 60) + i18n.t('minutesCompact'),
  ]
    .filter(Boolean)
    .join(' ')
  const ios = compactIOS(wide)
  const { colors } = theme
  const accent = useReadableAccent()
  const tint =
    wide || matched
      ? accent
      : ios && props.outside
        ? colors.error
        : colors.textAlt
  const status = matched
    ? i18n.t('buddies_scheduleAll')
    : props.outside
      ? i18n.t('buddies_scheduleCount', { count: props.outside })
      : i18n.t('buddies_scheduleUnknown')
  const label = {
    fontFamily: theme.fonts.semiBold,
    fontSize: 13,
    color: colors.textInverse,
  } as const
  const handle = (
    <View
      style={{
        height: wide ? 13 : 14,
        width: wide ? 13 : 14,
        borderRadius: 999,
        backgroundColor: 'white',
        borderWidth: wide ? 2 : 1,
        borderColor: tint,
      }}
    />
  )
  return (
    <>
      <DragTarget {...props} part='move'>
        <View
          style={{
            flex: 1,
            overflow: 'hidden',
            borderRadius: theme.numbers.borderRadiusMd,
            borderCurve: 'continuous',
            borderColor: tint,
            backgroundColor: wide ? colors.accentTranslucent : tint,
            ...(wide
              ? { borderWidth: 2 }
              : {
                  justifyContent: 'center',
                  paddingHorizontal: inputLayout.horizontalPadding,
                  marginHorizontal: 2,
                  marginVertical: time.m > 16 ? 1 : 0,
                  gap: time.m >= 75 ? 8 : 0,
                }),
          }}
        >
          {ios && (
            <View
              style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
            >
              <View style={{ flex: 1, gap: 4 }}>
                <Text numberOfLines={1} adjustsFontSizeToFit style={label}>
                  {range(time)}
                </Text>
                {time.m >= 40 && (
                  <Text numberOfLines={1} style={label}>
                    {formatMinutesConcise(time.m, 'short').toLocaleLowerCase()}
                  </Text>
                )}
              </View>
              <Text
                adjustsFontSizeToFit
                numberOfLines={1}
                style={{ ...label, maxWidth: '48%' }}
              >
                {status}
              </Text>
            </View>
          )}
          {!wide && !ios && time.m >= 15 && (
            <Text
              numberOfLines={1}
              style={{
                color: colors.textInverse,
                fontFamily: theme.fonts.medium,
                fontSize: time.m < 30 ? 9 : 11,
              }}
            >
              {clock(time.s) + ' → ' + clock(time.s + time.m)}
            </Text>
          )}
          {!wide && !ios && time.m >= 45 && (
            <Text style={{ color: colors.textInverse, fontSize: 11 }}>
              {duration}
            </Text>
          )}
        </View>
      </DragTarget>
      <DragTarget {...props} part='start'>
        {handle}
      </DragTarget>
      <DragTarget {...props} part='end'>
        {handle}
      </DragTarget>
    </>
  )
}

export default function ScheduleTimeline({
  day,
  people,
  time,
  wide,
  onChange,
  showPlans,
  editPeople,
  remove,
  anytime,
  now,
}: Props) {
  const theme = useTheme()
  const { colors, fonts } = theme
  const ios = compactIOS(wide)
  const accent = useReadableAccent()
  const HOUR = hourWidth(wide)
  const GUTTER = ios ? 64 : 51
  const right = 8
  const step = stepFor(wide)
  const current = ios ? now : undefined
  const scale = HOUR / 60
  const scroll = useRef<ScrollView>(null)
  const profileAvatar = useProfile((s) => s.avatar)
  const participants = [undefined, ...people]
  const rows = participants.map((buddy, i) => {
    const plans = day.plans[i]
    const name = buddy ? buddyDisplayName(buddy) : i18n.t('buddies_you')
    const match = !anytime && covers(plans, time)
    const color = buddy ? buddyColor(theme, buddy) : colors.purple
    const outside = !anytime && !match && plans.some((p) => p.s !== undefined)
    const status = match
      ? i18n.t('buddies_plansOverlap')
      : i18n.t(outside ? 'buddies_scheduleOutside' : 'buddies_scheduleUnknown')
    return { buddy, plans, name, match, outside, status, color }
  })
  const matched = rows.every((row) => row.match)
  const person = (row: (typeof rows)[number], i: number) => (
    <Pressable
      key={i}
      accessibilityRole='button'
      accessibilityLabel={row.name + ', ' + row.status}
      onPress={() => showPlans(i)}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: wide ? 'flex-start' : 'center',
        gap: 9,
        height: wide ? ROW : MIN_TOUCH_TARGET,
        ...(wide ? { flex: 1 } : { width: MIN_TOUCH_TARGET }),
      }}
    >
      <Avatar
        size={wide ? 25 : 31}
        name={row.name}
        avatar={
          ios && !row.buddy
            ? profileAvatar
            : buddyProfileAvatar(row.buddy?.avatar)
        }
        background={row.color}
      >
        {!wide && (
          <AvatarBadge
            icon={row.match ? Check : ios && row.outside ? X : Minus}
            color={
              row.match
                ? accent
                : ios && row.outside
                  ? colors.error
                  : colors.textAlt
            }
          />
        )}
      </Avatar>
      {wide && (
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} style={{ fontSize: 14 }}>
            {row.name}
          </Text>
          <Text
            numberOfLines={1}
            style={{
              fontSize: 12,
              color: row.match ? accent : colors.textAlt,
            }}
          >
            {row.status}
          </Text>
        </View>
      )}
    </Pressable>
  )
  const add = (
    <IconButton
      icon={UserPlus}
      accessibilityLabel={i18n.t('buddies_chooseToCompare')}
      onPress={editPeople}
      size='lg'
      frame
    />
  )
  const line = { borderBottomWidth: 1, borderColor: colors.border }
  const blocks = wide
    ? [{ plans: day.overlaps, name: '' }, { plans: [], name: '' }, ...rows]
    : rows
  const events = useMemo(
    () =>
      wide
        ? [day.overlaps, [], ...day.plans].flatMap((plans, person) =>
            plans.flatMap(({ s, m }) =>
              s === undefined
                ? []
                : [
                    {
                      s,
                      m: Math.min(m, DAY_MINUTES - s),
                      person,
                      column: 0,
                      columns: 1,
                    },
                  ]
            )
          )
        : layoutSchedule(day.plans),
    [day, wide]
  )
  const extent = DAY_MINUTES * scale
  const grid = (
    <ScrollView
      ref={scroll}
      horizontal={wide}
      style={{ flex: 1, ...(ios && { backgroundColor: colors.card }) }}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout
        const offset = Math.max(
          0,
          wide
            ? Math.floor(time.s / 60 - Math.min(4, (width * 0.55) / HOUR)) *
                HOUR
            : time.s * scale +
                12 -
                (ios
                  ? Math.min(
                      height * 0.58,
                      Math.max(20, height - time.m * scale - 14)
                    )
                  : height * 0.33)
        )
        scroll.current?.scrollTo({
          ...(wide ? { x: offset } : { y: offset }),
          animated: false,
        })
      }}
    >
      <View
        style={
          wide
            ? { width: extent, height: (rows.length + 2) * ROW + HEADING }
            : {
                height: extent + 24,
                paddingLeft: GUTTER,
                paddingRight: right,
                paddingVertical: 12,
              }
        }
      >
        {ios && (
          <View
            pointerEvents='none'
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: 0,
              width: GUTTER,
              backgroundColor: colors.backgroundLighter,
              borderEndWidth: 1,
              borderColor: colors.border,
            }}
          />
        )}
        {hours.map((hour) => (
          <View
            key={hour}
            pointerEvents='none'
            style={{
              position: 'absolute',
              borderColor: colors.border,
              ...(wide
                ? {
                    top: HEADING - 40,
                    bottom: 0,
                    left: hour * HOUR,
                    width: HOUR,
                    borderStartWidth: 1,
                  }
                : {
                    left: GUTTER,
                    right,
                    top: hour * HOUR + 12,
                    height: HOUR,
                    borderTopWidth: 1,
                    backgroundColor:
                      !ios && (hour < 8 || hour >= 18)
                        ? colors.backgroundLighter
                        : undefined,
                  }),
            }}
          >
            <Text
              numberOfLines={1}
              style={{
                position: 'absolute',
                fontSize: wide ? 14 : ios ? 11 : 10,
                ...(ios && {
                  opacity:
                    current !== undefined && Math.abs(current - hour * 60) < 14
                      ? 0
                      : 1,
                }),
                color: wide ? colors.text : colors.textAlt,
                ...(wide
                  ? { top: 11, left: 8 }
                  : {
                      top: -7,
                      right: '100%',
                      width: GUTTER,
                      paddingRight: ios ? 6 : 8,
                      textAlign: alignText('end'),
                    }),
              }}
            >
              {wide || ios
                ? formatStartTime(hour * 60).replace(':00', '')
                : clock(hour * 60)}
            </Text>
            {!wide && (
              <View
                style={{
                  position: 'absolute',
                  borderColor: colors.border,
                  borderStyle: 'dashed',
                  top: HOUR / 2,
                  left: 0,
                  right: 0,
                  borderTopWidth: 1,
                }}
              />
            )}
          </View>
        ))}
        <View
          style={
            wide
              ? {
                  marginTop: HEADING,
                  flex: 1,
                  borderTopWidth: 1,
                  borderTopColor: line.borderColor,
                }
              : { flex: 1 }
          }
        >
          <GestureDetector
            touchAction={wide ? 'pan-x' : 'pan-y'}
            gesture={Gesture.Tap()
              .runOnJS(true)
              .onEnd((e, ok) => {
                if (!ok) return
                const pos = wide
                  ? forwardSign() === 1
                    ? e.x
                    : extent - e.x
                  : e.y
                onChange({
                  ...time,
                  s: Math.max(
                    0,
                    Math.min(
                      DAY_MINUTES - time.m,
                      Math.round(pos / scale / step) * step
                    )
                  ),
                })
              })}
          >
            <View testID='schedule-grid' style={StyleSheet.absoluteFill} />
          </GestureDetector>
          {wide &&
            blocks.map((_, i) => (
              <View
                key={i}
                pointerEvents='none'
                style={{
                  position: 'absolute',
                  height: ROW,
                  top: i * ROW,
                  left: 0,
                  right: 0,
                  ...line,
                  backgroundColor: i === 1 ? colors.card : undefined,
                }}
              />
            ))}
          {events.map(({ s, m: duration, person: i, column, columns }, j) => {
            const row = blocks[i]
            return (
              <Pressable
                key={j}
                accessibilityRole='button'
                accessibilityLabel={[row.name, range({ s, m: duration })]
                  .filter(Boolean)
                  .join(', ')}
                onPress={() => {
                  onChange({ s, m: duration })
                  if (!wide || i > 1) showPlans(wide ? i - 2 : i)
                }}
                style={{
                  position: 'absolute',
                  overflow: 'hidden',
                  borderRadius: theme.numbers.borderRadiusMd,
                  borderCurve: 'continuous',
                  ...(wide
                    ? {
                        backgroundColor: i === 0 ? accent : colors.textAlt,
                        top: i * ROW + 6,
                        height: ROW - 12,
                        left: s * scale,
                        width: duration * scale,
                      }
                    : {
                        backgroundColor: colors.border,
                        borderStartColor: colors.card,
                        borderStartWidth: ios ? 1 : 2,
                        left: `${(100 * column) / columns}%` as const,
                        width: `${100 / columns}%` as const,
                        top: s * scale + 1,
                        height: Math.max(1, duration * scale - 2),
                      }),
                }}
              >
                {!wide && (
                  <Text
                    numberOfLines={1}
                    style={{
                      paddingHorizontal: 12,
                      paddingTop: duration >= 40 ? 7 : 3,
                      fontSize: ios ? 13 : 11,
                      fontFamily: fonts.medium,
                      color: colors.text,
                    }}
                  >
                    {row.name}
                  </Text>
                )}
              </Pressable>
            )
          })}
          {current !== undefined && (
            <View
              pointerEvents='none'
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                top: current * scale,
                height: 1,
                backgroundColor: accent,
              }}
            >
              <View
                style={{
                  width: 5,
                  height: 5,
                  borderRadius: 3,
                  top: -2,
                  left: -2,
                  backgroundColor: accent,
                }}
              />
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                style={{
                  fontSize: 11,
                  color: accent,
                  position: 'absolute',
                  right: '100%',
                  width: GUTTER,
                  top: -7,
                  paddingRight: 6,
                  textAlign: alignText('end'),
                }}
              >
                {formatStartTime(current)}
              </Text>
            </View>
          )}
          {!anytime && (
            <Selection
              wide={wide}
              time={time}
              onChange={onChange}
              matched={matched}
              outside={rows.filter((row) => row.outside).length}
            />
          )}
        </View>
      </View>
    </ScrollView>
  )
  if (wide)
    return (
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ flexDirection: 'row' }}
      >
        <View
          style={{
            width: PEOPLE,
            borderEndWidth: 1,
            borderColor: line.borderColor,
          }}
        >
          <View style={{ height: HEADING, ...line }} />
          <View
            style={{
              height: ROW,
              ...line,
              justifyContent: 'center',
              paddingHorizontal: 14,
            }}
          >
            <Text style={{ fontSize: 14, fontFamily: fonts.medium }}>
              {i18n.t('buddies_plansOverlap')}
            </Text>
          </View>
          <View
            style={{
              height: ROW,
              ...line,
              flexDirection: 'row',
              alignItems: 'center',
              paddingHorizontal: 14,
              gap: 8,
            }}
          >
            <LucideIcon icon={ChevronDown} size={16} color={colors.text} />
            <Text style={{ fontSize: 14, fontFamily: fonts.semiBold, flex: 1 }}>
              {i18n.t('buddies_scheduleAttendees')}
            </Text>
            {add}
          </View>
          {rows.map((row, i) => (
            <View
              key={i}
              style={{
                height: ROW,
                ...line,
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: 14,
              }}
            >
              {person(row, i)}
              {row.buddy && (
                <IconButton
                  icon={X}
                  size='md'
                  onPress={() => remove(row.buddy!)}
                  accessibilityLabel={i18n.t('buddies_scheduleRemove', {
                    name: row.name,
                  })}
                />
              )}
            </View>
          ))}
        </View>
        <View style={{ flex: 1 }}>
          <View
            style={{
              height: 40,
              ...line,
              paddingHorizontal: 8,
              justifyContent: 'center',
            }}
          >
            <Text style={{ fontSize: 16 }}>
              {formatDisplay(day.day, 'dddd, LL')}
            </Text>
          </View>
          <View style={{ marginTop: -40, flex: 1 }}>{grid}</View>
        </View>
      </ScrollView>
    )
  return (
    <>
      {grid}
      <View
        style={{
          borderTopWidth: ios ? 0 : 1,
          borderColor: line.borderColor,
          flexDirection: 'row',
          alignItems: 'center',
          height: ios ? 70 : 64,
          paddingHorizontal: ios ? 0 : 8,
          ...(ios && {
            paddingTop: 16,
            backgroundColor: colors.backgroundLighter,
            borderTopStartRadius: inputLayout.sectionRadius,
            borderTopEndRadius: inputLayout.sectionRadius,
            borderCurve: 'continuous',
            boxShadow: '0 -3px 10px #0002',
          }),
        }}
      >
        {ios && (
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0 }}>
            <ScheduleGrip
              up
              label={i18n.t('buddies_chooseToCompare')}
              onPress={editPeople}
            />
          </View>
        )}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={ios ? undefined : { marginStart: MIN_TOUCH_TARGET }}
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: 'center',
            paddingHorizontal: ios ? 36 : 0,
          }}
        >
          {rows.map(person)}
        </ScrollView>
        {!ios && (
          <View style={{ width: MIN_TOUCH_TARGET, alignItems: 'center' }}>
            {add}
          </View>
        )}
      </View>
    </>
  )
}
