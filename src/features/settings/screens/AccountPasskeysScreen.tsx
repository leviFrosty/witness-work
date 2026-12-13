import { useEffect, useRef, useState } from 'react'
import { Platform, RefreshControl } from 'react-native'
import { useIsFocused } from '@react-navigation/native'
import useTheme from '@/contexts/theme'
import Wrapper from '@/components/ui/layout/Wrapper'
import SettingsScrollView from '@/features/settings/components/shared/SettingsScrollView'
import SettingsInputLayout from '@/features/settings/components/shared/SettingsInputLayout'
import LoadStatus from '@/features/settings/components/account/activity/LoadStatus'
import {
  type LoadFailure,
  loadFailure,
} from '@/features/settings/components/account/activity/loadState'
import PasskeyListSection from '@/features/settings/components/account/passkeys/PasskeyListSection'
import RenamePasskeySheet, {
  type RenamingPasskey,
} from '@/features/settings/components/account/passkeys/RenamePasskeySheet'
import {
  addPasskeyWithToasts,
  letUnlockWithToasts,
  removeWithConfirm,
} from '@/features/settings/components/account/passkeys/passkeyActions'
import {
  type LoadedPasskeys,
  loadPasskeys,
  accountPasskeySupport,
} from '@/app/account/passkeys'
import { syncKeyChangePasskeyNoticeWithPasskeys } from '@/app/account/keyChange/passkeyNoticeStore'
import { addForegroundListener } from '@/lib/appLifecycle'
import i18n from '@/lib/locales'
import { logger } from '@/lib/logger'
import type { PasskeySupport } from '@/lib/passkeys'
import type { Passkey } from '@/lib/serverAccount/passkeyClient'

const AccountPasskeysScreen = () => {
  const theme = useTheme()
  const [loaded, setLoaded] = useState<LoadedPasskeys | null>(null)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<LoadFailure | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [reloads, setReloads] = useState(0)
  const [support, setSupport] = useState<PasskeySupport | null>(null)

  const [busy, setBusy] = useState(false)
  const [renaming, setRenaming] = useState<RenamingPasskey | null>(null)
  const focused = useIsFocused()
  const latest = useRef(0)

  useEffect(() => {
    void accountPasskeySupport().then(setSupport)
  }, [])

  useEffect(() => {
    if (!focused) return
    const run = ++latest.current
    setLoading(true)
    loadPasskeys()
      .then((next) => {
        if (run !== latest.current) return
        setLoaded(next)
        setFailure(null)
        syncKeyChangePasskeyNoticeWithPasskeys(next.passkeys)
      })
      .catch((error: unknown) => {
        if (run !== latest.current) return
        logger.warn('[passkeys] listing failed', error)
        setFailure(loadFailure(error))
      })
      .finally(() => {
        if (run !== latest.current) return
        setLoading(false)
        setRefreshing(false)
      })
  }, [focused, reloads])

  useEffect(() => {
    if (!focused) return
    const foreground = addForegroundListener(() =>
      setReloads((count) => count + 1)
    )
    return () => foreground.remove()
  }, [focused])

  const refresh = () => setReloads((count) => count + 1)

  const act = async (action: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    try {
      await action()
    } finally {
      setBusy(false)
      refresh()
    }
  }

  const passkeys = loaded?.passkeys ?? []
  const showList = loaded != null && failure == null

  return (
    <SettingsInputLayout>
      <Wrapper insets='bottom'>
        <SettingsScrollView
          contentContainerStyle={{ gap: 30, paddingTop: 30, paddingBottom: 30 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true)
                refresh()
              }}
              tintColor={theme.colors.accent}
            />
          }
        >
          {showList ? (
            <PasskeyListSection
              loaded={loaded}
              canAdd={support?.passkeys === true}
              busy={busy}
              onAdd={() =>
                void act(() =>
                  addPasskeyWithToasts({
                    count: passkeys.length,
                    support,
                    source: 'settings',
                  })
                )
              }
              onLetUnlock={
                Platform.OS === 'web'
                  ? undefined
                  : (passkey: Passkey) =>
                      void act(() => letUnlockWithToasts(passkey))
              }
              onRename={(passkey: Passkey) =>
                setRenaming({
                  credentialId: passkey.credentialId,
                  name: loaded.readName(passkey.credentialId, passkey.name),
                })
              }
              onRemove={(passkey: Passkey) =>
                void act(() => removeWithConfirm(passkey, passkeys))
              }
            />
          ) : (
            <LoadStatus
              loading={loading && loaded == null}
              message={
                failure === 'offline'
                  ? i18n.t('passkeys_offline')
                  : failure
                    ? i18n.t('passkeys_loadFailed')
                    : null
              }
              onRetry={refresh}
            />
          )}
        </SettingsScrollView>
        <RenamePasskeySheet
          passkey={renaming}
          accountName={loaded?.name ?? null}
          onClosed={(renamed) => {
            setRenaming(null)
            if (renamed) refresh()
          }}
        />
      </Wrapper>
    </SettingsInputLayout>
  )
}

export default AccountPasskeysScreen
