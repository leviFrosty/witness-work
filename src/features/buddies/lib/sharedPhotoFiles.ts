import { Platform } from 'react-native'
import * as ImageManipulator from 'expo-image-manipulator'
import {
  ensureNoteImageDirectory,
  markNoteImagesLocal,
  noteImageExists,
  noteImagePath,
} from '@/lib/richText/noteImages'
import { getWebPhotoBlob, putWebPhoto } from '@/lib/files/webPhotoStore'
import type { RichTextImageAttrs } from '@/types/richText'
import { fromB64u, toB64u } from '@/features/buddies/lib/bytes'

const SHARED_SIDE = 1600

const MAX_SHARED_BYTES = 1024 * 1024 - 64
const QUALITIES = [0.75, 0.6, 0.45]

const fileSystem = () => import('expo-file-system')

export const base64ToBytes = (base64: string) =>
  fromB64u(base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''))

export function bytesToBase64(bytes: Uint8Array): string {
  const text = toB64u(bytes).replace(/-/g, '+').replace(/_/g, '/')
  return text + '='.repeat((4 - (text.length % 4)) % 4)
}

export async function readSharedPhoto(
  image: RichTextImageAttrs
): Promise<{ bytes: Uint8Array; width: number; height: number } | null> {
  if (!(await noteImageExists(image.id))) return null
  if (Platform.OS === 'web') return readSharedWebPhoto(image.id)
  const resize =
    Math.max(image.width, image.height) > SHARED_SIDE
      ? image.width >= image.height
        ? { width: SHARED_SIDE }
        : { height: SHARED_SIDE }
      : null
  const { File } = await fileSystem()
  for (const compress of QUALITIES) {
    const result = await ImageManipulator.manipulateAsync(
      noteImagePath(image.id),
      resize ? [{ resize }] : [],
      { compress, format: ImageManipulator.SaveFormat.JPEG, base64: true }
    )
    try {
      const temp = new File(result.uri)
      if (temp.exists) temp.delete()
    } catch {}
    if (!result.base64) return null
    const bytes = base64ToBytes(result.base64)
    if (bytes.length <= MAX_SHARED_BYTES) {
      return { bytes, width: result.width, height: result.height }
    }
  }
  return null
}

async function readSharedWebPhoto(
  id: string
): Promise<{ bytes: Uint8Array; width: number; height: number } | null> {
  const source = await getWebPhotoBlob(id)
  if (!source) return null
  const { renderJpeg } = await import('@/lib/files/webImages')
  for (const quality of QUALITIES) {
    const { blob, width, height } = await renderJpeg(source, {
      maxSide: SHARED_SIDE,
      quality,
    })
    if (blob.size <= MAX_SHARED_BYTES)
      return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height }
  }
  return null
}

export const hasSharedPhoto = (localId: string) => noteImageExists(localId)

export async function saveSharedPhoto(
  localId: string,
  bytes: Uint8Array
): Promise<void> {
  if (Platform.OS === 'web') {
    putWebPhoto(
      localId,
      new Blob([bytes.slice().buffer], { type: 'image/jpeg' })
    )
    markNoteImagesLocal([localId])
    return
  }
  await ensureNoteImageDirectory()
  const { File } = await fileSystem()
  await new File(noteImagePath(localId)).write(bytes)
  markNoteImagesLocal([localId])
}
