import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import {
  APP_LINK_HOST,
  BETA_APP_LINK_HOST,
  LEGACY_APP_LINK_HOST,
} from '@/constants/appLinks'
import { CREATE_LINKS_ON_NEW_HOST } from '@/constants/appLinkSwitch'
import { concatBytes, fromB64u, toB64u } from '@/lib/bytes'
import {
  APPROVAL_BETA_ORIGINS,
  APPROVAL_PRODUCTION_ORIGINS,
  buildApprovalLink,
  createApprovalOffer,
  parseApprovalLink,
} from '@/lib/serverAccount/approval'
import {
  buildHandoffLink,
  createHandoffOffer,
  parseHandoffLink,
} from '@/lib/serverAccount/handoff'
import {
  buildInviteLink,
  isInviteLink,
  parseInviteSecret,
} from '@/features/buddies/lib/inviteLink'
import {
  GUEST_LINK_ORIGINS,
  GUEST_LINK_PATH,
  GUEST_LINK_VERSION,
  guestLinkFragment,
  guestLinkUrl,
  parseGuestLinkFragment,
  parseGuestLinkUrl,
} from '@/lib/sharedSpaces/scopes'

const require = createRequire(import.meta.url)
type GenMatrix = (
  value: string,
  errorCorrectionLevel: 'L' | 'M' | 'Q' | 'H'
) => number[][]
const genMatrixModule = require('react-native-qrcode-svg/src/genMatrix.js') as
  | GenMatrix
  | { default: GenMatrix }
const genMatrix: GenMatrix =
  typeof genMatrixModule === 'function'
    ? genMatrixModule
    : genMatrixModule.default

const OPAQUE_CT_BYTES = 1_088
const OPAQUE_PK_BYTES = 1_184
const QR_V40_BYTE_CAP_M = 2_331
const QR_V40_BYTE_CAP_H = 1_273

const deterministicBytes = (length: number) =>
  Uint8Array.from({ length }, (_, index) => (index * 37 + 11) & 0xff || 1)

