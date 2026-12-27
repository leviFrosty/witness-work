import { X as XIcon } from 'lucide-react-native'
import PinPickerMap from '@/components/PinPickerMap'
import Card from '@/components/ui/Card'
import Sheet from '@/components/ui/Sheet'
import Switch from '@/components/ui/Switch'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import { Region } from 'react-native-maps'
import { toast } from '@/stores/toasts'
import { Address, Contact, Coordinate } from '@/types/contact'
import { useMemo, useState } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import XView from '@/components/ui/layout/XView'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import { StyleSheet, View } from 'react-native'
import IconButton from '@/components/ui/IconButton'
import InfoPopover from '@/components/ui/InfoPopover'
import useReverseGeocodePin from '@/hooks/useReverseGeocodePin'
import { hasAddressContent } from '@/lib/reverseGeocode'
import { useShallow } from 'zustand/react/shallow'
import useContacts from '@/stores/contactsStore'
import { usePreferences } from '@/stores/preferences'
import { ltrIsolate } from '@/lib/direction'

export default function PinLocation(props: {
  contact: Contact
  setContact: (value: React.SetStateAction<Contact>) => void
  onAddressFilled?: (address: Address) => void
}) {
  const { contact, setContact, onAddressFilled } = props
  const contacts = useContacts((s) => s.contacts)
  const {
    autoLookupPinAddress: storedAutoLookupPinAddress,
    dataProtectionMode: storedDataProtectionMode,
    set: setPreferences,
  } = usePreferences(
    useShallow((s) => ({
      autoLookupPinAddress: s.autoLookupPinAddress,
      dataProtectionMode: s.dataProtectionMode,
      set: s.set,
    }))
  )
  const autoLookupPinAddress = storedAutoLookupPinAddress ?? true
  const dataProtectionMode = storedDataProtectionMode ?? false
  const insets = useSafeAreaInsets()
  const [open, setOpen] = useState(false)
  const initialRegion: Region | undefined = contact.coordinate
    ? {
        latitude: contact.coordinate.latitude,
        longitude: contact.coordinate.longitude,
        latitudeDelta: 0.005,
        longitudeDelta: 0.005,
      }
    : undefined
  const [region, setRegion] = useState<Region | undefined>(initialRegion)
  const [coordinate, setCoordinate] = useState<Coordinate | undefined>(
    contact.coordinate
  )
  const [replaceExistingAddress, setReplaceExistingAddress] = useState(false)
  const theme = useTheme()

  const hasExistingAddress = hasAddressContent(contact.address)
  const lookupEnabled = open && !dataProtectionMode && autoLookupPinAddress
  const lookup = useReverseGeocodePin({
    coordinate,
    enabled: lookupEnabled,
  })

  function openSheet() {
    setCoordinate(contact.coordinate)
    setReplaceExistingAddress(false)
    setOpen(true)
  }

  function handleSave() {
    const resolvedAddress =
      coordinate &&
      !dataProtectionMode &&
      autoLookupPinAddress &&
      lookup.result?.address &&
      (!hasExistingAddress || replaceExistingAddress)
        ? {
            line1: '',
            line2: '',
            city: '',
            state: '',
            zip: '',
            country: '',
            ...lookup.result.address,
          }
        : undefined

    setContact({
      ...contact,
      coordinate,
      userDraggedCoordinate: !!coordinate,
      ...(resolvedAddress ? { address: resolvedAddress } : {}),
    })
    if (resolvedAddress) {
      onAddressFilled?.(resolvedAddress)
    }
    toast.success(i18n.t('coordinateSaved'))
    setOpen(false)
  }

  function handleAddOrRemove() {
    if (region && !coordinate) {
      setCoordinate({ latitude: region.latitude, longitude: region.longitude })
    } else {
      setCoordinate(undefined)
    }
  }

  const otherContacts = useMemo(
    () =>
      contacts.flatMap((c) =>
        c.id !== contact.id && c.coordinate != null
          ? [{ id: c.id, coordinate: c.coordinate }]
          : []
      ),
    [contact.id, contacts]
  )

  const sheetPreviewText = coordinate
    ? lookupEnabled && lookup.result
      ? lookup.result.formattedAddress
      : lookupEnabled && lookup.status === 'loading'
        ? i18n.t('map_lookingUpAddress')
        : lookupEnabled && lookup.status === 'empty'
          ? i18n.t('map_noAddressFound')
          : ltrIsolate(
              i18n.t('pinCoordinates', {
                latitude: coordinate.latitude.toFixed(5),
                longitude: coordinate.longitude.toFixed(5),
              })
            )
    : null

  const showAutoFillToggle = !dataProtectionMode && !hasExistingAddress
  const showReplaceToggle =
    !dataProtectionMode &&
    hasExistingAddress &&
    autoLookupPinAddress &&
    Boolean(coordinate && lookup.result?.address)

  return (
    <>
      <View
        style={{
          paddingVertical: 12,
          paddingHorizontal: 12,
        }}
      >
        <XView style={{ gap: 12, alignItems: 'center' }}>
          <View
            style={{
              flex: 1,
              minWidth: 0,
              gap: 4,
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Text
                style={{
                  flexShrink: 1,
                  fontFamily: theme.fonts.medium,
                  fontSize: theme.fontSize('md'),
                  color: theme.colors.text,
                }}
              >
                {i18n.t('pinOnMap')}
              </Text>
              <InfoPopover
                title={i18n.t('pinOnMap')}
                description={
                  contact.coordinate
                    ? i18n.t('pinOnMap_customSet')
                    : i18n.t('pinOnMap_descriptionAuto')
                }
                inline
              />
            </View>
            {contact.coordinate && (
              <Text style={{ color: theme.colors.textAlt }}>
                {ltrIsolate(
                  i18n.t('pinCoordinates', {
                    latitude: contact.coordinate.latitude.toFixed(5),
                    longitude: contact.coordinate.longitude.toFixed(5),
                  })
                )}
              </Text>
            )}
          </View>
          <View style={{ flexDirection: 'row', gap: 6 }}>
            {contact.coordinate && (
              <Button
                variant='outline'
                style={{
                  minHeight: 44,
                  paddingVertical: 6,
                  paddingHorizontal: 12,
                  justifyContent: 'center',
                  borderRadius: theme.numbers.borderRadiusSm,
                }}
                onPress={() => {
                  setCoordinate(undefined)
                  setContact({
                    ...contact,
                    coordinate: undefined,
                    userDraggedCoordinate: undefined,
                  })
                }}
              >
                <Text style={{ fontSize: theme.fontSize('sm') }}>
                  {i18n.t('clear')}
                </Text>
              </Button>
            )}
            <Button
              onPress={openSheet}
              variant='outline'
              style={{
                minHeight: 44,
                paddingVertical: 6,
                paddingHorizontal: 14,
                justifyContent: 'center',
                borderRadius: theme.numbers.borderRadiusSm,
              }}
            >
              <Text style={{ fontSize: theme.fontSize('sm') }}>
                {i18n.t(contact.coordinate ? 'edit' : 'add')}
              </Text>
            </Button>
          </View>
        </XView>
      </View>
      <Sheet open={open} onOpenChange={setOpen} snapPoints={['full']}>
        <XView
          style={{
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            paddingVertical: 15,
            paddingHorizontal: 20,
            gap: 10,
          }}
        >
          <Text style={{ fontSize: theme.fontSize('md'), flex: 1 }}>
            {i18n.t('pinLocationHelp')}
          </Text>
          <IconButton
            noTransform
            icon={XIcon}
            color={theme.colors.text}
            onPress={() => setOpen(false)}
            size={'lg'}
          />
        </XView>
        <View
          style={{
            position: 'relative',
            flex: 1,
          }}
        >
          <PinPickerMap
            coordinate={coordinate}
            onChange={(next) => {
              setCoordinate(next)
              setReplaceExistingAddress(false)
            }}
            onRegionChange={setRegion}
            otherPins={otherContacts}
            pinId={contact.id}
          />
          <View
            style={{
              position: 'absolute',
              bottom: 0,
              width: '100%',
              paddingHorizontal: 12,
              paddingBottom: Math.max(insets.bottom, 12),
            }}
          >
            <Card
              style={{
                gap: 10,
                borderRadius: inputLayout.sectionRadius,
                padding: 14,
              }}
            >
              {sheetPreviewText && (
                <View style={{ paddingHorizontal: 4, gap: 2 }}>
                  <Text
                    testID='pin-location-address-preview'
                    numberOfLines={2}
                    style={{
                      fontFamily:
                        lookupEnabled && lookup.result
                          ? theme.fonts.medium
                          : theme.fonts.regular,
                      fontSize: theme.fontSize('sm'),
                      color:
                        lookupEnabled && lookup.result
                          ? theme.colors.text
                          : theme.colors.textAlt,
                    }}
                  >
                    {sheetPreviewText}
                  </Text>
                </View>
              )}
              {showAutoFillToggle && (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    minHeight: 44,
                    paddingHorizontal: 4,
                    gap: 12,
                    borderTopWidth: sheetPreviewText
                      ? StyleSheet.hairlineWidth
                      : 0,
                    borderTopColor: theme.colors.border,
                    paddingTop: sheetPreviewText ? 8 : 0,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      fontSize: theme.fontSize('sm'),
                      color: theme.colors.textAlt,
                    }}
                  >
                    {i18n.t('map_autoLookupPinAddress')}
                  </Text>
                  <Switch
                    testID='pin-location-auto-lookup-switch'
                    accessibilityLabel={i18n.t('map_autoLookupPinAddress')}
                    value={autoLookupPinAddress}
                    onValueChange={(value) =>
                      setPreferences?.({ autoLookupPinAddress: value })
                    }
                  />
                </View>
              )}
              {showReplaceToggle && (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    minHeight: 44,
                    paddingHorizontal: 4,
                    gap: 12,
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: theme.colors.border,
                    paddingTop: 8,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      fontSize: theme.fontSize('sm'),
                      color: theme.colors.textAlt,
                    }}
                  >
                    {i18n.t('map_replaceExistingAddress')}
                  </Text>
                  <Switch
                    testID='pin-location-replace-address-switch'
                    accessibilityLabel={i18n.t('map_replaceExistingAddress')}
                    value={replaceExistingAddress}
                    onValueChange={setReplaceExistingAddress}
                  />
                </View>
              )}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button
                  noTransform
                  variant='outline'
                  style={{
                    justifyContent: 'center',
                    flex: 1,
                    minHeight: 44,
                    paddingVertical: 10,
                    borderRadius: 999,
                  }}
                  onPress={handleAddOrRemove}
                >
                  <Text>{i18n.t(coordinate ? 'remove' : 'add')}</Text>
                </Button>
                <Button
                  noTransform
                  variant='solid'
                  style={{
                    justifyContent: 'center',
                    flex: 1,
                    minHeight: 44,
                    backgroundColor: theme.colors.accent,
                    paddingVertical: 10,
                    borderRadius: 999,
                  }}
                  onPress={handleSave}
                >
                  <Text
                    style={{
                      fontFamily: theme.fonts.semiBold,
                      color: theme.colors.textInverse,
                    }}
                  >
                    {i18n.t('save')}
                  </Text>
                </Button>
              </View>
            </Card>
          </View>
        </View>
      </Sheet>
    </>
  )
}
