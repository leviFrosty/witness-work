import { Directory, File, Paths } from 'expo-file-system'
import { randomUUID } from 'expo-crypto'
import type { ImagePickerAsset } from 'expo-image-picker'
import { Asset } from 'expo-media-library'
import { fileExtension } from '@/lib/files/fileNames'

const MIME_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  heic: 'image/heic',
  heif: 'image/heif',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
}

function pickerExif(
  properties: Record<string, unknown>
): Record<string, unknown> {
  const group = (key: string) =>
    (properties[key] ?? {}) as Record<string, unknown>
  const exif: Record<string, unknown> = { ...group('{TIFF}') }
  Object.assign(exif, group('{Exif}'))
  for (const [key, value] of Object.entries(group('{GPS}')))
    exif[`GPS${key}`] = value
  return exif
}

function photoExtension(uri: string): string {
  const path = uri.split(/[?#]/, 1)[0]
  const basename = path.slice(path.lastIndexOf('/') + 1)
  return fileExtension(basename) || 'jpg'
}

export async function copyLibraryPhoto(
  id: string,
  options: { exif: boolean }
): Promise<ImagePickerAsset> {
  const asset = new Asset(id)
  const info = await asset.getInfo()
  const extension = photoExtension(info.uri)
  const pickedDir = new Directory(Paths.cache, 'ImagePicker')
  pickedDir.create({ intermediates: true, idempotent: true })
  const destination = new File(pickedDir, `${randomUUID()}.${extension}`)
  await new File(info.uri).copy(destination)
  return {
    uri: destination.uri,
    assetId: info.id,
    width: info.width,
    height: info.height,
    type: 'image',
    fileName: info.filename,
    fileSize: destination.exists ? destination.size : undefined,
    mimeType: MIME_TYPES[extension],
    exif: options.exif ? pickerExif(await asset.getExif()) : null,
  }
}
