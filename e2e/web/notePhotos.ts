import type { Page } from '@playwright/test'
import { readStoreRow } from './fixtures'

export type NoteDocNode = {
  type?: string
  attrs?: Record<string, unknown>
  content?: NoteDocNode[]
}

export const storedVisit = async (page: Page, visitId: string) => {
  const row = (await readStoreRow(
    page,
    'mmkv.default',
    'conversations'
  )) as string
  return JSON.parse(row).state.conversations.find(
    (conversation: { id: string }) => conversation.id === visitId
  )
}

export const imagesIn = (doc: NoteDocNode): Record<string, unknown>[] => {
  const found: Record<string, unknown>[] = []
  const walk = (node: NoteDocNode) => {
    if (node.type === 'image') found.push(node.attrs ?? {})
    node.content?.forEach(walk)
  }
  walk(doc)
  return found
}

export async function openContact(page: Page, name = 'Daniel Okafor') {
  await page.getByRole('button', { name: 'Contacts', exact: true }).click()
  await page.getByText(name).first().click()
  await page
    .getByText('Done', { exact: true })
    .click({ timeout: 8000 })
    .catch(() => undefined)
}

export const shownPhotos = (page: Page) =>
  page.evaluate(
    () =>
      [
        ...document.querySelectorAll<HTMLImageElement>('.note-image img'),
      ].filter((img) => img.complete && img.naturalWidth > 0).length
  )
