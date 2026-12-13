import {
  BookOpen as BookOpenIcon,
  UserPlus as UserPlusIcon,
} from 'lucide-react-native'
import moment from 'moment'
import { useState } from 'react'
import { Platform, Pressable, View } from 'react-native'
import GenderIcon from '@/components/GenderIcon'
import PhotoNotSyncedBadge from '@/components/PhotoNotSyncedBadge'
import Avatar, { isRenderableImageValue } from '@/components/ui/Avatar'
import AvatarGroup from '@/components/ui/AvatarGroup'
import ContextMenu from '@/components/ui/ContextMenu'
import Copyeable from '@/components/ui/Copyeable'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import InfoPopover from '@/components/ui/InfoPopover'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PointerHover from '@/components/ui/PointerHover'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import { mix, relativeLuminance, withAlpha } from '@/lib/color'
import { formatMonthDayCompact } from '@/lib/dates'
import i18n from '@/lib/locales'
import { hasCapability } from '@/lib/platformCapabilities'
import { contactPhotoFilename } from '@/lib/syncTransport/imageNames'
import { usePreferences } from '@/stores/preferences'
import { Contact } from '@/types/contact'
import { Visit } from '@/types/visit'
import ContactAvatarViewer from '@/features/contacts/components/ContactAvatarViewer'
import SharedPersonAvatar from '@/features/contacts/components/sharing/SharedPersonAvatar'
import useContactAvatarActions from '@/features/contacts/hooks/useContactAvatarActions'
import {
  formatSharedNames,
  sharedHeroPillLabel,
} from '@/features/contacts/lib/sharedContactLabels'

type HeroSharedPerson = {
  id: string
  name: string
  avatar?: string
  color?: string
}

type Props = {
  contact: Contact
  heroBackground: string
  heroForeground: string
  overlap: number
  isActiveStudy: boolean
  mostRecentStudy: Visit | null
  onEdit: () => void
  onPressShared?: () => void
  extraSharedPeople?: HeroSharedPerson[]
  extraSharedLabel?: string
}

const ContactHero = ({
  contact,
  heroBackground,
  heroForeground,
  overlap,
  isActiveStudy,
  mostRecentStudy,
  onEdit,
  onPressShared,
  extraSharedPeople,
  extraSharedLabel,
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

  const pillState = (() => {
    if (contact.shared) {
      const others = contact.shared.members.filter(
        (m) => m.memberId !== contact.shared!.myMemberId
      )
      const people: HeroSharedPerson[] =
        others.length > 0
          ? others.slice(0, 3).map((m) => ({
              id: m.memberId,
              name: m.name,
              avatar: m.avatar,
              color: m.color,
            }))
          : contact.shared.pendingInvites.slice(0, 3).map((inv) => ({
              id: inv.inviteId,
              name: inv.name,
              color: inv.color,
            }))
      return {
        shared: true,
        people,
        label: sharedHeroPillLabel(contact.shared),
      }
    }
    if (extraSharedPeople && extraSharedPeople.length > 0) {
      return {
        shared: true,
        people: extraSharedPeople.slice(0, 3),
        label:
          extraSharedLabel ??
          formatSharedNames(extraSharedPeople.map((p) => p.name)),
      }
    }
    return null
  })()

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
        {pillState ? (
          <PointerHover effect='highlight'>
            <Pressable
              testID='contact-hero-shared-pill'
              accessibilityRole='button'
              accessibilityLabel={pillState.label}
              onPress={onPressShared}
              style={({ pressed }) => ({
                minHeight: MIN_TOUCH_TARGET,
                justifyContent: 'center',
                alignSelf: 'flex-start',
                marginVertical: -8,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  minHeight: 28,
                  paddingHorizontal: 10,
                  paddingVertical: 4,
                  borderRadius: 999,
                  backgroundColor: 'rgba(0,0,0,0.26)',
                }}
              >
                {pillState.people.length > 0 ? (
                  <AvatarGroup size={18} ringColor='rgba(0,0,0,0.26)'>
                    {pillState.people.map((person) => (
                      <SharedPersonAvatar
                        key={person.id}
                        name={person.name}
                        avatar={person.avatar}
                        color={person.color}
                        size={18}
                      />
                    ))}
                  </AvatarGroup>
                ) : null}
                <Text
                  numberOfLines={1}
                  style={{
                    fontSize: theme.fontSize('xs') + 1,
                    fontFamily: theme.fonts.semiBold,
                    color: '#FFFFFF',
                    flexShrink: 1,
                  }}
                >
                  {pillState.label}
                </Text>
                <LucideIcon
                  icon={ChevronForwardIcon}
                  size={12}
                  color='rgba(255,255,255,0.85)'
                />
              </View>
            </Pressable>
          </PointerHover>
        ) : onPressShared ? (
          <PointerHover effect='highlight'>
            <Pressable
              testID='contact-hero-share-button'
              accessibilityRole='button'
              accessibilityLabel={i18n.t('sharedContacts.shareAction')}
              onPress={onPressShared}
              style={({ pressed }) => ({
                minHeight: MIN_TOUCH_TARGET,
                justifyContent: 'center',
                alignSelf: 'flex-start',
                marginVertical: -8,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  minHeight: 28,
                  paddingHorizontal: 10,
                  paddingVertical: 4,
                  borderRadius: 999,
                  backgroundColor: 'rgba(0,0,0,0.20)',
                }}
              >
                <LucideIcon icon={UserPlusIcon} size={13} color='#FFFFFF' />
                <Text
                  numberOfLines={1}
                  style={{
                    fontSize: theme.fontSize('xs') + 1,
                    fontFamily: theme.fonts.semiBold,
                    color: '#FFFFFF',
                  }}
                >
                  {i18n.t('sharedContacts.shareAction')}
                </Text>
                <LucideIcon
                  icon={ChevronForwardIcon}
                  size={12}
                  color='rgba(255,255,255,0.85)'
                />
              </View>
            </Pressable>
          </PointerHover>
        ) : null}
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
