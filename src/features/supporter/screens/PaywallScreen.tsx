import {
  ChevronDown as ChevronDownIcon,
  CircleAlert as CircleAlertIcon,
  CircleQuestionMark as CircleQuestionMarkIcon,
  PackageOpen as PackageOpenIcon,
  RotateCw as RotateCwIcon,
  Trash2 as Trash2Icon,
  WifiOff as WifiOffIcon,
} from 'lucide-react-native'
import LucideIcon from '@/components/ui/LucideIcon'
import {
  Alert,
  Platform,
  ScrollView,
  useWindowDimensions,
  View,
} from 'react-native'
import { errorTracking } from '@/lib/errorTracking'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import XView from '@/components/ui/layout/XView'
import Button from '@/components/ui/Button'
import Wrapper from '@/components/ui/layout/Wrapper'
import Spinner from '@/components/ui/Spinner'
import Empty from '@/components/ui/Empty'
import ActionButton from '@/components/ui/ActionButton'
import InlineNotice from '@/components/ui/InlineNotice'
import Purchases, {
  PurchasesError,
  PurchasesOfferings,
  PurchasesPackage,
} from 'react-native-purchases'
import SegmentedControl from '@/components/ui/SegmentedControl'
import PreviousDonations from '@/features/supporter/components/PreviousDonations'
import Divider from '@/components/ui/Divider'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import Header from '@/components/ui/layout/Header'
import IconButton from '@/components/ui/IconButton'
import {
  getPackageKey,
  getVisiblePackages,
} from '@/features/supporter/lib/paywallOptions'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import useCustomer from '@/hooks/useCustomer'
import { RouteProp, useNavigation, useRoute } from '@react-navigation/native'
import { RootStackNavigation, RootStackParamList } from '@/types/rootStack'
import { logger } from '@/lib/logger'
import { isOfflineError } from '@/lib/offlineError'
import { isConnectivityError } from '@/lib/http/networkError'
import { addReconnectListener } from '@/lib/http/online'
import { addForegroundListener } from '@/lib/appLifecycle'
import {
  storeErrorOutcome,
  type StoreErrorOutcome,
} from '@/features/supporter/lib/purchaseErrors'
import { clearAdoptedAccountId, getOrCreateAccountId } from '@/lib/account'
import { revenueCatIsOwn } from '@/lib/revenueCatIdentity'
import { logInRevenueCat } from '@/lib/revenueCatLogIn'
import { toast } from '@/stores/toasts'
import {
  FounderLetter,
  SocialProofRow,
  ComparisonChart,
} from '@/features/supporter/components/PaywallBenefits'
import {
  TierSwitchCard,
  PriceOption,
  DevPillButton,
  AllOptionsSheet,
} from '@/features/supporter/components/PaywallOptions'
import PaywallPurchaseFooter, {
  PaywallLegalFooter,
} from '@/features/supporter/components/PaywallPurchaseFooter'
import { analytics } from '@/lib/analytics'
import { invalidateCustomerInfoCache } from '@/lib/revenueCatBrowser'
import useWebCheckout from '@/features/supporter/hooks/useWebCheckout'
import WebSalesNotice, {
  type WebSalesNoticeReason,
} from '@/features/supporter/components/WebSalesNotice'
import { useFoldColumn } from '@/components/ui/layout/FoldPane'
import FoldSplit from '@/components/ui/layout/FoldSplit'

type Tier = 'supporter' | 'tip'
type SupporterBilling = 'monthly' | 'annual'

type PriceView = SupporterBilling | 'tip'

type OfferingsTrigger = 'initial' | 'retry' | 'foreground' | 'reconnect'
type OfferingsLoad = { force: boolean; trigger: OfferingsTrigger }

const storePlatform = Platform.OS === 'android' ? 'android' : 'ios'

const WEB_TOGGLE = { minHeight: 48 } as const

const WEB_BUY_WAITING_KEYS = {
  session: 'paywallSignInToBuyWeb',
  settled_id: 'paywallGettingAccountReadyWeb',
} as const

const totalPackages = (offerings: PurchasesOfferings) =>
  Object.values(offerings.all).reduce(
    (count, offering) => count + offering.availablePackages.length,
    0
  )