describe('QR and link transport wire budgets', () => {
  it('enforces exact 86-char offer body in handoff links across shipped variants and rejects 1088 B / 1184 B probes', () => {
    expect(CREATE_LINKS_ON_NEW_HOST).toBe(false)

    const { offer } = createHandoffOffer(deterministicBytes)
    const shippedProdLink = buildHandoffLink(offer)
    const [shippedBase, fragment] = shippedProdLink.split('#')
    const shippedProdPrefix = `${shippedBase}#1`
    expect(shippedBase).toBe(`https://${LEGACY_APP_LINK_HOST}/h`)
    expect(fragment).toHaveLength(1 + 86)
    expect(shippedProdLink).toHaveLength(124)
    expect(parseHandoffLink(shippedProdLink)).toEqual({ ok: true, offer })
    expect(genMatrix(shippedProdLink, 'M')).toHaveLength(49)

    const betaLink = `https://${BETA_APP_LINK_HOST}/accounts/handoff#${fragment}`
    expect(betaLink).toHaveLength(133)
    expect(parseHandoffLink(betaLink)).toEqual({ ok: true, offer })
    expect(genMatrix(betaLink, 'M')).toHaveLength(49)

    const apexPrefix = `https://${APP_LINK_HOST}/accounts/handoff#1`
    const apexLink = `${apexPrefix}${fragment.slice(1)}`
    expect(apexLink).toHaveLength(128)
    expect(parseHandoffLink(apexLink)).toEqual({ ok: true, offer })
    expect(genMatrix(apexLink, 'M')).toHaveLength(49)

    expect(parseHandoffLink(`${shippedProdLink}A`)).toEqual({
      ok: false,
      problem: 'damaged',
    })

    for (const [
      opaqueBytes,
      expectedShippedLen,
      expectedApexLen,
      expectedGrid,
    ] of [
      [OPAQUE_CT_BYTES, 1_532, 1_536, 145],
      [OPAQUE_PK_BYTES, 1_660, 1_664, 153],
    ] as const) {
      const opaqueB64 = toB64u(deterministicBytes(opaqueBytes))
      expect(() => buildHandoffLink({ ...offer, offerPub: opaqueB64 })).toThrow(
        'Malformed handoff offer'
      )
      const opaqueOfferBytes = concatBytes(
        fromB64u(offer.channelId),
        deterministicBytes(opaqueBytes),
        offer.secret
      )
      const opaqueBody = toB64u(opaqueOfferBytes)
      const shippedProbeUrl = `${shippedProdPrefix}${opaqueBody}`
      const apexProbeUrl = `${apexPrefix}${opaqueBody}`
      expect(opaqueOfferBytes).toHaveLength(16 + opaqueBytes + 16)
      expect(shippedProbeUrl).toHaveLength(expectedShippedLen)
      expect(apexProbeUrl).toHaveLength(expectedApexLen)
      expect(parseHandoffLink(shippedProbeUrl)).toEqual({
        ok: false,
        problem: 'damaged',
      })
      expect(parseHandoffLink(apexProbeUrl)).toEqual({
        ok: false,
        problem: 'damaged',
      })
      expect(genMatrix(shippedProbeUrl, 'M')).toHaveLength(expectedGrid)
      expect(genMatrix(apexProbeUrl, 'M')).toHaveLength(expectedGrid)
    }
  })

  it('enforces exact 86-char offer body in web approval links and rejects 1088 B / 1184 B probes', () => {
    const { offer } = createApprovalOffer(deterministicBytes)
    const prodOrigin = APPROVAL_PRODUCTION_ORIGINS[0]
    const betaOrigin = APPROVAL_BETA_ORIGINS[0]
    const prodLink = buildApprovalLink(offer, prodOrigin)
    const betaLink = buildApprovalLink(offer, betaOrigin)
    const [, fragment] = prodLink.split('#')
    expect(fragment).toHaveLength(1 + 86)
    expect(prodLink).toHaveLength(123)
    expect(betaLink).toHaveLength(128)
    expect(parseApprovalLink(prodLink, APPROVAL_PRODUCTION_ORIGINS)).toEqual({
      ok: true,
      offer,
    })
    expect(parseApprovalLink(betaLink, APPROVAL_BETA_ORIGINS)).toEqual({
      ok: true,
      offer,
    })
    expect(genMatrix(prodLink, 'M')).toHaveLength(49)
    expect(genMatrix(betaLink, 'M')).toHaveLength(49)

    expect(
      parseApprovalLink(`${prodLink}A`, APPROVAL_PRODUCTION_ORIGINS)
    ).toEqual({ ok: false, problem: 'damaged' })

    for (const [opaqueBytes, expectedLen, expectedGrid] of [
      [OPAQUE_CT_BYTES, 1_531, 145],
      [OPAQUE_PK_BYTES, 1_659, 153],
    ] as const) {
      const opaqueB64 = toB64u(deterministicBytes(opaqueBytes))
      expect(() =>
        buildApprovalLink({ ...offer, browserPub: opaqueB64 }, prodOrigin)
      ).toThrow('Malformed approval offer')
      const opaqueOfferBytes = concatBytes(
        fromB64u(offer.channelId),
        deterministicBytes(opaqueBytes),
        offer.secret
      )
      const opaqueLink = `${prodOrigin}/approve#1${toB64u(opaqueOfferBytes)}`
      expect(opaqueLink).toHaveLength(expectedLen)
      expect(
        parseApprovalLink(opaqueLink, APPROVAL_PRODUCTION_ORIGINS)
      ).toEqual({ ok: false, problem: 'damaged' })
      expect(genMatrix(opaqueLink, 'M')).toHaveLength(expectedGrid)
    }
  })

  it('enforces exact 16-byte buddy invite link secret across shipped variants and ecl=H QR capacity', () => {
    const secret = deterministicBytes(16)
    const shippedProdLink = buildInviteLink(secret)
    const [shippedBase, fragment] = shippedProdLink.split('#')
    const shippedProdPrefix = `${shippedBase}#1`
    expect(shippedBase).toBe(`https://${LEGACY_APP_LINK_HOST}/b`)
    expect(fragment).toHaveLength(1 + 22)
    expect(shippedProdLink).toHaveLength(60)
    expect(isInviteLink(shippedProdLink)).toBe(true)
    expect(parseInviteSecret(shippedProdLink)).toEqual(secret)
    expect(genMatrix(shippedProdLink, 'H')).toHaveLength(45)

    const betaLink = `https://${BETA_APP_LINK_HOST}/buddies/invite#${fragment}`
    expect(betaLink).toHaveLength(67)
    expect(isInviteLink(betaLink)).toBe(true)
    expect(parseInviteSecret(betaLink)).toEqual(secret)
    expect(genMatrix(betaLink, 'H')).toHaveLength(49)

    const apexPrefix = `https://${APP_LINK_HOST}/buddies/invite#1`
    const apexLink = `${apexPrefix}${fragment.slice(1)}`
    expect(apexLink).toHaveLength(62)
    expect(isInviteLink(apexLink)).toBe(true)
    expect(parseInviteSecret(apexLink)).toEqual(secret)
    expect(genMatrix(apexLink, 'H')).toHaveLength(45)

    expect(() => buildInviteLink(deterministicBytes(17))).toThrow(
      'Invite secret must be 16 bytes'
    )
    expect(isInviteLink(`${shippedProdLink}A`)).toBe(false)
    expect(parseInviteSecret(`${shippedProdLink}A`)).toBeNull()

    expect(genMatrix('a'.repeat(QR_V40_BYTE_CAP_H), 'H')).toHaveLength(177)
    expect(() => genMatrix('a'.repeat(QR_V40_BYTE_CAP_H + 1), 'H')).toThrow(
      'too big'
    )

    for (const [opaqueBytes, expectedShippedLen, expectedApexLen] of [
      [OPAQUE_CT_BYTES, 38 + 1_451, 40 + 1_451],
      [OPAQUE_PK_BYTES, 38 + 1_579, 40 + 1_579],
    ] as const) {
      const encoded = toB64u(deterministicBytes(opaqueBytes))
      const shippedProbeUrl = `${shippedProdPrefix}${encoded}`
      const apexProbeUrl = `${apexPrefix}${encoded}`
      expect(shippedProbeUrl).toHaveLength(expectedShippedLen)
      expect(apexProbeUrl).toHaveLength(expectedApexLen)
      expect(isInviteLink(shippedProbeUrl)).toBe(false)
      expect(isInviteLink(apexProbeUrl)).toBe(false)
      expect(() => genMatrix(shippedProbeUrl, 'H')).toThrow('too big')
      expect(() => genMatrix(apexProbeUrl, 'H')).toThrow('too big')
    }
  })

  it('enforces exact 32-byte guest link secret and measures genMatrix on both 1088 B and 1184 B guest URLs', () => {
    const guestLink = {
      spaceId: toB64u(deterministicBytes(16)),
      linkId: toB64u(deterministicBytes(16)),
      linkSecret: deterministicBytes(32),
    }
    const prodUrl = guestLinkUrl('production', guestLink)
    const betaUrl = guestLinkUrl('beta', guestLink)
    expect(guestLinkFragment(guestLink)).toHaveLength(92)
    expect(prodUrl).toHaveLength(138)
    expect(betaUrl).toHaveLength(143)
    expect(parseGuestLinkUrl(prodUrl)).toEqual({
      ...guestLink,
      variant: 'production',
    })
    expect(parseGuestLinkUrl(betaUrl)).toEqual({
      ...guestLink,
      variant: 'beta',
    })
    expect(genMatrix(prodUrl, 'M')).toHaveLength(49)
    expect(genMatrix(betaUrl, 'M')).toHaveLength(49)

    expect(() =>
      guestLinkUrl('production', {
        ...guestLink,
        linkSecret: deterministicBytes(33),
      })
    ).toThrow('Link secret must be 32 bytes')
    expect(
      parseGuestLinkFragment(`${guestLinkFragment(guestLink)}A`)
    ).toBeNull()

    for (const [opaqueBytes, expectedLen, expectedGrid] of [
      [OPAQUE_CT_BYTES, 1_546, 149],
      [OPAQUE_PK_BYTES, 1_674, 153],
    ] as const) {
      const opaqueUrl = `${GUEST_LINK_ORIGINS.production}${GUEST_LINK_PATH}#${GUEST_LINK_VERSION}.${guestLink.spaceId}.${guestLink.linkId}.${toB64u(deterministicBytes(opaqueBytes))}`
      expect(opaqueUrl).toHaveLength(expectedLen)
      expect(parseGuestLinkUrl(opaqueUrl)).toBeNull()
      expect(genMatrix(opaqueUrl, 'M')).toHaveLength(expectedGrid)
    }

    expect(genMatrix('a'.repeat(QR_V40_BYTE_CAP_M), 'M')).toHaveLength(177)
    expect(() => genMatrix('a'.repeat(QR_V40_BYTE_CAP_M + 1), 'M')).toThrow(
      'too big'
    )
    const combinedProbe = toB64u(
      deterministicBytes(OPAQUE_CT_BYTES + OPAQUE_PK_BYTES)
    )
    expect(combinedProbe).toHaveLength(3_030)
    expect(() => genMatrix(combinedProbe, 'M')).toThrow('too big')
  })
})
