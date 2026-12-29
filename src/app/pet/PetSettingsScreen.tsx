import { Platform, ScrollView } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { isHomeSectionShown, setHomeSectionShown } from '@/lib/homeSections'
import i18n from '@/lib/locales'
import usePet from '@/stores/pet'
import { usePreferences } from '@/stores/preferences'
import { SPECIES } from '@/features/pet/art'
import type { RootStackParamList } from '@/types/rootStack'
import PetBuddyVisitsSection from '@/app/pet/PetBuddyVisitsSection'
import PetRewardsSection from '@/app/pet/PetRewardsSection'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import { cssColor } from '@/features/pet/art/gameUi'
import {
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
import { coatName, speciesName } from '@/features/pet/lib/names'
import PetSpriteTile from '@/features/pet/render/PetSpriteTile'
import { useRoomLighting } from '@/features/pet/hooks/useRoomLighting'
import SettingsSearchTarget from '@/features/settings/components/search/SettingsSearchTarget'
import {
  SettingsScrollContext,
  useSettingsScrollReveal,
} from '@/features/settings/components/shared/SettingsScrollView'

type Props = NativeStackScreenProps<RootStackParamList, 'PetSettings'>

export default function PetSettingsScreen({ navigation }: Props) {
  const palette = useGamePalette()
  const sheetInsets = usePetSheetInsets()
  const buddiesEnabled = useBuddiesEnabled()
  const lighting = useRoomLighting()
  const homeScreenElements = usePreferences((s) => s.homeScreenElements)
  const petPromptDismissed = usePreferences((s) => s.petPromptDismissed)
  const pet = usePet((s) => s.pet)
  const { setScrollNode, setViewportHeight, reveal } = useSettingsScrollReveal()
  useGameSheetBackground(palette)

  const hasPet = pet !== null
  const look = pet
    ? SPECIES[pet.species].coatIds.length > 1
      ? `${speciesName(pet.species)} · ${coatName(pet.species, pet.coat)}`
      : speciesName(pet.species)
    : undefined

  return (
    <SettingsScrollContext value={{ reveal }}>
      <ScrollView
        ref={setScrollNode}
        onLayout={(event) => {
          setViewportHeight(event.nativeEvent.layout.height)
        }}
        style={{ flex: 1, backgroundColor: cssColor(palette.paper) }}
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingTop: sheetInsets.top - 8,

          paddingBottom: Platform.OS === 'ios' ? 24 : sheetInsets.bottom + 8,
          gap: 20,
        }}
      >
        <GameSheetHeader
          title={i18n.t('pet.settings.title')}
          palette={palette}
          onBack={() => navigation.goBack()}
        />
        <GameSection title={i18n.t('pet.settings.petTitle')} palette={palette}>
          {pet && (
            <SettingsSearchTarget id='petName'>
              <GameRow
                label={i18n.t('pet.settings.name')}
                value={pet.name || speciesName(pet.species)}
                onPress={() => navigation.navigate('PetRename')}
                palette={palette}
              />
            </SettingsSearchTarget>
          )}
          {pet && (
            <SettingsSearchTarget id='petChange'>
              <GameRow
                label={i18n.t('pet.details.change')}
                value={look}
                preview={
                  <PetSpriteTile
                    species={pet.species}
                    coat={pet.coat}
                    size={36}
                  />
                }
                onPress={() =>
                  navigation.navigate('PetPicker', { mode: 'change' })
                }
                palette={palette}
              />
            </SettingsSearchTarget>
          )}
          {!pet && (
            <GameRow
              label={i18n.t('pet.promptChoose')}
              description={i18n.t('pet.promptDescription')}
              onPress={() =>
                navigation.navigate('PetPicker', { mode: 'adopt' })
              }
              palette={palette}
              testID='pet-settings-adopt'
            />
          )}
        </GameSection>
        <GameSection palette={palette}>
          {pet && lighting && (
            <GameRow
              label={i18n.t('pet.graphics.title')}
              onPress={() => navigation.navigate('PetGraphics')}
              palette={palette}
            />
          )}
          <SettingsSearchTarget id='petShowOnHome'>
            <GameSwitchRow
              label={i18n.t('pet.settings.showOnHome')}
              value={isHomeSectionShown('pet', {
                homeScreenElements,
                homeChecklistDismissed: false,
                petPromptDismissed,
                hasPet,
              })}
              onValueChange={(shown) => setHomeSectionShown('pet', shown)}
              palette={palette}
            />
          </SettingsSearchTarget>
        </GameSection>
        {pet && <PetRewardsSection palette={palette} />}
        {pet && buddiesEnabled && <PetBuddyVisitsSection palette={palette} />}
      </ScrollView>
    </SettingsScrollContext>
  )
}