const SUPPORTER_VISIBLE_OPTION_LIMIT = __DEV__ ? 1 : 4
const TIP_VISIBLE_OPTION_LIMIT = __DEV__ ? 1 : 5

const PaywallScreen = ({ scribeAi = false }: { scribeAi?: boolean }) => {
  const foldColumn = useFoldColumn(680)
  const theme = useTheme()
  const { width, height, fontScale } = useWindowDimensions()
  const dockFooter = height >= 650 && fontScale <= 1.3
  const isWide = width >= 1000 && fontScale <= 1.3
  const insets = useSafeAreaInsets()
  const route = useRoute<RouteProp<RootStackParamList, 'Paywall'>>()
  const source = route.params?.source ?? 'unknown'
  const feature = route.params?.feature
  const gateAttribution = route.params?.gateAttribution
  const purchased = useRef(false)
  const openedAt = useRef(Date.now())
  const initialTier: Tier = route.params?.initialTier ?? 'supporter'
  const [currentOfferings, setCurrentOfferings] =
    useState<PurchasesOfferings | null>(null)
  const {
    customer,
    setCustomer,
    hasPurchasedBefore,
    revalidate,
    ready,
    unavailable,
  } = useCustomer()

  const webCheckout = useWebCheckout()
  const webNotice: WebSalesNoticeReason | null = !webCheckout
    ? null
    : !webCheckout.setUp
      ? 'comingSoon'
      : webCheckout.region === 'blocked'
        ? 'region'
        : null

  const noOfferingsKey = webCheckout
    ? 'thereAreNoOfferingsWeb'
    : 'thereAreNoOfferings'
  const [tier, setTier] = useState<Tier>(initialTier)

  const [supporterBilling, setSupporterBilling] =
    useState<SupporterBilling>('annual')
  const navigation = useNavigation<RootStackNavigation>()
  useEffect(() => {
    analytics.capture('paywall_viewed', {
      source,
      feature,
      ...gateAttribution,
      initial_tier: initialTier,
    })
  }, [source, feature, gateAttribution, initialTier])

  useEffect(() => {
    if (!webNotice) return
    analytics.capture(
      webNotice === 'comingSoon'
        ? 'supporter_web_coming_soon_viewed'
        : 'supporter_web_region_notice_viewed',
      { source, ...gateAttribution }
    )
  }, [webNotice, source, gateAttribution])

  useEffect(
    () =>
      navigation.addListener('beforeRemove', () => {
        analytics.capture('paywall_closed', {
          source,
          feature,
          ...gateAttribution,
          tier,
          billing: tier === 'tip' ? 'one_time' : supporterBilling,
          purchased: purchased.current,
          duration_ms: Date.now() - openedAt.current,
        })
      }),
    [navigation, source, feature, gateAttribution, tier, supporterBilling]
  )

  const scrollViewRef = useRef<ScrollView>(null)
  const pricingScrollViewRef = useRef<ScrollView>(null)
  const pendingTierScroll = useRef<Tier | null>(null)

  useEffect(() => {
    if (!isWide) return
    const frame = requestAnimationFrame(() => {
      pricingScrollViewRef.current?.scrollTo({ y: 0, animated: false })
    })
    return () => cancelAnimationFrame(frame)
  }, [isWide, tier])

  const handleTierSwitch = (nextTier: Tier) => {
    pendingTierScroll.current = isWide ? null : nextTier
    setTier(nextTier)
  }

  const handleTierSectionLayout = (section: Tier, y: number) => {
    if (pendingTierScroll.current !== section) return

    requestAnimationFrame(() => {
      if (pendingTierScroll.current !== section) return
      pendingTierScroll.current = null
      scrollViewRef.current?.scrollTo({
        y: Math.max(0, y - 10),
        animated: true,
      })
    })
  }

  const priceView: PriceView = tier === 'tip' ? 'tip' : supporterBilling
  const [selectedByView, setSelectedByView] = useState<
    Partial<Record<PriceView, PurchasesPackage>>
  >({})
  const selectedPackage = selectedByView[priceView] ?? null
  const setSelectedPackage = (pkg: PurchasesPackage) =>
    setSelectedByView((prev) => ({ ...prev, [priceView]: pkg }))

  useLayoutEffect(() => {
    const openFaq = () => {
      navigation.navigate('FAQ', { scrollToCategory: 'supporter' })
    }
    navigation.setOptions({
      header: () => (
        <Header
          buttonType='back'
          title={i18n.t('paywallTitle')}
          rightElement={
            Platform.OS === 'web' ? (
              <View style={{ position: 'absolute', right: 0 }}>
                <IconButton
                  frame
                  icon={CircleQuestionMarkIcon}
                  size='xl'
                  accessibilityLabel={i18n.t('paywallLearnMore')}
                  onPress={openFaq}
                />
              </View>
            ) : (
              <IconButton
                style={{ position: 'absolute', right: 0 }}
                icon={CircleQuestionMarkIcon}
                size='xl'
                accessibilityLabel={i18n.t('paywallLearnMore')}
                onPress={openFaq}
              />
            )
          }
        />
      ),
    })
  }, [navigation, source, gateAttribution])

  const allOfferings = useMemo(
    () =>
      Object.values(currentOfferings?.all ?? {}).filter(
        (offering) => !webCheckout || webCheckout.sells(offering.identifier)
      ),
    [currentOfferings, webCheckout]
  )

  const monthlyPackages = useMemo(() => {
    return allOfferings
      .map((o) => o.monthly)
      .filter((p): p is PurchasesPackage => !!p)
      .sort((a, b) => a.product.price - b.product.price)
  }, [allOfferings])

  const annualPackages = useMemo(() => {
    return allOfferings
      .map((o) => o.annual)
      .filter((p): p is PurchasesPackage => !!p)
      .sort((a, b) => a.product.price - b.product.price)
  }, [allOfferings])

  const tipPackages = useMemo(() => {
    return allOfferings
      .filter((o) => !o.monthly && !o.annual)
      .map((o) => o.availablePackages[0])
      .filter((p): p is PurchasesPackage => !!p)
      .sort((a, b) => a.product.price - b.product.price)
  }, [allOfferings])

  const activePackages = useMemo(() => {
    if (tier === 'tip') return tipPackages
    if (supporterBilling === 'annual' && annualPackages.length > 0) {
      return annualPackages
    }
    return monthlyPackages
  }, [tier, supporterBilling, monthlyPackages, annualPackages, tipPackages])

  const [showAllOptions, setShowAllOptions] = useState(false)
  const selectedKey = selectedPackage ? getPackageKey(selectedPackage) : null

  const visibleOptionLimit =
    tier === 'supporter'
      ? SUPPORTER_VISIBLE_OPTION_LIMIT
      : TIP_VISIBLE_OPTION_LIMIT
  const visiblePackages = getVisiblePackages(
    activePackages,
    visibleOptionLimit,
    selectedKey
  )

  const hasHiddenOptions = visiblePackages.length < activePackages.length

  useEffect(() => {
    setShowAllOptions(false)
  }, [tier, supporterBilling])

  const hasFetchedOfferings = useRef(false)
  const offeringsInFlight = useRef(false)
  const [loadingOfferings, setLoadingOfferings] = useState(false)

  const [offeringsError, setOfferingsError] = useState<
    'offline' | 'failed' | null
  >(null)
  const [isRefreshing, setIsRefreshing] = useState(false)

  const queuedOfferingsLoad = useRef<OfferingsLoad | null>(null)
  const fetchOfferings = useCallback(
    async ({
      force = false,
      trigger = 'initial',
    }: Partial<OfferingsLoad> = {}) => {
      if (offeringsInFlight.current) {
        queuedOfferingsLoad.current = { force, trigger }
        return
      }
      const load = async ({ force, trigger }: OfferingsLoad) => {
        logger.log('[Paywall] calling Purchases.getOfferings', {
          force,
          trigger,
        })
        try {
          const offerings = force
            ? await Purchases.syncAttributesAndOfferingsIfNeeded()
            : await Purchases.getOfferings()
          logger.log('[Paywall] getOfferings success', {
            force,
            currentIdentifier: offerings.current?.identifier ?? null,
            allCount: Object.keys(offerings.all).length,
            allIdentifiers: Object.keys(offerings.all),
          })
          if (totalPackages(offerings) === 0) {
            analytics.capture('paywall_offerings_empty', {
              source,
              ...gateAttribution,
              trigger,
            })
          }
          setCurrentOfferings(offerings)
          setOfferingsError(null)
        } catch (error) {
          const err = error as PurchasesError
          const connectivity = isConnectivityError(error)
          analytics.capture('paywall_offerings_failed', {
            source,
            ...gateAttribution,
            error_code: err?.code ?? 'unknown',
            offline: isOfflineError(error),
            trigger,
          })
          const log = connectivity ? logger.warn : logger.error
          log('[Paywall] getOfferings failed', {
            code: err?.code,
            message: err?.message,
            underlying: err?.underlyingErrorMessage,
            userInfo: err?.userInfo,
            raw: err,
          })
          setOfferingsError(connectivity ? 'offline' : 'failed')

          if (!connectivity) errorTracking.captureException(error)
          throw error
        }
      }
      offeringsInFlight.current = true
      setLoadingOfferings(true)
      try {
        let next: OfferingsLoad = { force, trigger }
        for (;;) {
          queuedOfferingsLoad.current = null
          try {
            return await load(next)
          } catch (error) {
            if (!queuedOfferingsLoad.current) throw error
            next = queuedOfferingsLoad.current
          }
        }
      } finally {
        offeringsInFlight.current = false
        setLoadingOfferings(false)
      }
    },
    [source, gateAttribution]
  )

  useEffect(() => {
    logger.log('[Paywall] effect fired', {
      ready,
      alreadyFetched: hasFetchedOfferings.current,
    })
    if (!ready || hasFetchedOfferings.current) return
    hasFetchedOfferings.current = true
    fetchOfferings().catch(() => {})
  }, [ready, fetchOfferings])

  const missingOfferings =
    !currentOfferings || totalPackages(currentOfferings) === 0
  const awaitingOfferings = ready && !unavailable && missingOfferings
  useEffect(() => {
    if (!awaitingOfferings) return
    const retry = (trigger: OfferingsTrigger) => () => {
      fetchOfferings({ trigger }).catch(() => {})
    }
    const foreground = addForegroundListener(retry('foreground'))
    const reconnect = addReconnectListener(retry('reconnect'))
    return () => {
      foreground.remove()
      reconnect.remove()
    }
  }, [awaitingOfferings, fetchOfferings])

  const retryOfferings = () => {
    fetchOfferings({ force: !!currentOfferings, trigger: 'retry' }).catch(
      () => {}
    )
  }

  const handleDevRefresh = useCallback(async () => {
    if (isRefreshing) return
    setIsRefreshing(true)
    try {
      void invalidateCustomerInfoCache()
      await fetchOfferings({ force: true, trigger: 'retry' })
      await revalidate()
    } catch {
      Alert.alert(i18n.t('errorFetchingOfferings'))
    } finally {
      setIsRefreshing(false)
    }
  }, [fetchOfferings, isRefreshing, revalidate])

  const [isResetting, setIsResetting] = useState(false)

  const handleDevReset = useCallback(() => {
    if (isResetting) return
    Alert.alert(
      'Reset purchases?',
      'Switches to a fresh RevenueCat user on this device. The previous user and their purchase history remain on the RevenueCat dashboard. Continue?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset',
          style: 'destructive',
          onPress: async () => {
            setIsResetting(true)
            try {
              const freshId = `dev-reset-${Date.now()}-${Math.random()
                .toString(36)
                .slice(2, 10)}`

              clearAdoptedAccountId()
              logger.log('[Paywall] dev reset — logging in as', { freshId })
              const { customerInfo } = await Purchases.logIn(freshId)
              setCustomer(customerInfo)
              void invalidateCustomerInfoCache()
              await fetchOfferings({ force: true, trigger: 'retry' })
              await revalidate()
            } catch (error) {
              logger.error('[Paywall] dev reset failed', error)
              errorTracking.captureException(error)
              Alert.alert(i18n.t('error'), i18n.t('tryAgainLater'))
            } finally {
              setIsResetting(false)
            }
          },
        },
      ]
    )
  }, [fetchOfferings, isResetting, revalidate, setCustomer])

  useEffect(() => {
    setSelectedByView((prev) => {
      const current = prev[priceView]
      if (
        current &&
        activePackages.some((p) => getPackageKey(p) === getPackageKey(current))
      ) {
        return prev
      }
      if (activePackages.length === 0) {
        if (!current) return prev
        const next = { ...prev }
        delete next[priceView]
        return next
      }

      return {
        ...prev,
        [priceView]: activePackages[1] ?? activePackages[0],
      }
    })
  }, [activePackages, priceView, tier])

  const [purchasing, setPurchasing] = useState(false)
  const [restoring, setRestoring] = useState(false)

  const showStoreError = (outcome: StoreErrorOutcome) => {
    Alert.alert(
      i18n.t(outcome.title),
      i18n.t(outcome.message),
      outcome.offerRestore
        ? [
            { text: i18n.t('cancel'), style: 'cancel' },
            {
              text: i18n.t('restorePurchase'),
              onPress: () => void handleRestore(),
            },
          ]
        : undefined
    )
  }

  const revenueCatOnOwnId = async (): Promise<boolean> => {
    if (revenueCatIsOwn()) return true
    try {
      const { customerInfo } = await logInRevenueCat(getOrCreateAccountId())
      setCustomer(customerInfo)
      return true
    } catch (error) {
      logger.warn('[Paywall] RevenueCat not on this device id yet', error)
      toast.error(i18n.t('supporterStoreAccountNotReady'), {
        message: i18n.t('supporterStoreAccountNotReady_body'),
      })
      return false
    }
  }

  const handleRestore = async () => {
    if (purchasing || restoring) return
    setRestoring(true)
    if (!(await revenueCatOnOwnId())) {
      setRestoring(false)
      return
    }
    analytics.capture('supporter_restore_started', {
      source,
      ...gateAttribution,
    })
    try {
      const restored = await Purchases.restorePurchases()
      if (Object.keys(restored.allPurchaseDates).length === 0) {
        analytics.capture('supporter_restore_empty', {
          source,
          ...gateAttribution,
        })
        Alert.alert(
          i18n.t('noPurchasesFound'),
          i18n.t(
            storePlatform === 'android'
              ? 'noPurchasesFound_bodyAndroid'
              : 'noPurchasesFound_body'
          )
        )
      } else {
        analytics.capture('supporter_purchases_restored', {
          source,
          ...gateAttribution,
        })
      }
      setCustomer(restored)
    } catch (error: unknown) {
      analytics.capture('supporter_restore_failed', {
        source,
        ...gateAttribution,
        error_code: (error as PurchasesError)?.code ?? 'unknown',
        offline: isOfflineError(error),
      })
      const outcome = storeErrorOutcome(error, 'restore', storePlatform)
      if (outcome.report) errorTracking.captureException(error)
      if (!outcome.silent) showStoreError(outcome)
    } finally {
      setRestoring(false)
    }
  }

  const handlePurchase = async () => {
    if (purchasing || restoring) return
    if (!selectedPackage) {
      return Alert.alert(i18n.t('noOfferingSelected'))
    }

    const purchaseProperties = {
      source,
      feature,
      ...gateAttribution,
      tier,
      billing: tier === 'supporter' ? supporterBilling : 'one_time',
      product_id: selectedPackage.product.identifier,
      package_id: selectedPackage.identifier,
      price: selectedPackage.product.price,
      currency: selectedPackage.product.currencyCode,
    }
    if (webCheckout) {
      setPurchasing(true)
      try {
        if (!webCheckout.canBuy(selectedPackage)) return

        analytics.capture('supporter_web_checkout_opened', purchaseProperties)
        await webCheckout.open(selectedPackage, tier)
      } finally {
        setPurchasing(false)
      }
      return
    }
    setPurchasing(true)
    if (!(await revenueCatOnOwnId())) {
      setPurchasing(false)
      return
    }
    analytics.capture('supporter_purchase_started', purchaseProperties)
    try {
      const { productIdentifier, customerInfo } =
        await Purchases.purchasePackage(selectedPackage)
      if (productIdentifier) {
        purchased.current = true
        analytics.capture('supporter_purchase_completed', purchaseProperties)

        setCustomer(customerInfo)

        navigation.replace('Thank You', { purchaseTier: tier })
      }
    } catch (error: unknown) {
      const code = (error as PurchasesError).code

      const outcome = storeErrorOutcome(error, 'purchase', storePlatform)
      analytics.capture(
        outcome.silent
          ? 'supporter_purchase_cancelled'
          : 'supporter_purchase_failed',
        {
          ...purchaseProperties,
          error_code: code ?? 'unknown',
          offline: isOfflineError(error),
        }
      )
      if (outcome.report) errorTracking.captureException(error)
      if (!outcome.silent) showStoreError(outcome)
    } finally {
      setPurchasing(false)
    }
  }

  const ctaLabel = useMemo(() => {
    if (!selectedPackage) return i18n.t('paywallCtaSelectPrice')
    const price = selectedPackage.product.priceString
    if (tier === 'tip') return i18n.t('paywallCtaTip', { price })
    if (supporterBilling === 'annual') {
      return i18n.t('paywallCtaSupporterAnnual', { price })
    }
    return i18n.t('paywallCtaSupporterMonthly', { price })
  }, [selectedPackage, tier, supporterBilling])

  const awaitingRegion = webCheckout?.region === 'loading'

  const nothingForSale =
    !!currentOfferings &&
    !missingOfferings &&
    allOfferings.every((offering) => offering.availablePackages.length === 0)
  if (
    !webNotice &&
    (!currentOfferings || missingOfferings || nothingForSale || awaitingRegion)
  ) {
    const empty =
      !!currentOfferings &&
      (missingOfferings || nothingForSale) &&
      !offeringsError
    return (
      <Wrapper
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          padding: 15,
        }}
      >
        {unavailable ? (
          <Empty
            icon={
              <LucideIcon
                icon={CircleAlertIcon}
                size={24}
                color={theme.colors.text}
              />
            }
            title={i18n.t('errorFetchingOfferings')}
            description={i18n.t('purchasesUnavailable')}
          />
        ) : offeringsError || empty ? (
          <Empty
            icon={
              <LucideIcon
                icon={
                  empty
                    ? PackageOpenIcon
                    : offeringsError === 'offline'
                      ? WifiOffIcon
                      : CircleAlertIcon
                }
                size={24}
                color={theme.colors.text}
              />
            }
            title={
              empty
                ? i18n.t('paywall_noOptionsTitle')
                : offeringsError === 'offline'
                  ? i18n.t('common_offlineTitle')
                  : i18n.t('errorFetchingOfferings')
            }
            description={
              empty
                ? i18n.t(noOfferingsKey)
                : offeringsError === 'offline'
                  ? i18n.t('paywall_offline')
                  : i18n.t('paywall_offeringsError')
            }
            action={
              <ActionButton onPress={retryOfferings} loading={loadingOfferings}>
                {i18n.t('common_tryAgain')}
              </ActionButton>
            }
          />
        ) : (
          <Spinner
            size='large'
            delayMs={300}
            label={i18n.t('paywall_loadingOptions')}
          />
        )}
      </Wrapper>
    )
  }

  const showBillingToggle = tier === 'supporter' && annualPackages.length > 0

  const renderPriceOption = (
    pkg: PurchasesPackage,
    afterSelect?: () => void
  ) => {
    const key = getPackageKey(pkg)
    const monthlyEquivalent =
      tier === 'supporter' &&
      supporterBilling === 'annual' &&
      pkg.product.pricePerMonthString
        ? i18n.t('approxPricePerMonth', {
            price: pkg.product.pricePerMonthString,
          })
        : undefined
    return (
      <PriceOption
        key={key}
        pkg={pkg}
        selected={selectedKey === key}
        onPress={() => {
          setSelectedPackage(pkg)
          afterSelect?.()
        }}
        highlight={tier === 'supporter'}
        suffix={
          tier === 'tip'
            ? undefined
            : supporterBilling === 'annual'
              ? i18n.t('eachYear')
              : i18n.t('eachMonth')
        }
        secondary={monthlyEquivalent}
      />
    )
  }
  const tierExplainer =
    tier === 'supporter'
      ? i18n.t('paywallSupporterTabDesc')
      : i18n.t('paywallTipTabDesc')

  const benefits = (
    <View style={{ gap: 16 }}>
      <FounderLetter spacious={isWide} />
      {Platform.OS === 'ios' && <SocialProofRow />}
      {(tier === 'supporter' || webNotice) && (
        <View
          onLayout={(event) =>
            handleTierSectionLayout('supporter', event.nativeEvent.layout.y)
          }
        >
          <ComparisonChart spacious={isWide} scribeAi={scribeAi} />
        </View>
      )}
    </View>
  )
  const storesNotice = webNotice && (
    <View style={{ gap: 14 }}>
      {isWide && (
        <Text
          style={{
            fontFamily: theme.fonts.bold,
            fontSize: theme.fontSize('xl'),
          }}
        >
          {i18n.t('becomeSupporter')}
        </Text>
      )}
      <WebSalesNotice reason={webNotice} />
      <Divider />
      <PaywallLegalFooter onRestore={handleRestore} showRestore={false} />
    </View>
  )
  const pricing = storesNotice ? (
    storesNotice
  ) : (
    <View
      style={{ gap: 14 }}
      onLayout={(event) => {
        if (tier === 'tip')
          handleTierSectionLayout('tip', event.nativeEvent.layout.y)
      }}
    >
      {isWide && (
        <Text
          style={{
            fontFamily: theme.fonts.bold,
            fontSize: theme.fontSize('xl'),
          }}
        >
          {tier === 'supporter'
            ? i18n.t('becomeSupporter')
            : i18n.t('paywallTierTip')}
        </Text>
      )}
      {}
      {tier === 'tip' && !isWide && (
        <View>
          <Text
            style={{
              fontSize: theme.fontSize('md'),
              fontFamily: theme.fonts.semiBold,
              color: theme.colors.text,
              paddingHorizontal: 4,
            }}
          >
            {i18n.t('paywallTierTip')}
          </Text>
        </View>
      )}

      <Text
        style={{
          fontSize: 13,
          color: theme.colors.textAlt,
          lineHeight: 18,
          paddingHorizontal: 4,
        }}
      >
        {tierExplainer}
      </Text>
      {__DEV__ && (
        <XView style={{ alignSelf: 'flex-end', gap: 6 }}>
          <DevPillButton
            icon={RotateCwIcon}
            label='Refresh'
            busy={isRefreshing}
            onPress={handleDevRefresh}
          />
          <DevPillButton
            icon={Trash2Icon}
            label='Reset'
            busy={isResetting}
            onPress={handleDevReset}
            tint={theme.colors.error}
          />
        </XView>
      )}

      {showBillingToggle && (
        <SegmentedControl<SupporterBilling>
          variant='pill'
          size='sm'
          fitContent
          value={supporterBilling}
          onChange={(billing) => {
            setSupporterBilling(billing)
          }}
          style={[{ alignSelf: 'center' }, Platform.OS === 'web' && WEB_TOGGLE]}
          options={[
            { key: 'monthly', label: i18n.t('paywallBillingMonthly') },
            {
              key: 'annual',
              label: i18n.t('paywallBillingAnnual'),
              subLabel: { text: i18n.t('paywallBillingAnnualSave') },
            },
          ]}
        />
      )}

      <View style={{ gap: 6 }}>
        {activePackages.length === 0 && (
          <InlineNotice tone='info' message={i18n.t(noOfferingsKey)} />
        )}
        {(isWide && showAllOptions ? activePackages : visiblePackages).map(
          (pkg) => renderPriceOption(pkg)
        )}
        {hasHiddenOptions && !(isWide && showAllOptions) && (
          <Button
            onPress={() => {
              setShowAllOptions(true)
            }}
            style={{
              paddingHorizontal: 16,
              paddingVertical: 12,
              borderRadius: theme.numbers.borderRadiusMd,
              backgroundColor: theme.colors.backgroundLightest,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
            }}
          >
            <LucideIcon
              icon={ChevronDownIcon}
              size={14}
              color={theme.colors.textAlt}
            />
            <Text
              style={{
                fontSize: 14,
                fontFamily: theme.fonts.semiBold,
                color: theme.colors.textAlt,
              }}
            >
              {i18n.t('paywallShowAllOptions')}
            </Text>
          </Button>
        )}
      </View>

      <Divider />
      <TierSwitchCard
        targetTier={tier === 'supporter' ? 'tip' : 'supporter'}
        onPress={() =>
          handleTierSwitch(tier === 'supporter' ? 'tip' : 'supporter')
        }
      />
      <Divider />
      <PaywallLegalFooter
        onRestore={handleRestore}
        restoring={restoring}
        showRestore={!hasPurchasedBefore && !webCheckout}
      />
      {}
      {hasPurchasedBefore && customer && !webCheckout && (
        <PreviousDonations customer={customer} />
      )}
    </View>
  )
  const purchaseFooter = webNotice ? null : (
    <PaywallPurchaseFooter
      selected={
        !!selectedPackage &&
        (!webCheckout || webCheckout.canBuy(selectedPackage))
      }
      unavailableReason={
        selectedPackage && webCheckout?.waitingFor
          ? i18n.t(WEB_BUY_WAITING_KEYS[webCheckout.waitingFor])
          : undefined
      }
      onSignIn={
        selectedPackage && webCheckout?.waitingFor === 'session'
          ? webCheckout.signIn
          : undefined
      }
      tier={tier}
      ctaLabel={ctaLabel}
      onPurchase={handlePurchase}
      purchasing={purchasing}
    />
  )

  return (
    <Wrapper insets='none' style={{ flex: 1 }}>
      {isWide ? (
        <FoldSplit
          style={{
            flex: 1,
            width: '100%',
            maxWidth: 1100,
            alignSelf: 'center',
            paddingTop: 24,
            paddingBottom: insets.bottom + 16,
          }}
          paddingHorizontal={24}
          gap={24}
          trailingWidth={420}
          leading={
            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={{ paddingBottom: 16 }}
            >
              {benefits}
            </ScrollView>
          }
          trailing={
            <View
              style={{
                width: '100%',
                height: '100%',
                maxHeight: 760,
                alignSelf: 'flex-start',
                backgroundColor: theme.colors.card,
                borderRadius: theme.numbers.borderRadiusLg,
                borderWidth: 1,
                borderColor: theme.colors.border,
                overflow: 'hidden',
              }}
            >
              <ScrollView
                ref={pricingScrollViewRef}
                style={{ flex: 1 }}
                contentContainerStyle={{ padding: 20, gap: 20 }}
              >
                {pricing}
                {!dockFooter && purchaseFooter}
              </ScrollView>
              {dockFooter && purchaseFooter && (
                <View
                  style={{
                    padding: 20,
                    borderTopWidth: 1,
                    borderTopColor: theme.colors.border,
                  }}
                >
                  {purchaseFooter}
                </View>
              )}
            </View>
          }
        />
      ) : (
        <>
          <ScrollView
            ref={scrollViewRef}
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingVertical: 20 }}
          >
            <View
              style={[
                {
                  width: '100%',
                  maxWidth: 680,
                  alignSelf: 'center',
                  paddingHorizontal: 15,
                  gap: 14,
                },
                foldColumn,
              ]}
            >
              {benefits}
              {pricing}
              {!dockFooter && purchaseFooter}
            </View>
          </ScrollView>
          {dockFooter && purchaseFooter && (
            <View
              style={[
                {
                  width: '100%',
                  maxWidth: 680,
                  alignSelf: 'center',
                  paddingHorizontal: 15,
                  paddingTop: 10,
                  paddingBottom: insets.bottom + 10,
                },
                foldColumn,
              ]}
            >
              {purchaseFooter}
            </View>
          )}
        </>
      )}
      <AllOptionsSheet
        visible={!isWide && showAllOptions}
        onClose={() => {
          setShowAllOptions(false)
        }}
      >
        {activePackages.map((pkg) =>
          renderPriceOption(pkg, () => setShowAllOptions(false))
        )}
      </AllOptionsSheet>
    </Wrapper>
  )
}

export default PaywallScreen
