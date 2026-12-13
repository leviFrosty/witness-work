import { useState } from 'react'
import { View } from 'react-native'
import { Image } from 'expo-image'
import { ImageOff as ImageOffIcon } from 'lucide-react-native'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import { DEFAULT_IMAGE_MAX_HEIGHT } from '@/lib/richText/imageLayout'
import {
  useNoteImagePending,
  useNoteImageUri,
} from '@/lib/richText/noteImageRevision'
import { filenameForNoteImage } from '@/lib/syncTransport/imageNames'
import PhotoNotSyncedBadge from '@/components/PhotoNotSyncedBadge'
import type { RichTextImageAttrs } from '@/types/richText'

const NoteImage = (props: {
  image: RichTextImageAttrs
  inRow?: boolean
  onPress?: () => void
}) => {
  const theme = useTheme()
  const uri = useNoteImageUri(props.image.id)
  const pending = useNoteImagePending(props.image.id)
  const [failedUri, setFailedUri] = useState<string | null>(null)
  const ratio = props.image.width / props.image.height
  const { scale } = props.image
  const frame = props.inRow
    ? {
        aspectRatio: ratio,
        width: '100%' as const,
        borderRadius: theme.numbers.borderRadiusMd,
        overflow: 'hidden' as const,
        backgroundColor: theme.colors.backgroundLighter,
      }
    : {
        aspectRatio: ratio,
        maxWidth: '100%' as const,
        alignSelf: 'center' as const,
        borderRadius: theme.numbers.borderRadiusMd,
        overflow: 'hidden' as const,
        backgroundColor: theme.colors.backgroundLighter,
        ...(scale
          ? { width: `${scale * 100}%` as const }
          : ratio < 1
            ? { height: DEFAULT_IMAGE_MAX_HEIGHT }
            : { width: '100%' as const }),
      }

  if (!uri && pending) return <View style={frame} />

  if (!uri || failedUri === uri) {
    return (
      <View
        style={[
          frame,
          {
            maxHeight: 160,
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: 12,
          },
        ]}
        accessibilityRole='image'
        accessibilityLabel={i18n.t('richText_photoMissing')}
      >
        <ImageOffIcon size={22} color={theme.colors.textAlt} />
        <Text
          style={{
            color: theme.colors.textAlt,
            fontSize: theme.fontSize('sm'),
            textAlign: 'center',
          }}
        >
          {i18n.t('richText_photoMissing')}
        </Text>
      </View>
    )
  }

  const image = (
    <>
      <Image
        source={{ uri }}
        style={{ width: '100%', height: '100%' }}
        contentFit='cover'
        recyclingKey={props.image.id}
        transition={120}
        onError={() => setFailedUri(uri)}
        accessibilityIgnoresInvertColors
      />
      <PhotoNotSyncedBadge
        filename={filenameForNoteImage(props.image.id)}
        variant='overlay'
      />
    </>
  )

  if (!props.onPress) {
    return (
      <View
        style={frame}
        accessible
        accessibilityRole='image'
        accessibilityLabel={i18n.t('richText_photo')}
      >
        {image}
      </View>
    )
  }

  return (
    <Button
      onPress={props.onPress}
      style={frame}
      accessibilityRole='imagebutton'
      accessibilityLabel={i18n.t('richText_photo')}
      accessibilityHint={i18n.t('richText_photoHint')}
    >
      {image}
    </Button>
  )
}

export default NoteImage
