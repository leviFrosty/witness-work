import { useRef, useState, type ReactNode } from 'react'
import { Keyboard } from 'react-native'
import { randomUUID } from 'expo-crypto'
import Sheet from '@/components/ui/Sheet'
import useTheme from '@/contexts/theme'
import { analytics } from '@/lib/analytics'
import i18n from '@/lib/locales'
import { toast } from '@/stores/toasts'
import useContacts from '@/stores/contactsStore'
import { recordImport } from '@/stores/importSession'
import {
  canImportPhoneContacts,
  usePhoneContactsAvailable,
} from '@/features/contacts/hooks/usePhoneContactsAvailable'
import { contactMatches } from '@/features/contacts/lib/phoneContact'
import PhoneContactReview from './PhoneContactReview'
import {
  PhoneContacts,
  type PhoneContact,
} from '../../../../modules/phone-contacts'

type Props = {
  source: 'onboarding' | 'add_contact'
  children: (pick: () => void) => ReactNode
  onSaved?: () => void
}

export default function PhoneContactImport(props: Props) {
  return usePhoneContactsAvailable() ? <Picker {...props} /> : null
}

function Picker({ source, children, onSaved }: Props) {
  const theme = useTheme()
  const [selection, setSelection] = useState<PhoneContact[]>([])
  const [index, setIndex] = useState(0)
  const [open, setOpen] = useState(false)
  const busy = useRef(false)
  const activeIndex = useRef(0)
  const saved = useRef(0)
  const reopen = useRef(false)
  const event = { source, import_type: 'phone_contacts' }

  const pick = async () => {
    if (busy.current || !PhoneContacts || !canImportPhoneContacts()) return
    busy.current = true
    Keyboard.dismiss()
    analytics.capture('import_type_selected', event)
    try {
      const results = await PhoneContacts.pick()
      if (!results.length || !canImportPhoneContacts()) {
        busy.current = false
        analytics.capture('import_cancelled', { ...event, stage: 'picker' })
        return
      }
      activeIndex.current = 0
      saved.current = 0
      setSelection(results)
      setIndex(0)
      setOpen(true)
      analytics.capture('import_preview_ready', {
        ...event,
        item_count: results.length,
      })
    } catch {
      busy.current = false
      analytics.capture('import_failed', {
        ...event,
        stage: 'picker',
        error_code: 'unavailable',
      })
      toast.error(i18n.t('phoneContacts_failed'))
    }
  }

  const close = (another = false) => {
    if (activeIndex.current < 0) return
    activeIndex.current = -1
    reopen.current = another
    setOpen(false)
    if (saved.current) {
      analytics.capture('import_completed', {
        ...event,
        item_count: saved.current,
        selected_count: selection.length,
      })
    } else {
      analytics.capture('import_cancelled', { ...event, stage: 'review' })
    }
  }

  const advance = (another = false) => {
    if (activeIndex.current !== index) return
    if (index + 1 === selection.length) close(another)
    else {
      activeIndex.current++
      setIndex(index + 1)
    }
  }

  return (
    <>
      {children(() => void pick())}
      <Sheet
        open={open}
        backgroundColor={theme.colors.background}
        onOpenChange={(visible) => {
          if (!visible) close()
        }}
        onClosed={() => {
          busy.current = false
          setSelection([])
          if (saved.current) toast.success(i18n.t('phoneContacts_saved'))
          if (reopen.current) void pick()
          else if (saved.current) onSaved?.()
        }}
      >
        {selection[index] && (
          <PhoneContactReview
            key={index}
            selection={selection[index]}
            index={index}
            total={selection.length}
            close={() => close()}
            skip={() => advance()}
            save={(fields, another, separate, region) => {
              if (
                activeIndex.current !== index ||
                !canImportPhoneContacts() ||
                !fields.name
              )
                return
              const store = useContacts.getState()
              const match = contactMatches(store.contacts, region)(fields)
              if (match === 'exact' || (match && !separate)) return
              const id = randomUUID()
              store.addContact({ ...fields, id, createdAt: new Date() })
              saved.current++
              if (source === 'onboarding')
                recordImport({
                  method: 'phone_contacts',
                  source,
                  kind: 'imported',
                  itemCount: 1,
                })
              advance(another)
            }}
          />
        )}
      </Sheet>
    </>
  )
}
