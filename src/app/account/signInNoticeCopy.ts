import {
  History as HistoryIcon,
  MonitorSmartphone as MonitorSmartphoneIcon,
  UserRoundKey as UserRoundKeyIcon,
} from 'lucide-react-native'
import type { AppIcon } from '@/components/ui/LucideIcon'
import type {
  SignInNotice,
  SignInNoticeKind,
} from '@/app/account/signInNotices'
import { activityTitle } from '@/features/settings/components/account/activity/activityCopy'
import i18n, { type TranslationKey } from '@/lib/locales'

type RowSpec = {
  icon: AppIcon

  title: { key: string; plural: boolean }

  description: TranslationKey

  latest: TranslationKey

  action: {
    id: string
    label: TranslationKey
    screen: 'Account Devices' | 'Account Passkeys' | 'Account Activity'
  }
}

const devices = {
  id: 'devices',
  label: 'accountSecurity_devices',
  screen: 'Account Devices',
} as const

const signOut = {
  description: 'signInNotice_sessionDescription' as const,
  latest: 'signInNotice_sessionLatest' as const,
}

export const SIGN_IN_NOTICE_ROWS: Record<SignInNoticeKind, RowSpec> = {
  session: {
    icon: MonitorSmartphoneIcon,
    title: { key: 'signInNotice_sessionTitle', plural: true },
    ...signOut,
    action: devices,
  },
  approval: {
    icon: MonitorSmartphoneIcon,
    title: { key: 'signInNotice_approvalTitle', plural: true },
    ...signOut,
    action: devices,
  },
  passkey: {
    icon: UserRoundKeyIcon,
    title: { key: 'signInNotice_passkeyTitle', plural: true },
    description: 'signInNotice_passkeyDescription',
    latest: 'signInNotice_passkeyLatest',
    action: {
      id: 'passkeys',
      label: 'accountSecurity_passkeys',
      screen: 'Account Passkeys',
    },
  },
  overflow: {
    icon: HistoryIcon,
    title: { key: 'signInNotice_overflowTitle', plural: false },
    description: 'signInNotice_overflowDescription',
    latest: 'signInNotice_overflowDescription',
    action: {
      id: 'activity',
      label: 'accountSecurity_activity',
      screen: 'Account Activity',
    },
  },
}

const activitySentence = (notice: SignInNotice): string | null =>
  notice.entryKind
    ? activityTitle({
        kind: notice.entryKind,
        method: notice.method,
        slotId: null,
        session: notice.device,
        actor: notice.actor,
      })
    : null

export const signInNoticeTitle = (notice: SignInNotice): string =>
  i18n.t(SIGN_IN_NOTICE_ROWS[notice.kind].title.key as TranslationKey, {
    count: notice.count,
  })

export function signInNoticeDescription(notice: SignInNotice): string {
  const row = SIGN_IN_NOTICE_ROWS[notice.kind]
  const key = notice.count > 1 ? row.latest : row.description
  return i18n.t(key, {
    activity: activitySentence(notice) ?? '',
  })
}
