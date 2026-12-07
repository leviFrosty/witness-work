import { useEffect, useRef, useState } from 'react'
import { Keyboard, Platform, type TextInput, View } from 'react-native'
import Animated, {
  KeyboardState,
  useAnimatedKeyboard,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  type RouteProp,
  useNavigation,
  useRoute,
} from '@react-navigation/native'
import Wrapper from '@/components/ui/layout/Wrapper'
import useWebKeyboardInset from '@/hooks/useWebKeyboardInset'
import { analytics } from '@/lib/analytics'
import type { RootStackNavigation, RootStackParamList } from '@/types/rootStack'
import {
  forgoScribeResume,
  useScribeAvailability,
  useScribeConversation,
  useScribePaperCapture,
  useScribePhotoCapture,
  useScribeUsage,
  useScribeVoiceAvailability,
  type ScribeInputSource,
} from '@/features/scribe'
import ScribeConversationHeader from '@/features/scribe/components/ScribeConversationHeader'
import ScribeConversationFooter from '@/features/scribe/components/ScribeConversationFooter'
import ScribeComposer from '@/features/scribe/components/ScribeComposer'
import ScribeTimeline from '@/features/scribe/components/ScribeTimeline'
import ScribeVoiceSheet from '@/features/scribe/components/ScribeVoiceSheet'
import type { RenderSupporterCta } from '@/features/scribe/components/ScribeStateCards'
import type { ScribeImportContext } from '@/features/scribe/components/ScribeReviewFooter'
import { useReloadState } from '@/lib/reloadRestore'

const sentSubmitIds = new Set<string>()

interface Props {
  renderSupporterCta?: RenderSupporterCta
}

const Conversation = ({
  renderSupporterCta,
  importContext,
  onNewConversation,
  onAdopt,
}: Props & {
  importContext: ScribeImportContext | null
  onNewConversation: () => void

  onAdopt: (conversationId: string) => void
}) => {
  const navigation = useNavigation<RootStackNavigation>()
  const { params } =
    useRoute<RouteProp<RootStackParamList, 'ScribeConversation'>>()
  const controller = useScribeConversation(params.conversationId ?? null)
  const availability = useScribeAvailability()
  const voiceAvailability = useScribeVoiceAvailability()
  const { usage } = useScribeUsage()
  const photo = useScribePhotoCapture()
  const paper = useScribePaperCapture()
  const [draft, setDraft] = useReloadState('draft', '')
  const [draftSource, setDraftSource] = useReloadState<ScribeInputSource>(
    'draftSource',
    'keyboard'
  )

  const [voice, setVoice] = useState<'conversation' | 'say_a_change' | null>(
    null
  )
  const [voiceMinimized, setVoiceMinimized] = useState(false)
  const inputRef = useRef<TextInput>(null)
  const { conversationId, run } = controller
  const running = run.phase === 'sending' || run.phase === 'thinking'

  useEffect(() => {
    if (conversationId && conversationId !== params.conversationId)
      onAdopt(conversationId)
  }, [conversationId, params.conversationId, onAdopt])

  const { initialText, submitId } = params
  useEffect(() => {
    if (!initialText || !submitId || sentSubmitIds.has(submitId)) return
    sentSubmitIds.add(submitId)
    navigation.setParams({ initialText: undefined, submitId: undefined })
    void controller.send({
      text: initialText,
      source: params.inputSource ?? 'voice',
      entry: params.entry,
    })
  }, [initialText, submitId, params, navigation, controller])

  const paperPages = params.paperPages
  const readPages = useRef<typeof paperPages>(undefined)
  useEffect(() => {
    if (!paperPages?.length || readPages.current === paperPages) return
    readPages.current = paperPages
    navigation.setParams({ paperPages: undefined })
    void paper.capture('pages', paperPages).then((text) => {
      if (!text) return
      setDraft(text)
      setDraftSource('paper')
      forgoScribeResume()
    })
  }, [paperPages, navigation, paper, setDraft, setDraftSource])

  const draftText = params.draftText
  useEffect(() => {
    if (!draftText) return
    navigation.setParams({ draftText: undefined })
    setDraft((typed) =>
      typed.trim() ? `${typed.trim()} ${draftText}` : draftText
    )
    setDraftSource('voice')
    forgoScribeResume()

    const timer = setTimeout(() => inputRef.current?.focus(), 450)
    return () => clearTimeout(timer)
  }, [draftText, navigation, setDraft, setDraftSource])

  const focusComposer = params.focusComposer
  useEffect(() => {
    if (!focusComposer) return
    let focused = false
    const focus = () => {
      if (focused) return
      focused = true
      inputRef.current?.focus()
    }
    const timer = setTimeout(focus, 450)
    const unsubscribe = navigation.addListener('transitionEnd', focus)
    return () => {
      clearTimeout(timer)
      unsubscribe()
    }
  }, [focusComposer, navigation])

  const editDraft = (text: string) => {
    setDraft(text)
    forgoScribeResume()
  }
  const startNewConversation = () => {
    forgoScribeResume()
    onNewConversation()
  }

  const send = () => {
    const text = draft.trim()
    if (!text) return
    setDraft('')
    setDraftSource('keyboard')
    paper.clearError()
    void controller.send({
      text,
      source: draftSource,
      entry: controller.items.length === 0 ? params.entry : 'conversation',
    })
  }

  const selectSuggestion = (text: string) => {
    Keyboard.dismiss()
    setDraft('')
    setDraftSource('keyboard')
    paper.clearError()
    void controller.send({
      text,
      source: 'keyboard',
      entry: controller.items.length === 0 ? params.entry : 'conversation',
    })
  }

  const canMessage =
    availability.status === 'available' &&
    !availability.limited &&
    controller.budget !== 'full' &&
    !(run.phase === 'error' && run.error.code === 'context_full')
  const voiceSupported = voiceAvailability !== 'unsupported'
  const listen = (entry: 'conversation' | 'say_a_change') => {
    if (voice) {
      setVoiceMinimized(false)
      return
    }
    Keyboard.dismiss()
    setVoiceMinimized(false)
    setVoice(entry)
  }
  const speak = () => {
    paper.clearError()
    listen('conversation')
  }
  const sayAChange = () => {
    if (!voiceSupported || availability.status !== 'available') {
      inputRef.current?.focus()
      return
    }
    listen('say_a_change')
  }
  const closeVoice = () => {
    setVoice(null)
    setVoiceMinimized(false)
  }
  const sendVoice = (text: string) => {
    const entry = voice ?? 'conversation'
    closeVoice()
    void controller.send({ text, source: 'voice', entry })
  }

  const typeVoice = (heard?: string) => {
    closeVoice()
    if (heard) {
      setDraft((typed) => (typed.trim() ? `${typed.trim()} ${heard}` : heard))
      setDraftSource('voice')
      forgoScribeResume()
    }
    setTimeout(() => inputRef.current?.focus(), 350)
  }
  const upgrade = () => {
    analytics.capture('scribe_upsell_tapped', { surface: 'limit_reached' })
    navigation.navigate('Paywall', {
      initialTier: 'supporter',
      source: 'scribe_limit_reached',
    })
  }

  return (
    <>
      <ScribeConversationHeader
        onHistory={() => navigation.navigate('ScribeHistory')}
        onNewConversation={conversationId ? startNewConversation : undefined}
      />
      <View style={{ flex: 1 }}>
        <ScribeTimeline
          controller={controller}
          onSayAChange={canMessage ? sayAChange : undefined}
          onSelectSuggestion={
            canMessage && draft.trim().length === 0
              ? selectSuggestion
              : undefined
          }
        />
        {voice ? (
          <ScribeVoiceSheet
            onSend={sendVoice}
            onType={typeVoice}
            onClose={closeVoice}
            minimized={voiceMinimized}
            onMinimizedChange={setVoiceMinimized}
          />
        ) : null}
      </View>
      <ScribeConversationFooter
        controller={controller}
        availability={availability}
        usage={usage}
        importContext={importContext}
        onNewConversation={startNewConversation}
        onUpgrade={upgrade}
        renderSupporterCta={renderSupporterCta}
        composer={
          <ScribeComposer
            inputRef={inputRef}
            value={draft}
            onChangeText={editDraft}
            onSend={send}
            running={running}
            onStop={controller.stop}
            canSend={availability.status === 'available'}
            onSpeak={voiceSupported ? speak : undefined}
            photo={photo}
            paper={paper}
            onCaptured={(text, source) => {
              const gap = source === 'paper' ? '\n\n' : '\n'
              setDraft((current) =>
                current ? `${current}${gap}${text}` : text
              )
              setDraftSource(source)
              forgoScribeResume()
              inputRef.current?.focus()
            }}
          />
        }
      />
      {photo.picker}
      {paper.picker}
    </>
  )
}

