import { create } from 'zustand'
import { isLocalOnly } from '@/lib/appUpdate/localOnly'
import type { ContextMenuAction } from '@/components/ui/ContextMenu.types'
import type { TranslationKey } from '@/lib/locales'

export type AppUpdateStatus = 'idle' | 'checking' | 'downloading' | 'ready'

export type AppUpdateStore = {
  status: AppUpdateStatus
  bundleId: string | null
}

export const useAppUpdate = create<AppUpdateStore>(() => ({
  status: 'idle',
  bundleId: null,
}))

export function effectiveAppUpdateStatus(
  state: Pick<AppUpdateStore, 'status' | 'bundleId'>
): AppUpdateStatus {
  if (state.status === 'checking' || state.status === 'downloading')
    return state.status
  if (state.status === 'ready' || state.bundleId !== null) return 'ready'
  return 'idle'
}

export type AppUpdateMenuPresentation = {
  titleKey: TranslationKey
  systemImage: NonNullable<ContextMenuAction['systemImage']>
  disabled: boolean
}

export function appUpdateMenuPresentation(
  status: AppUpdateStatus
): AppUpdateMenuPresentation {
  switch (status) {
    case 'checking':
      return {
        titleKey: 'update_checking',
        systemImage: 'arrow.clockwise',
        disabled: true,
      }
    case 'downloading':
      return {
        titleKey: 'update_downloading',
        systemImage: 'square.and.arrow.down',
        disabled: true,
      }
    case 'ready':
      return {
        titleKey: 'pendingUpdateCard_cta',
        systemImage: 'checkmark.circle',
        disabled: false,
      }
    case 'idle':
      return {
        titleKey: 'checkForUpdate',
        systemImage: 'arrow.clockwise',
        disabled: false,
      }
  }
}

type AppUpdateAction = () => Promise<unknown>

let registeredAction: AppUpdateAction | null = null

export function registerAppUpdateAction(action: AppUpdateAction | null) {
  registeredAction = action
}

export function runAppUpdateAction(): Promise<unknown> {
  if (isLocalOnly()) {
    const { openAppUpdate } =
      require('@/lib/storeListing') as typeof import('@/lib/storeListing')
    return openAppUpdate()
  }
  if (!registeredAction) return Promise.resolve()
  return registeredAction()
}

export function resetAppUpdateState() {
  useAppUpdate.setState({ status: 'idle', bundleId: null })
}
