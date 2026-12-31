import { useEffect } from 'react'
import {
  avatarDirectory,
  deleteAvatarFile,
  listAvatarFiles,
} from '@/lib/avatarPhotoFiles'
import useContacts from '@/stores/contactsStore'
import { useProfile } from '@/stores/profile'
import { errorTracking } from '@/lib/errorTracking'
import {
  avatarFileContactId,
  isManagedAvatarPath,
  originalSiblingFileName,
} from '@/lib/avatarFilePolicy'
import type { ProfileAvatar } from '@/types/avatar'
import type { Contact } from '@/types/contact'

const pathWithoutQuery = (uri: string) => uri.split('?')[0]

const ownedContacts = (state: {
  contacts: Contact[]
  deletedContacts: Contact[]
}) => [
  ...state.contacts,
  ...state.deletedContacts.filter((contact) => !contact.redacted),
]

const originalPath = (filename: string, avatar: ProfileAvatar) =>
  `${avatarDirectory()}${originalSiblingFileName(filename, avatar.revision)}`

const contactPaths = (contact: Contact) =>
  contact.avatar?.type === 'image'
    ? [
        pathWithoutQuery(contact.avatar.value),
        originalPath(`contact-${contact.id}-avatar.jpg`, contact.avatar),
      ]
    : []

export function useLocalAvatarCleanup(ready: boolean | undefined) {
  useEffect(() => {
    const directory = avatarDirectory()
    if (!ready || !directory) return
    const remove = async (paths: string[]) => {
      for (const path of paths) {
        const current = new Set(
          [
            ...ownedContacts(useContacts.getState()).flatMap(contactPaths),
            useProfile.getState().avatar.value,
            ...(useProfile.getState().avatar.type === 'image'
              ? [
                  originalPath(
                    'profile-avatar.jpg',
                    useProfile.getState().avatar
                  ),
                ]
              : []),
          ].map(pathWithoutQuery)
        )
        if (!isManagedAvatarPath(path, directory) || current.has(path)) continue
        try {
          await deleteAvatarFile(path)
        } catch (error) {
          errorTracking.captureException(error, { localAvatars: 'remove' })
        }
      }
    }
    const scanErasedOwners = async (ids: Set<string>) => {
      if (ids.size === 0) return
      try {
        const files = await listAvatarFiles()
        await remove(
          files
            .filter((file) => {
              const owner = avatarFileContactId(file)
              return !!owner && ids.has(owner)
            })
            .map((file) => `${directory}${file}`)
        )
      } catch (error) {
        errorTracking.captureException(error, { localAvatars: 'scan' })
      }
    }
    const contacts = useContacts.subscribe((state, previous) => {
      if (
        state.contacts === previous.contacts &&
        state.deletedContacts === previous.deletedContacts
      )
        return
      const before = ownedContacts(previous)
      const after = ownedContacts(state)
      const afterById = new Map<string, Set<string>>()
      for (const next of after) {
        const avatarPath = pathWithoutQuery(next.avatar?.value ?? '')
        let paths = afterById.get(next.id)
        if (!paths) {
          paths = new Set()
          afterById.set(next.id, paths)
        }
        paths.add(avatarPath)
      }
      const removed: Contact[] = []
      const erasedIds = new Set<string>()
      for (const contact of before) {
        const nextPaths = afterById.get(contact.id)
        if (!nextPaths) {
          removed.push(contact)
          erasedIds.add(contact.id)
          continue
        }
        if (!nextPaths.has(pathWithoutQuery(contact.avatar?.value ?? ''))) {
          removed.push(contact)
        }
      }
      if (removed.length > 0) void remove(removed.flatMap(contactPaths))
      if (erasedIds.size > 0) void scanErasedOwners(erasedIds)
    })
    const profile = useProfile.subscribe((state, previous) => {
      if (
        previous.avatar.type !== 'image' ||
        pathWithoutQuery(previous.avatar.value) ===
          pathWithoutQuery(state.avatar.value)
      )
        return
      void remove([
        pathWithoutQuery(previous.avatar.value),
        originalPath('profile-avatar.jpg', previous.avatar),
      ])
    })

    const current = useContacts.getState()
    const activeIds = new Set(current.contacts.map((contact) => contact.id))
    void scanErasedOwners(
      new Set(
        current.deletedContacts
          .filter((contact) => contact.redacted && !activeIds.has(contact.id))
          .map((contact) => contact.id)
      )
    )
    return () => {
      contacts()
      profile()
    }
  }, [ready])
}
