import { View, useWindowDimensions } from 'react-native'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import Haptics from '@/lib/haptics'
import i18n, { type TranslationKey } from '@/lib/locales'
import { toast } from '@/stores/toasts'
import { recordImport, type ImportSource } from '@/stores/importSession'
import { undoScribeProposal, useScribeProposal } from '@/features/scribe'

const FOOTER_FONT_SCALE_CAP = 1.4

export interface ScribeImportContext {
  method: 'notes' | 'paper'
  source: ImportSource
}

const ScribeReviewFooter = ({
  proposalId,
  importContext,
}: {
  proposalId: string
  importContext?: ScribeImportContext | null
}) => {
  const theme = useTheme()
  const { fontScale } = useWindowDimensions()
  const controller = useScribeProposal(proposalId)
  const { proposal, counts, canAdd } = controller
  if (
    !proposal ||
    (proposal.status !== 'pending' && proposal.status !== 'applying')
  )
    return null
  const applying = proposal.status === 'applying'
  const blocked =
    counts.needsChoice > 0
      ? i18n.t('scribe_addBlocked')
      : counts.needsConsent > 0
        ? i18n.t('scribe_addBlockedConsent')
        : null

  const add = async () => {
    const result = await controller.add()

    if (result.status === 'failed' || result.appliedCards === 0) {
      void Haptics.error()
      return
    }
    void Haptics.success()
    if (importContext) {
      recordImport({
        id: proposalId,
        method: importContext.method,
        source: importContext.source,
        kind: 'imported',
        itemCount: result.appliedCards,
      })
    }
    toast.undo({
      title: i18n.t('scribe_added' as TranslationKey, {
        count: result.appliedCards,
      }),
      onUndo: () => void undoScribeProposal(proposalId, 'toast'),
    })
  }

  return (
    <View style={{ gap: 8 }}>
      {blocked ? (
        <Text
          accessibilityLiveRegion='polite'
          allowFontScaling={false}
          style={{
            textAlign: 'center',
            fontSize:
              theme.fontSize('sm') * Math.min(fontScale, FOOTER_FONT_SCALE_CAP),
            color: theme.colors.warnText,
          }}
        >
          {blocked}
        </Text>
      ) : null}
      <Button
        noTransform
        onPress={() => void add()}
        disabled={!canAdd || applying}
        loading={applying}
        loadingColor={theme.colors.textInverse}
        style={{
          minHeight: 54,
          paddingVertical: 8,
          borderRadius: 999,
          backgroundColor: canAdd
            ? theme.colors.accent
            : theme.colors.accentAlt,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Text
          maxFontSizeMultiplier={FOOTER_FONT_SCALE_CAP}
          style={{
            fontSize: theme.fontSize('lg'),
            fontFamily: theme.fonts.semiBold,
            color: theme.colors.textInverse,
          }}
        >
          {i18n.t('scribe_add' as TranslationKey, { count: counts.selected })}
        </Text>
      </Button>
      <Text
        allowFontScaling={false}
        style={{
          textAlign: 'center',
          fontSize:
            (theme.fontSize('xs') + 1) *
            Math.min(fontScale, FOOTER_FONT_SCALE_CAP),
          color: theme.colors.textAlt,
        }}
      >
        {i18n.t('scribe_disclaimer')}
      </Text>
    </View>
  )
}

export default ScribeReviewFooter
