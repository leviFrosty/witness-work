export const DENIED_FEATURES = [
  'accelerometer',
  'autoplay',
  'bluetooth',
  'camera',
  'clipboard-read',
  'clipboard-write',
  'display-capture',
  'encrypted-media',
  'fullscreen',
  'geolocation',
  'gyroscope',
  'hid',
  'identity-credentials-get',
  'idle-detection',
  'local-fonts',
  'magnetometer',
  'microphone',
  'midi',
  'otp-credentials',
  'payment',
  'picture-in-picture',
  'publickey-credentials-create',
  'publickey-credentials-get',
  'screen-wake-lock',
  'serial',
  'storage-access',
  'usb',
  'web-share',
  'window-management',
  'xr-spatial-tracking',
]

export function collectAppOrigins(frameOrigin, profiles, originKey) {
  const origins = Object.values(profiles)
    .filter((profile) => profile[originKey] === frameOrigin)
    .flatMap((profile) =>
      profile.host === 'localhost'
        ? ['http://localhost:*', 'http://127.0.0.1:*']
        : [`https://${profile.host}`]
    )
  return [...new Set(origins)]
}

export function buildFrameHeaders(contentSecurityPolicy) {
  return {
    'Content-Security-Policy': contentSecurityPolicy,
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': DENIED_FEATURES.map((name) => `${name}=()`).join(
      ', '
    ),
    'Cache-Control': 'public, max-age=0, must-revalidate, no-transform',
  }
}

export function formatFrameHeadersFile(headers) {
  const lines = Object.entries(headers).map(
    ([name, value]) => `  ${name}: ${value}`
  )
  return `/*\n${lines.join('\n')}\n`
}
