import { type ComponentProps, useLayoutEffect, useState } from 'react'
import { useNavigation } from '@react-navigation/native'
import AccountDataProtectionPrompt from '@/app/data-protection/AccountDataProtectionPrompt'
import BadgeCelebrationOverlay from '@/features/badges/components/BadgeCelebrationOverlay'
import PetUnlockRevealHost from '@/features/pet/components/PetUnlockRevealHost'
import PlanFinishedCelebrationHost from '@/features/routine/components/PlanFinishedCelebrationHost'
import type MilestoneRevealOverlayComponent from '@/features/milestones/components/MilestoneRevealOverlay'
import { useMilestoneRevealStore } from '@/features/milestones/stores/milestoneReveal'
import StreakCelebration from '@/features/profile/components/StreakCelebration'
import type WhatsNewSheetComponent from '@/features/updates/components/WhatsNewSheet'
import type UpdateRevealOverlayComponent from '@/features/updates/components/reveal/UpdateRevealOverlay'
import type ReviewPromptOverlayComponent from '@/features/updates/components/review/ReviewPromptOverlay'
import {
  shouldPromptReviewAfterUpdateReveal,
  shouldPromptReviewAfterWhatsNew,
} from '@/features/updates/lib/reviewPrompt'
import {
  maybeRequestReviewPrompt,
  useReviewPromptStore,
} from '@/features/updates/stores/reviewPrompt'
import { useUpdateRevealStore } from '@/features/updates/stores/updateReveal'
import { useWhatsNewSheetStore } from '@/features/updates/stores/whatsNewSheet'
import useTakeoverTurn from '@/hooks/useTakeoverTurn'
import { newTakeoverId, useTakeover } from '@/stores/takeover'
import type { RootStackNavigation } from '@/types/rootStack'

type Props = {
  launchReveal: boolean

  whatsNewSince?: string
}

export default function TakeoverHosts({
  launchReveal: launchRevealOnMount,
  whatsNewSince,
}: Props) {
  const rootNavigation = useNavigation<RootStackNavigation>()

  const [launchReveal, setLaunchReveal] = useState(launchRevealOnMount)
  const [launchRevealId] = useState(() => newTakeoverId('update-reveal'))

  useLayoutEffect(() => {
    if (!launchReveal) return
    useTakeover.getState().seed('update-reveal', { id: launchRevealId })
    return () => useTakeover.getState().release(launchRevealId)
  }, [launchReveal, launchRevealId])

  const replaySource = useUpdateRevealStore((s) => s.source)
  const dismissReplay = useUpdateRevealStore((s) => s.dismiss)
  const replay = useTakeoverTurn(
    'update-reveal',
    replaySource !== null && !launchReveal,
    { ignoresHolds: true }
  )
  const revealSource = launchReveal
    ? 'launch'
    : replay.active
      ? replaySource
      : null

  const [whatsNewWanted, setWhatsNewWanted] = useState(
    whatsNewSince !== undefined
  )
  const manualWhatsNew = useWhatsNewSheetStore((s) => s.request)
  const dismissManualWhatsNew = useWhatsNewSheetStore((s) => s.dismiss)
  const effectiveWhatsNewSince = whatsNewWanted
    ? whatsNewSince
    : manualWhatsNew?.sinceVersion
  const whatsNewSource = whatsNewWanted ? 'launch' : manualWhatsNew?.source
  const whatsNew = useTakeoverTurn(
    'whats-new',
    whatsNewWanted || manualWhatsNew !== null,
    { ignoresHolds: manualWhatsNew?.source === 'dev' }
  )

  const [whatsNewShown, setWhatsNewShown] = useState(false)
  if (whatsNew.active && !whatsNewShown) setWhatsNewShown(true)
  const [lastWhatsNewSince, setLastWhatsNewSince] = useState(whatsNewSince)
  if (effectiveWhatsNewSince && effectiveWhatsNewSince !== lastWhatsNewSince) {
    setLastWhatsNewSince(effectiveWhatsNewSince)
  }

  const reviewSource = useReviewPromptStore((s) => s.source)
  const requestReview = useReviewPromptStore((s) => s.request)
  const dismissReview = useReviewPromptStore((s) => s.dismiss)
  const review = useTakeoverTurn('review-prompt', reviewSource !== null, {
    ignoresHolds: reviewSource === 'dev',
  })

  const milestoneRequested = useMilestoneRevealStore((s) => s.show)
  const dismissMilestoneReveal = useMilestoneRevealStore((s) => s.dismiss)
  const milestone = useTakeoverTurn('milestone-reveal', milestoneRequested, {
    ignoresHolds: true,
  })

  return (
    <>
      {lastWhatsNewSince && whatsNewShown && (
        <WhatsNewSheet
          sinceVersion={lastWhatsNewSince}
          show={whatsNew.active}
          onClose={(reason) => {
            const source = whatsNewSource
            if (!source) return
            setWhatsNewWanted(false)
            dismissManualWhatsNew()
            if (!shouldPromptReviewAfterWhatsNew(reason)) return
            if (source === 'dev') {
              requestReview('dev')
            } else {
              maybeRequestReviewPrompt('whats_new')
            }
          }}
        />
      )}
      <StreakCelebration />
      {}
      {revealSource && (
        <UpdateRevealOverlay
          key={revealSource}
          source={revealSource}
          onClosed={(method) => {
            setLaunchReveal(false)
            dismissReplay()
            if (shouldPromptReviewAfterUpdateReveal(revealSource, method)) {
              maybeRequestReviewPrompt('update_reveal')
            }
          }}
        />
      )}
      {review.active && reviewSource && (
        <ReviewPromptOverlay source={reviewSource} onClosed={dismissReview} />
      )}
      {milestone.active && (
        <MilestoneRevealOverlay
          show
          onDismiss={dismissMilestoneReveal}
          onSeeWhatsNew={() => {
            dismissMilestoneReveal()
            rootNavigation.navigate('MilestoneShowcase')
          }}
        />
      )}
      <BadgeCelebrationOverlay />
      <PetUnlockRevealHost />
      <PlanFinishedCelebrationHost />
      <AccountDataProtectionPrompt />
    </>
  )
}

function WhatsNewSheet(props: ComponentProps<typeof WhatsNewSheetComponent>) {
  const Sheet: typeof WhatsNewSheetComponent =
    require('@/features/updates/components/WhatsNewSheet').default
  return <Sheet {...props} />
}

function UpdateRevealOverlay(
  props: ComponentProps<typeof UpdateRevealOverlayComponent>
) {
  const Overlay: typeof UpdateRevealOverlayComponent =
    require('@/features/updates/components/reveal/UpdateRevealOverlay').default
  return <Overlay {...props} />
}

function ReviewPromptOverlay(
  props: ComponentProps<typeof ReviewPromptOverlayComponent>
) {
  const Overlay: typeof ReviewPromptOverlayComponent =
    require('@/features/updates/components/review/ReviewPromptOverlay').default
  return <Overlay {...props} />
}

function MilestoneRevealOverlay(
  props: ComponentProps<typeof MilestoneRevealOverlayComponent>
) {
  const Overlay: typeof MilestoneRevealOverlayComponent =
    require('@/features/milestones/components/MilestoneRevealOverlay').default
  return <Overlay {...props} />
}
