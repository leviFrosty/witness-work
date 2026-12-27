export const APP_STORE_URL = 'https://apps.apple.com/us/app/jw-time/id6469723047'
export const GOOGLE_PLAY_URL =
  'https://play.google.com/store/apps/details?id=com.leviwilkerson.jwtime'
export const OG_IMAGE_PATH = '/assets/og-image.png'
export const ICON_PATH = '/assets/apple-touch-icon.png'

export const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

export const linkPageCsp = (images: string, script?: string): string =>
  [
    "default-src 'none'",
    `img-src ${images}`,
    "style-src 'unsafe-inline'",
    ...(script ? [`script-src ${script}`] : []),
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ')

export interface LinkCardPageOptions {
  lang: string
  dir?: 'rtl' | 'ltr'
  path: string
  origin: string
  assets?: string
  title: string
  heading?: string
  description: string
  imageAlt: string
  iconAlt?: string
  instructions: string
  appStoreLabel: string
  googlePlayLabel: string
  extraStyles?: string
  afterStores?: string
  script?: string
}

export const renderLinkCardPage = (options: LinkCardPageOptions): string => {
  const title = escapeHtml(options.title)
  const heading = escapeHtml(options.heading ?? options.title)
  const description = escapeHtml(options.description)
  const imageAlt = escapeHtml(options.imageAlt)
  const iconAlt = escapeHtml(options.iconAlt ?? options.imageAlt)
  const dirAttr = options.dir === 'rtl' ? ' dir="rtl"' : ''
  const assetPrefix = options.assets ?? ''
  return `<!doctype html>
<html lang="${options.lang}"${dirAttr}>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="referrer" content="no-referrer">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <meta name="theme-color" content="#4BD27C">

  <meta property="og:type" content="website">
  <meta property="og:site_name" content="WitnessWork">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="${options.origin}${options.path}">
  <meta property="og:image" content="${options.assets ?? options.origin}${OG_IMAGE_PATH}">
  <meta property="og:image:alt" content="${imageAlt}">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="${title}">
  <meta name="twitter:description" content="${description}">

  <link rel="apple-touch-icon" href="${assetPrefix}${ICON_PATH}">
  <style>
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      background: #4BD27C;
      color: #373737;
      margin: 0;
      padding: 2rem;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
    }
    .card {
      background: #FFFFFF;
      border: 1px solid #dbdbdb;
      border-radius: 20px;
      padding: 2rem 1.75rem;
      max-width: 24rem;
      width: 100%;
      text-align: center;
      box-shadow: 0 10px 30px rgba(0, 61, 70, 0.15);
    }
    .icon { width: 88px; height: 88px; margin: 0 auto 1.25rem; display: block; }
    h1 { margin: 0 0 0.5rem; font-size: 1.35rem; color: #003D46; }
    p { margin: 0 0 1.25rem; line-height: 1.45; font-size: 0.95rem; }
    .btn {
      display: inline-block;
      border: 0;
      background: #08cc50;
      color: #FFFFFF;
      text-decoration: none;
      padding: 0.85rem 1.75rem;
      border-radius: 999px;
      font: inherit;
      font-weight: 600;
      font-size: 1rem;
      cursor: pointer;
    }
    .stores { display: flex; flex-direction: column; align-items: center; gap: 0.75rem; }
    .stores .btn { width: 100%; max-width: 16rem; }${options.extraStyles ?? ''}
  </style>
</head>
<body>
  <main class="card">
    <img class="icon" src="${assetPrefix}${ICON_PATH}" alt="${iconAlt}" width="88" height="88">
    <h1>${heading}</h1>
    <p>${escapeHtml(options.instructions)}</p>
    <div class="stores">
      <a class="btn" href="${APP_STORE_URL}">${escapeHtml(options.appStoreLabel)}</a>
      <a class="btn" href="${GOOGLE_PLAY_URL}">${escapeHtml(options.googlePlayLabel)}</a>
    </div>${options.afterStores ?? ''}
  </main>${options.script ? `
  <script>${options.script}</script>` : ''}
</body>
</html>`
}
