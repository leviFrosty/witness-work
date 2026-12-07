import { LocateFixed as LocateFixedIcon } from 'lucide-react-native'
import { type RefObject, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Platform,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { webFocus } from '@/components/ui/webFocus'
import * as Location from 'expo-location'
import { openAppSettings } from '@/lib/openAppSettings'
import { hasCapability } from '@/lib/platformCapabilities'
import Text from '@/components/ui/MyText'
import Empty from '@/components/ui/Empty'
import MyTextInput from '@/components/ui/TextInput'
import LucideIcon from '@/components/ui/LucideIcon'
import InfoPopover from '@/components/ui/InfoPopover'
import PointerHover, { HoverTint } from '@/components/ui/PointerHover'
import PointerTooltip from '@/components/ui/PointerTooltip'
import useTheme from '@/contexts/theme'
import useLocation from '@/hooks/useLocation'
import i18n from '@/lib/locales'
import { addForegroundListener } from '@/lib/appLifecycle'
import { usePreferences } from '@/stores/preferences'
import { errorTracking } from '@/lib/errorTracking'
import { classifyNetworkError } from '@/lib/http/networkError'
import {
  isUnexpectedPlaceSearchError,
  type PlaceSearchFailure,
  type PlaceSearchScope,
  type PlaceSuggestion,
  type ResolvedPlace,
  placeSearchFailure,
  placeSearchProvider,
  resolvePlace,
  searchPlaces,
} from '@/lib/placeSearch'

const DEBOUNCE_MS = 250
const PAID_DEBOUNCE_MS = 450
const MIN_QUERY_LENGTH = 2
const PAID_MIN_QUERY_LENGTH = 3
const MAX_SUGGESTIONS = 5
const SUGGESTION_ROW_MIN_HEIGHT = 44

const FAILURE_MESSAGE_KEYS = {
  offline: 'placeSearch_error_offline',
  busy: 'placeSearch_error_busy',
  failed: 'errorFetchingAddress',
} as const satisfies Record<PlaceSearchFailure, string>

const LocationStatusControl = ({
  status,
  onRequest,
}: {
  status: Location.PermissionStatus | null
  onRequest: () => void
}) => {
  const theme = useTheme()
  if (status === null) return null

  if (status === Location.PermissionStatus.GRANTED) {
    return (
      <InfoPopover
        title={i18n.t('searchAddress')}
        description={i18n.t('usingYourLocation')}
        centered
      />
    )
  }

  const denied = status === Location.PermissionStatus.DENIED

  if (denied && !hasCapability('appSettings')) {
    return (
      <InfoPopover
        title={i18n.t('searchAddress')}
        description={i18n.t('locationNotice.blockedWeb')}
        centered
      />
    )
  }

  const label = denied
    ? i18n.t('locationOff_openSettings')
    : i18n.t('enableLocationForNearbyResults')

  return (
    <PointerTooltip label={label} style={{ borderRadius: 22 }}>
      <TouchableOpacity
        onPress={denied ? () => openAppSettings() : onRequest}
        activeOpacity={0.7}
        accessibilityRole='button'
        accessibilityLabel={label}
        style={{
          width: 44,
          height: 44,
          borderRadius: 22,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <LucideIcon
          icon={LocateFixedIcon}
          size={theme.fontSize('md')}
          style={{ color: theme.colors.textAlt }}
        />
      </TouchableOpacity>
    </PointerTooltip>
  )
}

const suggestionLabel = (suggestion: PlaceSuggestion) =>
  [suggestion.title, suggestion.subtitle].filter(Boolean).join(', ')

const SuggestionRow = ({
  suggestion,
  isFirst,
  isLast,
  onPress,
}: {
  suggestion: PlaceSuggestion
  isFirst: boolean
  isLast: boolean
  onPress: () => void
}) => {
  const theme = useTheme()
  const [hovered, setHovered] = useState(false)
  const listRadius = theme.numbers.borderRadiusMd

  return (
    <PointerHover onHoverChange={setHovered}>
      <TouchableOpacity
        {...webFocus('inset')}
        accessibilityRole='button'
        accessibilityLabel={suggestionLabel(suggestion)}
        onPress={onPress}
        style={{
          minHeight: SUGGESTION_ROW_MIN_HEIGHT,
          paddingHorizontal: 12,
          paddingVertical: 8,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          borderTopStartRadius: isFirst ? listRadius : 0,
          borderTopEndRadius: isFirst ? listRadius : 0,
          borderBottomStartRadius: isLast ? listRadius : 0,
          borderBottomEndRadius: isLast ? listRadius : 0,
          borderBottomWidth: isLast ? 0 : 1,
          borderBottomColor: theme.colors.border,
        }}
      >
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={1} style={{ fontFamily: theme.fonts.semiBold }}>
            {suggestion.title}
          </Text>
          {!!suggestion.subtitle && (
            <Text
              numberOfLines={1}
              style={{
                color: theme.colors.textAlt,
                fontSize: theme.fontSize('sm'),
              }}
            >
              {suggestion.subtitle}
            </Text>
          )}
        </View>
        <HoverTint visible={hovered} />
      </TouchableOpacity>
    </PointerHover>
  )
}

interface PlaceSearchInputProps {
  scope: PlaceSearchScope
  query: string
  onChangeQuery: (query: string) => void
  onSelect: (place: ResolvedPlace) => void

  searchEnabled?: boolean
  placeholder: string
  accessibilityLabel: string

  borderless?: boolean
  onFocus?: () => void
  onBlur?: () => void

  inputRef?: RefObject<TextInput | null>

  onSubmitPicked?: () => void
}

export default function PlaceSearchInput({
  scope,
  query,
  onChangeQuery,
  onSelect,
  searchEnabled = true,
  placeholder,
  accessibilityLabel,
  borderless,
  onFocus,
  onBlur,
  inputRef,
  onSubmitPicked,
}: PlaceSearchInputProps) {
  const theme = useTheme()
  const { location, status, requestLocation, refreshStatus } = useLocation()
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([])
  const [searching, setSearching] = useState(false)
  const [searchedQuery, setSearchedQuery] = useState<string>()
  const [error, setError] = useState<PlaceSearchFailure>()
  const [resolveError, setResolveError] = useState<PlaceSearchFailure>()

  const [picked, setPicked] = useState<PlaceSuggestion>()

  const pickRun = useRef(0)

  const trimmed = query.trim()
  const rawLat = location?.coords.latitude
  const rawLng = location?.coords.longitude
  const latitude =
    rawLat !== undefined ? Math.round(rawLat * 100) / 100 : undefined
  const longitude =
    rawLng !== undefined ? Math.round(rawLng * 100) / 100 : undefined
  const paidProvider = placeSearchProvider(scope) !== 'mapkit'
  const minQueryLength = paidProvider ? PAID_MIN_QUERY_LENGTH : MIN_QUERY_LENGTH
  const debounceMs = paidProvider ? PAID_DEBOUNCE_MS : DEBOUNCE_MS

  useEffect(() => {
    const subscription = addForegroundListener(refreshStatus)
    return () => subscription.remove()
  }, [refreshStatus])

  useEffect(() => {
    setError(undefined)
    setResolveError(undefined)
    setSearching(false)
    if (!searchEnabled || trimmed.length < minQueryLength) {
      setSuggestions([])
      setSearchedQuery(undefined)
      return
    }

    const near =
      latitude !== undefined && longitude !== undefined
        ? { latitude, longitude }
        : undefined

    const controller = new AbortController()
    const timeout = setTimeout(async () => {
      setSearching(true)
      try {
        const results = await searchPlaces(
          trimmed,
          near,
          scope,
          controller.signal
        )
        if (controller.signal.aborted) return
        setSuggestions(results.slice(0, MAX_SUGGESTIONS))
      } catch (searchError) {
        if (controller.signal.aborted) return
        if (isUnexpectedPlaceSearchError(searchError)) {
          errorTracking.captureException(searchError)
        }
        setSuggestions([])
        setError(placeSearchFailure(searchError))
      } finally {
        if (!controller.signal.aborted) {
          setSearching(false)
          setSearchedQuery(trimmed)
        }
      }
    }, debounceMs)

    return () => {
      clearTimeout(timeout)
      controller.abort()
    }
  }, [
    trimmed,
    latitude,
    longitude,
    scope,
    searchEnabled,
    minQueryLength,
    debounceMs,
  ])

  const select = async (suggestion: PlaceSuggestion) => {
    const run = ++pickRun.current
    setPicked(suggestion)
    setResolveError(undefined)
    try {
      const resolved = await resolvePlace(suggestion)
      if (run !== pickRun.current) return

      onSelect(resolved ?? { address: suggestionLabel(suggestion) })
      setSuggestions([])
    } catch (failure) {
      if (run !== pickRun.current) return

      if (isUnexpectedPlaceSearchError(failure)) {
        errorTracking.captureException(failure)
      }
      if (classifyNetworkError(failure) !== 'cancelled') {
        setResolveError(placeSearchFailure(failure))
      }
    } finally {
      if (run === pickRun.current) setPicked(undefined)
    }
  }

  const focus = () => {
    onFocus?.()
    const { placeSearchLocationAsked, set } = usePreferences.getState()
    if (
      placeSearchLocationAsked ||
      status !== Location.PermissionStatus.UNDETERMINED
    )
      return
    set({ placeSearchLocationAsked: true })
    void requestLocation()
  }

  const changeQuery = (text: string) => {
    if (picked) {
      pickRun.current++
      setPicked(undefined)
    }
    onChangeQuery(text)
  }

  const failure = resolveError ?? error
  const failureMessage =
    resolveError === 'failed'
      ? i18n.t('placeSearch_error_resolve')
      : failure && i18n.t(FAILURE_MESSAGE_KEYS[failure])

  const showNoResults =
    !picked &&
    !searching &&
    !error &&
    searchEnabled &&
    searchedQuery === trimmed &&
    trimmed.length >= MIN_QUERY_LENGTH &&
    suggestions.length === 0

  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <MyTextInput
          ref={inputRef}
          style={{
            flex: 1,
            minWidth: 0,
            ...(borderless && {
              borderWidth: 0,
              borderRadius: theme.numbers.borderRadiusSm,
              backgroundColor: 'transparent',
              paddingHorizontal: Platform.OS === 'web' ? 8 : 0,
              ...(Platform.OS === 'web' && { marginLeft: -8 }),
            }),
          }}
          value={picked ? suggestionLabel(picked) : query}
          onChangeText={changeQuery}
          onFocus={focus}
          onBlur={onBlur}
          placeholder={placeholder}
          placeholderTextColor={theme.colors.textAlt}
          accessibilityLabel={accessibilityLabel}
          textAlign='start'
          clearButtonMode='while-editing'
          autoCorrect={false}
          {...(onSubmitPicked && !searchEnabled
            ? {
                enterKeyHint: 'next' as const,
                submitBehavior: 'submit' as const,
                onSubmitEditing: onSubmitPicked,
              }
            : { returnKeyType: 'search' as const })}
        />
        {(searching || !!picked) && (
          <ActivityIndicator
            size='small'
            color={theme.colors.textAlt}
            style={{ marginLeft: 8 }}
            accessibilityLabel={i18n.t(
              picked ? 'placeSearch_loadingPlace' : 'placeSearch_searching'
            )}
          />
        )}
        <LocationStatusControl status={status} onRequest={requestLocation} />
      </View>
      {!picked && suggestions.length > 0 && (
        <View
          style={{
            borderRadius: theme.numbers.borderRadiusMd,
            borderWidth: 1,
            borderColor: theme.colors.border,
            overflow: 'hidden',
          }}
        >
          {suggestions.map((suggestion, index) => (
            <SuggestionRow
              key={suggestion.id}
              suggestion={suggestion}
              isFirst={index === 0}
              isLast={index === suggestions.length - 1}
              onPress={() => select(suggestion)}
            />
          ))}
        </View>
      )}
      {!!failureMessage && (
        <Text
          accessibilityLiveRegion='polite'
          style={{
            color: theme.colors.error,
            fontFamily: theme.fonts.semiBold,
          }}
        >
          {failureMessage}
        </Text>
      )}
      {showNoResults && <Empty title={i18n.t('planLocation_noResults')} />}
    </View>
  )
}