const ScribeConversationScreen = ({ renderSupporterCta }: Props) => {
  const navigation = useNavigation<RootStackNavigation>()
  const { params } =
    useRoute<RouteProp<RootStackParamList, 'ScribeConversation'>>()
  const [session, setSession] = useState(0)
  const [adopted, setAdopted] = useState<string | null>(null)
  const importSourceRef = useRef<'onboarding' | 'settings' | null>(
    params.entry === 'onboarding' || params.entry === 'settings'
      ? params.entry
      : null
  )
  if (params.entry === 'onboarding' || params.entry === 'settings') {
    importSourceRef.current = params.entry
  }
  const importContext: ScribeImportContext | null =
    params.importMethod && importSourceRef.current
      ? { method: params.importMethod, source: importSourceRef.current }
      : null

  const keyboard = useAnimatedKeyboard()

  const trustKeyboard = useSharedValue(
    Platform.select({ android: Keyboard.isVisible(), default: true })
  )
  useAnimatedReaction(
    () => keyboard.state.value,
    (state) => {
      if (state !== KeyboardState.OPEN && state !== KeyboardState.UNKNOWN)
        trustKeyboard.value = true
    }
  )
  const insets = useSafeAreaInsets()
  const webKeyboardInset = useWebKeyboardInset()
  const keyboardPadding = useAnimatedStyle(() => ({
    paddingBottom: trustKeyboard.value
      ? Math.max(
          keyboard.height.value - insets.bottom,
          webKeyboardInset - insets.bottom,
          0
        )
      : 0,
  }))

  const newConversation = () => {
    navigation.setParams({
      conversationId: undefined,
      initialText: undefined,
      submitId: undefined,
      inputSource: undefined,
      draftText: undefined,
      paperPages: undefined,
      entry: 'conversation',
      focusComposer: true,
    })
    setSession((n) => n + 1)
  }
  const adopt = (conversationId: string) => {
    setAdopted(conversationId)
    navigation.setParams({ conversationId })
  }

  const shown =
    !params.conversationId || params.conversationId === adopted
      ? 'own'
      : params.conversationId

  return (
    <Wrapper insets='bottom' style={{ flex: 1 }}>
      <Animated.View style={[{ flex: 1 }, keyboardPadding]}>
        <Conversation
          key={`${session}:${shown}`}
          renderSupporterCta={renderSupporterCta}
          importContext={importContext}
          onNewConversation={newConversation}
          onAdopt={adopt}
        />
      </Animated.View>
    </Wrapper>
  )
}

export default ScribeConversationScreen
