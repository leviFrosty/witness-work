import { BookOpen as BookOpenIcon } from 'lucide-react-native'
import { useState } from 'react'
import { Platform, View } from 'react-native'
import Avatar, { isRenderableImageValue } from '@/components/ui/Avatar'
import ContextMenu from '@/components/ui/ContextMenu'
import Copyeable from '@/components/ui/Copyeable'
import InfoPopover from '@/components/ui/InfoPopover'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import { mix, relativeLuminance, withAlpha } from '@/lib/color'
import { formatMonthDayCompact } from '@/lib/dates'
import i18n from '@/lib/locales'
import ContactAvatarViewer from '@/features/contacts/components/ContactAvatarViewer'
import PhotoNotSyncedBadge from '@/components/PhotoNotSyncedBadge'
import { contactPhotoFilename } from '@/lib/syncTransport/imageNames'
import GenderIcon from '@/components/GenderIcon'
import useContactAvatarActions from '@/features/contacts/hooks/useContactAvatarActions'
import { Contact } from '@/types/contact'
import { Visit } from '@/types/visit'
import { hasCapability } from '@/lib/platformCapabilities'
import { usePreferences } from '@/stores/preferences'
import moment from 'moment'

type Props = {
  contact: Contact
  heroBackground: string
  heroForeground: string

  overlap: number
  isActiveStudy: boolean
  mostRecentStudy: Visit | null

  onEdit: () => void
}

const ContactHero = ({
  contact,
  heroBackground,
  heroForeground,
  overlap,
  isActiveStudy,
  mostRecentStudy,
  onEdit,
}: Props) => {
  const theme = useTheme()
  const dataProtectionMode = usePreferences((s) => s.dataProtectionMode)
  const [viewerOpen, setViewerOpen] = useState(false)
  const rawAvatar = contact.avatar ?? { type: 'none' as const, value: '' }
  const avatar = dataProtectionMode
    ? { type: 'none' as const, value: '' }
    : rawAvatar

  const isImageAvatar =
    !dataProtectionMode &&
    avatar.type === 'image' &&
    isRenderableImageValue(avatar.value)
  const photo = useContactAvatarActions(contact, isImageAvatar)
  const initialIsLight = relativeLuminance(theme.colors.textInverse) > 0.5
  const avatarNode = (
    <Avatar
      avatar={avatar}
      name={contact.name}
      size={58}
      focusable={!isImageAvatar}
      background={
        contact.avatarBackground ??
        mix(heroBackground, initialIsLight ? '#000000' : '#FFFFFF', 0.25)
      }
    />
  )

  const studyDate = mostRecentStudy
    ? formatMonthDayCompact(moment(mostRecentStudy.date))
    : null

  return (
    <View
      style={{
        backgroundColor: heroBackground,
        paddingHorizontal: 20,
        paddingTop: 8,
        paddingBottom: overlap + 8,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
      }}
    >
      <View
        style={{
          borderRadius: 32,
          borderWidth: 3,
          borderColor: withAlpha(heroForeground, 0x99),
        }}
      >
        {isImageAvatar ? (
          <ContextMenu
            onPress={() => setViewerOpen(true)}
            accessibilityLabel={i18n.t('profilePicture')}
            pointerEffect='lift'
            hoverRadius={29}
            actions={[
              [
                {
                  id: 'view',
                  title: i18n.t('viewPhoto'),
                  systemImage: 'photo',
                  onPress: () => setViewerOpen(true),
                },
              ],
              [
                {
                  id: 'edit_photo',
                  title: i18n.t('editPhotoEllipsis'),
                  systemImage: 'crop',
                  onPress: () => void photo.edit(),
                },
                hasCapability('photoLibrarySave') && {
                  id: 'save',
                  title: i18n.t('saveToPhotos'),
                  systemImage: 'square.and.arrow.down',
                  onPress: () => void photo.save(),
                },
                {
                  id: 'share',
                  title: i18n.t('shareEllipsis'),
                  systemImage: 'square.and.arrow.up',
                  onPress: () => void photo.share(),
                },
              ],
            ]}
          >
            {avatarNode}
          </ContextMenu>
        ) : Platform.OS === 'ios' ? (
          <ContextMenu
            actions={[
              {
                id: 'edit',
                title: i18n.t('editEllipsis'),
                systemImage: 'pencil',
                onPress: onEdit,
              },
            ]}
          >
            {avatarNode}
          </ContextMenu>
        ) : (
          avatarNode
        )}
      </View>
      {isImageAvatar && photo.editor}
      {isImageAvatar && (
        <ContactAvatarViewer
          visible={viewerOpen}
          contact={contact}
          onClose={() => setViewerOpen(false)}
        />
      )}
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Copyeable
            accessibilityRole='header'
            style={{ flexShrink: 1 }}
            textProps={{
              numberOfLines: 3,
              style: {
                fontSize: 24,
                lineHeight: 28,
                fontFamily: theme.fonts.bold,
                color: heroForeground,
              },
            }}
          >
            {contact.name}
          </Copyeable>
          {contact.gender && !dataProtectionMode && (
            <GenderIcon
              gender={contact.gender}
              size={16}
              color={heroForeground}
              opacity={0.7}
            />
          )}
        </View>
        {studyDate && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <LucideIcon icon={BookOpenIcon} size={13} color={heroForeground} />
            <Text
              style={{
                fontSize: theme.fontSize('sm'),
                fontFamily: theme.fonts.semiBold,
                color: heroForeground,
                flexShrink: 1,
              }}
            >
              {isActiveStudy
                ? i18n.t('contactDetails.studying')
                : i18n.t('contactDetails.lastStudy', { date: studyDate })}
            </Text>
            <InfoPopover
              inline
              color={heroForeground}
              title={i18n.t('contactDetails.studyRuleTitle')}
              description={i18n.t('contactDetails.studyRuleDescription')}
            />
          </View>
        )}
        <PhotoNotSyncedBadge
          filename={contactPhotoFilename(contact.id, avatar)}
          variant='inline'
          color={heroForeground}
        />
      </View>
    </View>
  )
}

export default ContactHero
