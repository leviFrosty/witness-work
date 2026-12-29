import { useImperativeHandle, useState, type Ref } from 'react'
import { Platform, StyleSheet, Text, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import { MoveDiagonal2 } from 'lucide-react-native'
import i18n from '@/lib/locales'
import { qualities, useRoomGraphics } from '@/features/pet/stores/roomGraphics'
import PointerStyleView from '../../../../modules/pointer-style'
import type { RoomStats } from '../../../../modules/pixel-light'

type Panel = ReturnType<typeof useRoomGraphics.getState>['panel']
export type MonitorHandle = { sample: (stats: RoomStats | undefined) => void }

function fit(panel: Panel, width: number, height: number) {
  'worklet'
  const panelWidth = Math.min(width, Math.max(212, panel.width))
  const panelHeight = Math.min(height, Math.max(174, panel.height))
  return {
    width: panelWidth,
    height: panelHeight,
    left: Math.max(0, Math.min(panel.left, width - panelWidth)),
    top: Math.max(0, Math.min(panel.top, height - panelHeight)),
  }
}

const states = ['nominal', 'fair', 'serious', 'critical'] as const
const backends = { metal: 'Metal', vulkan: 'Vulkan', webgl2: 'WebGL2' }

export default function RoomMonitor({ ref }: { ref: Ref<MonitorHandle> }) {
  const [stats, sample] = useState<RoomStats>()
  useImperativeHandle(ref, () => ({ sample }), [])
  const shadows = useRoomGraphics((state) => state.shadows)
  const saved = useRoomGraphics((state) => state.panel)
  const bounds = useSharedValue({ width: 0, height: 0 })
  const panel = useSharedValue(saved)
  const initial = useSharedValue(saved)
  const save = (next: Panel) =>
    useRoomGraphics.getState().change({ panel: next })
  const panelStyle = useAnimatedStyle(() =>
    fit(panel.value, bounds.value.width, bounds.value.height)
  )
  const gesture = (resize: boolean) =>
    Gesture.Pan()
      .minDistance(2)
      .onStart(() => {
        initial.value = fit(
          panel.value,
          bounds.value.width,
          bounds.value.height
        )
      })
      .onUpdate(({ translationX, translationY }) => {
        const start = initial.value
        const { width, height } = bounds.value
        panel.value = fit(
          resize
            ? {
                ...start,
                width: Math.min(width - start.left, start.width + translationX),
                height: Math.min(
                  height - start.top,
                  start.height + translationY
                ),
              }
            : {
                ...start,
                left: start.left + translationX,
                top: start.top + translationY,
              },
          width,
          height
        )
      })
      .onEnd(() => scheduleOnRN(save, panel.value))
  if (!stats) return null
  const budget = stats.targetFps > 0 ? 1000 / stats.targetFps : undefined
  const quality = qualities[stats.tier + 1]
  const backend = stats.backend ?? (Platform.OS === 'ios' ? 'metal' : undefined)
  const mode = !shadows ? 'off' : stats.traced ? 'traced' : 'projected'
  const lines = [
    i18n.t('pet.graphics.timing', {
      frame: stats.frame.toFixed(2),
      tail: stats.p99.toFixed(2),
    }),
    i18n.t('pet.graphics.gpu', {
      time: stats.gpu?.toFixed(2) ?? '—',
      share:
        stats.gpu == null || !budget
          ? '—'
          : ((stats.gpu * 100) / budget).toFixed(1),
    }),
    i18n.t('pet.graphics.cpu', {
      load: stats.cpu?.toFixed(0) ?? '—',
      memory: stats.memory?.toFixed(0) ?? '—',
    }),
    i18n.t('pet.graphics.thermal', {
      state:
        stats.thermal == null || !states[stats.thermal]
          ? '—'
          : i18n.t(`pet.graphics.${states[stats.thermal]}`),
    }),
    `${i18n.t(`pet.graphics.${quality}`)} · ${i18n.t(`pet.graphics.${mode}`)}`,
  ]
  return (
    <View
      pointerEvents='box-none'
      style={StyleSheet.absoluteFill}
      onLayout={({ nativeEvent }) => {
        const { width, height } = nativeEvent.layout
        bounds.value = { width, height }
      }}
    >
      <Animated.View style={[styles.panel, panelStyle]} testID='room-monitor'>
        <GestureDetector gesture={gesture(false)}>
          <View
            style={styles.content}
            accessibilityLabel={i18n.t('pet.graphics.move')}
          >
            <Text style={styles.rate}>
              {i18n.t('pet.graphics.fps', { count: Math.round(stats.fps) })}
              {backend && ` · ${backends[backend]}`}
            </Text>
            {lines.map((line) => (
              <Text
                key={line}
                numberOfLines={1}
                adjustsFontSizeToFit
                style={styles.line}
              >
                {line}
              </Text>
            ))}
            <View style={styles.plot}>
              {stats.history.map((time, index) => (
                <View
                  key={index}
                  style={{
                    flex: 1,
                    height: `${Math.min(100, (50 * time) / (budget ?? stats.frame))}%`,
                    backgroundColor:
                      budget && time > budget * 1.25 ? '#ffc582' : '#8edbb7',
                  }}
                />
              ))}
            </View>
          </View>
        </GestureDetector>
        <GestureDetector gesture={gesture(true)}>
          <PointerStyleView
            accessories={['right', 'down']}
            style={styles.handle}
            testID='room-monitor-resize'
            accessibilityLabel={i18n.t('pet.graphics.resize')}
          >
            <MoveDiagonal2 size={18} color='#ddd5c4' />
          </PointerStyleView>
        </GestureDetector>
      </Animated.View>
    </View>
  )
}

const styles = StyleSheet.create({
  panel: {
    position: 'absolute',
    backgroundColor: 'rgba(19,22,25,0.94)',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#5a5a52',
    overflow: 'hidden',
  },
  content: { flex: 1, padding: 14, gap: 3 },
  line: { color: '#eee8d9', fontFamily: 'Menlo', fontSize: 11, lineHeight: 15 },
  rate: {
    color: '#8edbb7',
    fontWeight: '700',
    fontSize: 17,
    fontVariant: ['tabular-nums'],
  },
  plot: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 1,
    marginTop: 4,
    marginRight: 32,
  },
  handle: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: 48,
    height: 48,
    justifyContent: 'center',
    alignItems: 'center',
  },
})
