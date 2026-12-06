import { Platform } from 'react-native'
import * as FileSystem from 'expo-file-system/legacy'
import * as ImageManipulator from 'expo-image-manipulator'
import { Asset } from 'expo-asset'
import type { EditorFonts } from '@/components/richText/editor/editorProtocol'
import { getWebPhotoBlob } from '@/lib/files/webPhotoStore'
import { noteImagePath } from '@/lib/richText/noteImages'

const IMAGE_SIDE = 1200

async function inlineImage(id: string): Promise<string> {
  if (Platform.OS === 'web') {
    const { blobToDataUrl, renderJpeg } = await import('@/lib/files/webImages')
    const source = await getWebPhotoBlob(id)
    if (!source) throw new Error('This browser does not hold the photo')
    const { blob } = await renderJpeg(source, {
      maxSide: IMAGE_SIDE,
      quality: 0.7,
    })
    return blobToDataUrl(blob)
  }
  const scaled = await ImageManipulator.manipulateAsync(
    noteImagePath(id),
    [{ resize: { width: IMAGE_SIDE } }],
    {
      compress: 0.7,
      format: ImageManipulator.SaveFormat.JPEG,
      base64: true,
    }
  )
  void FileSystem.deleteAsync(scaled.uri, { idempotent: true })
  return `data:image/jpeg;base64,${scaled.base64}`
}

export async function editorImageSource(id: string): Promise<string> {
  try {
    return await inlineImage(id)
  } catch {
    return ''
  }
}

export async function editorImageSources(
  ids: string[]
): Promise<Record<string, string>> {
  const entries = await Promise.all(
    ids.map(async (id) => [id, await editorImageSource(id)] as const)
  )
  return Object.fromEntries(entries.filter(([, src]) => src))
}

let fonts: Promise<EditorFonts> | undefined

export function editorFonts(): Promise<EditorFonts> {
  if (__DEV__) return Promise.resolve({})
  fonts ??= Promise.all(
    [
      require('@expo-google-fonts/inter/Inter_400Regular.ttf'),
      require('@expo-google-fonts/inter/Inter_700Bold.ttf'),
      require('@/assets/fonts/Inter_400Regular_Italic.ttf'),
      require('@/assets/fonts/Inter_700Bold_Italic.ttf'),
    ].map(async (module: number) => {
      const asset = Asset.fromModule(module)
      await asset.downloadAsync()
      return asset.localUri ?? undefined
    })
  )
    .then(([regular, bold, italic, boldItalic]) => ({
      regular,
      bold,
      italic,
      boldItalic,
    }))
    .catch(() => {
      fonts = undefined
      return {}
    })
  return fonts
}
