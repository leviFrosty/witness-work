import { useEffect } from 'react'
import { AppState } from 'react-native'
import {
  addBackgroundListener,
  addForegroundListener,
} from '@/lib/appLifecycle'
import { useUpdateRequired } from '@/lib/appUpdate/updateRequired'
import { useLab } from '@/lib/labs'
import { logger } from '@/lib/logger'
import { accountSessions, onAccountChange } from '@/lib/serverAccount'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import { useSharedContactsStore } from '@/stores/sharedContactsStore'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import {
  isKeyChangeMigrating,
  useKeyChangeStatus,
} from '@/app/account/keyChange/status'
import {
  serializeContactCore,
  serializeVisitRecord,
} from '@/app/sharedContacts/contactRecords'
import { sharedContactsEngine } from '@/app/sharedContacts/sharedContactsService'

const PUSH_DEBOUNCE_MS = 250

const logError = (context: string) => (error: unknown) =>
  logger.warn(`[sharedContacts] ${context}`, error)

function isReady(): boolean {
  return (
    accountSessions.snapshot() !== null &&
    !useUpdateRequired.getState().required &&
    !isKeyChangeMigrating()
  )
}

export default function SharedContactsRuntime() {
  const enabled = useLab('sharedContacts')

  useEffect(() => {
    if (!enabled) {
      sharedContactsEngine.stopLiveSockets()
      useSharedContactsStore.getState().setRunning(false)
      return
    }

    let active = true
    const contactTimers = new Map<string, ReturnType<typeof setTimeout>>()
    const visitTimers = new Map<string, ReturnType<typeof setTimeout>>()
    const deleteTimers = new Map<string, ReturnType<typeof setTimeout>>()
    let policyTimer: ReturnType<typeof setTimeout> | null = null

    const scheduleContactPush = (contactId: string) => {
      const existing = contactTimers.get(contactId)
      if (existing) clearTimeout(existing)
      contactTimers.set(
        contactId,
        setTimeout(() => {
          contactTimers.delete(contactId)
          if (!active || !isReady()) return
          void sharedContactsEngine
            .pushContactChange(contactId)
            .catch(logError('pushContactChange'))
        }, PUSH_DEBOUNCE_MS)
      )
    }

    const scheduleVisitPush = (visitId: string) => {
      const existing = visitTimers.get(visitId)
      if (existing) clearTimeout(existing)
      visitTimers.set(
        visitId,
        setTimeout(() => {
          visitTimers.delete(visitId)
          if (!active || !isReady()) return
          void sharedContactsEngine
            .pushVisitChange(visitId)
            .catch(logError('pushVisitChange'))
        }, PUSH_DEBOUNCE_MS)
      )
    }

    const scheduleVisitDelete = (contactId: string, visitId: string) => {
      const existingPush = visitTimers.get(visitId)
      if (existingPush) {
        clearTimeout(existingPush)
        visitTimers.delete(visitId)
      }
      const existingDelete = deleteTimers.get(visitId)
      if (existingDelete) clearTimeout(existingDelete)
      deleteTimers.set(
        visitId,
        setTimeout(() => {
          deleteTimers.delete(visitId)
          if (!active || !isReady()) return
          void sharedContactsEngine
            .pushVisitDelete(contactId, visitId)
            .catch(logError('pushVisitDelete'))
        }, PUSH_DEBOUNCE_MS)
      )
    }

    const schedulePolicySync = () => {
      if (policyTimer) clearTimeout(policyTimer)
      policyTimer = setTimeout(() => {
        policyTimer = null
        if (!active || !isReady()) return
        void sharedContactsEngine
          .syncOwnerPolicies()
          .catch(logError('syncOwnerPolicies'))
      }, PUSH_DEBOUNCE_MS)
    }

    const reconcile = (syncNow: boolean) => {
      if (!active) return
      const ready = isReady()
      useSharedContactsStore.getState().setRunning(ready)
      if (ready && AppState.currentState === 'active') {
        sharedContactsEngine.startLiveSockets()
        if (syncNow) {
          void sharedContactsEngine.syncAll().catch(logError('syncAll'))
        }
      } else {
        sharedContactsEngine.stopLiveSockets()
      }
    }

    const unsubCustomEvent = buddiesEngine.onCustomEvent((event) => {
      sharedContactsEngine.handleIncomingCustomEvent(event)
    })

    const unsubSharedStore = useSharedContactsStore.subscribe(
      (state, previous) => {
        if (state.followUpChildSpaces !== previous.followUpChildSpaces) {
          if (isReady() && AppState.currentState === 'active') {
            sharedContactsEngine.startLiveSockets()
          }
        }
        if (
          state.contactAccessDefaults !== previous.contactAccessDefaults ||
          state.buddyContactAccessOverrides !==
            previous.buddyContactAccessOverrides
        ) {
          schedulePolicySync()
        }
      }
    )

    const unsubContacts = useContacts.subscribe((state, previous) => {
      if (state.contacts === previous.contacts) return

      const prevSpaces = new Set(
        previous.contacts
          .map((c) => c.shared?.spaceId)
          .filter((id): id is string => Boolean(id))
      )
      const nextSpaces = new Set(
        state.contacts
          .map((c) => c.shared?.spaceId)
          .filter((id): id is string => Boolean(id))
      )
      const spacesChanged =
        prevSpaces.size !== nextSpaces.size ||
        [...nextSpaces].some((id) => !prevSpaces.has(id))
      if (spacesChanged && isReady() && AppState.currentState === 'active') {
        sharedContactsEngine.startLiveSockets()
      }

      if (sharedContactsEngine.isApplyingRemote()) return

      const prevById = new Map(previous.contacts.map((c) => [c.id, c]))
      for (const next of state.contacts) {
        if (!next.shared?.spaceId) continue
        const prev = prevById.get(next.id)
        if (!prev || prev === next) continue
        if (
          JSON.stringify(
            serializeContactCore(prev, previous.customFieldDefs)
          ) !==
          JSON.stringify(serializeContactCore(next, state.customFieldDefs))
        ) {
          scheduleContactPush(next.id)
        }
      }
    })

    const unsubConversations = useConversations.subscribe((state, previous) => {
      if (state.conversations === previous.conversations) return
      if (sharedContactsEngine.isApplyingRemote()) return

      const sharedContactIds = new Set(
        useContacts
          .getState()
          .contacts.filter((c) => Boolean(c.shared?.spaceId))
          .map((c) => c.id)
      )
      const childSpaces = Object.values(
        useSharedContactsStore.getState().followUpChildSpaces
      )
      const childSpaceByContactId = new Map(
        childSpaces
          .filter(
            (m) =>
              m.completionState !== 'done' && m.completionState !== 'canceled'
          )
          .map((m) => [m.contactId, m])
      )
      const childSpaceByVisitId = new Map(
        childSpaces
          .filter((m) => m.completionState !== 'canceled')
          .map((m) => [m.visitId, m])
      )

      if (sharedContactIds.size === 0 && childSpaces.length === 0) return

      const prevById = new Map(previous.conversations.map((v) => [v.id, v]))
      const nextById = new Map(state.conversations.map((v) => [v.id, v]))

      for (const next of state.conversations) {
        const prev = prevById.get(next.id)
        if (!prev) {
          const activeChild = childSpaceByContactId.get(next.contact.id)
          if (activeChild && activeChild.visitId !== next.id) {
            void sharedContactsEngine
              .handleOwnerFollowUpLogged(next.contact.id, next.id)
              .catch(logError('handleOwnerFollowUpLogged'))
          }
          if (sharedContactIds.has(next.contact.id)) {
            scheduleVisitPush(next.id)
          }
          continue
        }
        if (prev === next) continue
        if (
          JSON.stringify(serializeVisitRecord(prev)) !==
          JSON.stringify(serializeVisitRecord(next))
        ) {
          if (sharedContactIds.has(next.contact.id)) {
            scheduleVisitPush(next.id)
          }
          if (childSpaceByVisitId.has(next.id)) {
            void sharedContactsEngine
              .pushChildFollowUpAnchorChange(next.id)
              .catch(logError('pushChildFollowUpAnchorChange'))
          }
        }
      }

      for (const prev of previous.conversations) {
        if (nextById.has(prev.id)) continue
        if (!sharedContactIds.has(prev.contact.id)) continue
        scheduleVisitDelete(prev.contact.id, prev.id)
      }
    })

    const foreground = addForegroundListener(() => {
      reconcile(true)
    })
    const background = addBackgroundListener(() => {
      sharedContactsEngine.stopLiveSockets()
    })

    void accountSessions.ready().then(() => {
      reconcile(true)
    })
    const unsubAccount = onAccountChange(() => {
      reconcile(true)
    })
    const unsubUpdate = useUpdateRequired.subscribe((state, previous) => {
      if (Boolean(state.required) !== Boolean(previous.required)) {
        reconcile(true)
      }
    })
    const unsubKeyChange = useKeyChangeStatus.subscribe((state, previous) => {
      if (
        isKeyChangeMigrating(state.stage) !==
        isKeyChangeMigrating(previous.stage)
      ) {
        reconcile(true)
      }
    })

    reconcile(true)

    return () => {
      active = false
      unsubCustomEvent()
      unsubSharedStore()
      unsubContacts()
      unsubConversations()
      foreground.remove()
      background.remove()
      unsubAccount()
      unsubUpdate()
      unsubKeyChange()
      for (const timer of contactTimers.values()) clearTimeout(timer)
      for (const timer of visitTimers.values()) clearTimeout(timer)
      for (const timer of deleteTimers.values()) clearTimeout(timer)
      if (policyTimer) clearTimeout(policyTimer)
      contactTimers.clear()
      visitTimers.clear()
      deleteTimers.clear()
      sharedContactsEngine.stopLiveSockets()
      useSharedContactsStore.getState().setRunning(false)
    }
  }, [enabled])

  return null
}
