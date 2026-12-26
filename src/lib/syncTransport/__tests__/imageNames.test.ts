import { describe, expect, it } from 'vitest'
import {
  filenameForContact,
  filenameForProfile,
  markerForContact,
  MARKER_PROFILE,
  parseContactMarker,
  isValidImageFilename,
  filenameForNoteImage,
  noteImageIdFromFilename,
  isCloudSyncPhotoFilename,
} from '@/lib/syncTransport/imageNames'

describe('imageNames', () => {
  describe('parseContactMarker', () => {
    it('round-trips with markerForContact', () => {
      expect(parseContactMarker(markerForContact('abc123'))).toBe('abc123')
    })

    it('returns null for the profile marker', () => {
      expect(parseContactMarker(MARKER_PROFILE)).toBeNull()
    })

    it('returns null for unrelated strings', () => {
      expect(parseContactMarker('file:///documents/contact-abc.jpg')).toBeNull()
      expect(parseContactMarker('')).toBeNull()
      expect(parseContactMarker('icloud://other-abc')).toBeNull()
    })

    it('accepts contact ids that contain hyphens', () => {
      expect(parseContactMarker('icloud://contact-abc-def-123')).toBe(
        'abc-def-123'
      )
    })
  })

  describe('isValidImageFilename', () => {
    it('accepts the filenames produced by filenameForContact / Profile', () => {
      expect(isValidImageFilename(filenameForContact('abc123'))).toBe(true)
      expect(isValidImageFilename(filenameForProfile())).toBe(true)
    })

    it('rejects filenames outside the witness-work-img- namespace', () => {
      expect(isValidImageFilename('witness-work-abc.json')).toBe(false)

      expect(isValidImageFilename('other-img-contact-abc.jpg')).toBe(false)

      expect(isValidImageFilename('witness-work-imgcontact-abc.jpg')).toBe(
        false
      )
    })

    it('rejects wrong extensions', () => {
      expect(isValidImageFilename('witness-work-img-contact-abc.png')).toBe(
        false
      )
      expect(isValidImageFilename('witness-work-img-contact-abc')).toBe(false)
      expect(isValidImageFilename('witness-work-img-contact-abc.jpg.bak')).toBe(
        false
      )
    })

    it('rejects path separators and traversal components (defence-in-depth)', () => {
      expect(
        isValidImageFilename('witness-work-img-contact-../secret.jpg')
      ).toBe(false)
      expect(isValidImageFilename('witness-work-img-contact-a/b.jpg')).toBe(
        false
      )
      expect(isValidImageFilename('witness-work-img-contact-..jpg')).toBe(false)
    })

    it('rejects empty / trivial strings', () => {
      expect(isValidImageFilename('')).toBe(false)
      expect(isValidImageFilename('witness-work-img-.jpg')).toBe(false)
    })
  })

  describe('note photos', () => {
    const id = 'a1b2c3d4-0000-4000-8000-000000000000'

    it('names a photo by its id, in its own namespace', () => {
      expect(filenameForNoteImage(id)).toBe(`witness-work-note-${id}.jpg`)
      expect(noteImageIdFromFilename(filenameForNoteImage(id))).toBe(id)
      expect(isValidImageFilename(filenameForNoteImage(id))).toBe(true)
    })

    it('reads ids only from well-formed note photo names', () => {
      expect(noteImageIdFromFilename(filenameForContact('abcdefgh'))).toBeNull()
      expect(noteImageIdFromFilename('witness-work-note-../x.jpg')).toBeNull()
      expect(noteImageIdFromFilename('witness-work-note-.jpg')).toBeNull()
      expect(isValidImageFilename('witness-work-note-.jpg')).toBe(false)
      expect(isValidImageFilename('witness-work-note-a/b.jpg')).toBe(false)
    })
  })

  it('carries only revisioned avatars and note photos on Cloud Sync', () => {
    expect(isCloudSyncPhotoFilename(filenameForContact('c-1', 'r_1'))).toBe(
      true
    )
    expect(isCloudSyncPhotoFilename(filenameForProfile('r1'))).toBe(true)
    expect(isCloudSyncPhotoFilename(filenameForNoteImage('n1abcdefg'))).toBe(
      true
    )
    expect(isCloudSyncPhotoFilename(filenameForContact('c-1'))).toBe(false)
    expect(isCloudSyncPhotoFilename(filenameForProfile())).toBe(false)
    expect(
      isCloudSyncPhotoFilename('witness-work-img-contact-a/b--r.jpg')
    ).toBe(false)
    expect(isCloudSyncPhotoFilename('witness-work-1.json')).toBe(false)
  })
})
