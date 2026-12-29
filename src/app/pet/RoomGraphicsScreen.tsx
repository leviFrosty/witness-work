import { Platform, ScrollView } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { cssColor } from '@/features/pet/art/gameUi'
import {
  GameChoiceRow,
  GameRow,
  GameSection,
  GameSwitchRow,
} from '@/features/pet/components/GameRows'
import {
  GameSheetHeader,
  useGameSheetBackground,
} from '@/features/pet/components/GameSheet'
import useGamePalette from '@/features/pet/hooks/useGamePalette'
import usePetSheetInsets from '@/features/pet/hooks/usePetSheetInsets'
import { useWeatherOption } from '@/features/pet/hooks/useRoomWeather'
import {
  forecasts,
  passes,
  qualities,
  useRoomGraphics,
  type Effect,
} from '@/features/pet/stores/roomGraphics'
import { analytics } from '@/lib/analytics'
import { openURL } from '@/lib/links'
import i18n from '@/lib/locales'
import { usePreferences } from '@/stores/preferences'
import type { RootStackParamList } from '@/types/rootStack'

type Props = NativeStackScreenProps<RootStackParamList, 'PetGraphics'>

export default function RoomGraphicsScreen({ navigation }: Props) {
  const palette = useGamePalette()
  const insets = usePetSheetInsets()
  useGameSheetBackground(palette)
  const developer = usePreferences((state) => state.developerTools)
  const graphics = useRoomGraphics()
  const regionalAvailable = useWeatherOption()
  const { change } = graphics
  const toggle = (key: Effect | 'weather' | 'monitor' | 'tracing') => (
    <GameSwitchRow
      key={key}
      label={i18n.t(`pet.graphics.${key}`)}
      info={
        key === 'monitor' || key === 'tracing'
          ? i18n.t(`pet.graphics.${key}Info`)
          : undefined
      }
      value={graphics[key]}
      onValueChange={(value) => change({ [key]: value })}
      palette={palette}
    />
  )
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: cssColor(palette.paper) }}
      contentContainerStyle={{
        paddingHorizontal: 20,
        paddingTop: insets.top - 8,
        paddingBottom: 24,
        gap: 20,
      }}
    >
      <GameSheetHeader
        title={i18n.t('pet.graphics.title')}
        palette={palette}
        onBack={() => navigation.goBack()}
      />
      <GameSection palette={palette}>
        <GameChoiceRow
          label={i18n.t('pet.graphics.quality')}
          palette={palette}
          choices={qualities.map((key) => ({
            key,
            label: i18n.t(`pet.graphics.${key}`),
          }))}
          columns={2}
          value={graphics.profile}
          onChange={(profile) => {
            if (graphics.profile === profile) return
            change({ profile })
            analytics.capture('pet_quality_changed', { profile })
          }}
        />
        <GameChoiceRow
          label={i18n.t('pet.graphics.limit')}
          palette={palette}
          choices={(['max', '60', '30'] as const).map((key) => ({
            key,
            label:
              key === 'max'
                ? i18n.t('pet.graphics.max')
                : i18n.t('pet.graphics.fps', { count: Number(key) }),
          }))}
          value={graphics.limit}
          onChange={(limit) => change({ limit })}
        />
        {toggle('weather')}
        {graphics.weather && regionalAvailable && (
          <GameSwitchRow
            label={i18n.t('pet.graphics.regional')}
            description={i18n.t('pet.graphics.regionalInfo')}
            value={graphics.regional}
            onValueChange={(regional) => change({ regional })}
            palette={palette}
          />
        )}
        {graphics.weather && regionalAvailable && graphics.regional && (
          <GameRow
            label={i18n.t('pet.graphics.weatherCredit')}
            description={i18n.t('pet.graphics.weatherLicense')}
            onPress={() =>
              void openURL('https://creativecommons.org/licenses/by/4.0/')
            }
            palette={palette}
          />
        )}
        {toggle('bloom')}
      </GameSection>
      {developer && (
        <GameSection title={i18n.t('pet.graphics.tools')} palette={palette}>
          {toggle('monitor')}
          {toggle('shadows')}
          {Platform.OS === 'ios' && graphics.shadows && toggle('tracing')}
          {toggle('occlusion')}
          {toggle('shafts')}
          {toggle('bounce')}
          {graphics.bounce && toggle('emission')}
          {toggle('rim')}
          {toggle('scattering')}
          {toggle('dust')}
          {toggle('mist')}
          {toggle('seasonal')}
          {toggle('reflections')}
          {toggle('flame')}
          {graphics.weather && (
            <GameChoiceRow
              label={i18n.t('pet.graphics.forecast')}
              palette={palette}
              choices={forecasts.map((key) => ({
                key,
                label: i18n.t(`pet.graphics.${key}`),
              }))}
              value={graphics.forecast}
              columns={2}
              onChange={(forecast) => change({ forecast })}
            />
          )}
          <GameChoiceRow
            label={i18n.t('pet.graphics.pass')}
            columns={2}
            palette={palette}
            choices={passes.map((key) => ({
              key,
              label: i18n.t(`pet.graphics.${key}`),
            }))}
            value={graphics.pass}
            onChange={(pass) => change({ pass })}
          />
        </GameSection>
      )}
    </ScrollView>
  )
}
