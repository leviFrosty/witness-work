import type { AppContext } from '../types'
import {
  contactLinkDirection,
  contactLinkTranslations,
  resolveContactLinkLocale,
  type ContactLinkLocale,
} from '../contactLinkLocales'
import {
  FRAGMENT_LINKS_SCRIPT,
  LEGACY_LINK_ORIGIN,
  apexAssetOrigin,
  imageSources,
  isApexLinkHost,
  pageOrigin,
  scriptSource,
} from '../linkHosts'
import { escapeHtml, linkPageCsp, renderLinkCardPage } from '../linkPage'
import { handoffPageTranslations } from './handoffPageLocales'

/**
 * `GET /accounts/handoff` (and the short `/h`): the page a phone's camera
 * opens for a Set Up Another Device QR code
 * (`https://witnesswork.app/accounts/handoff#1<channel, key, secret>`, and
 * older builds' `https://ww-proxy.leviwilkerson.com/h#1…`) when WitnessWork
 * doesn't catch the link. It says to install or open the app on the new
 * phone and scan the code from inside it.
 *
 * The handoff secret lives in the fragment, which browsers never send. The
 * page reads nothing from the request but its host and the language
 * (`?lang=` or `Accept-Language`, as on `/contacts`), and its CSP lets it
 * load nothing but its icon (from the API host on the apex), so it can't send the fragment anywhere. It
 * runs no script, except on the apex: there one builds "Open app" to the old
 * host's `/h#…`, which every build claims and parses (a tap on a link to
 * another domain opens the app).
 */

const OPEN_APP_BASE = `${LEGACY_LINK_ORIGIN}/h`

const HANDOFF_PATH = '/accounts/handoff'
const SHORT_HANDOFF_PATH = '/h'

const renderPage = (
  locale: ContactLinkLocale,
  path: typeof HANDOFF_PATH | typeof SHORT_HANDOFF_PATH,
  origin: string,
  apex: boolean,
  assets: string | undefined
): string => {
  const messages = handoffPageTranslations[locale]
  return renderLinkCardPage({
    lang: locale,
    dir: contactLinkDirection(locale),
    path,
    origin,
    assets,
    title: messages.title,
    description: messages.description,
    imageAlt: messages.imageAlt,
    instructions: messages.instructions,
    appStoreLabel: messages.appStore,
    googlePlayLabel: messages.googlePlay,
    extraStyles: apex
      ? `
    .btn.secondary { background: #F0F0F0; color: #003D46; margin-top: 1.25rem; }`
      : undefined,
    afterStores: apex
      ? `
    <a id="open-app" class="btn secondary" data-base="${OPEN_APP_BASE}" hidden>${escapeHtml(contactLinkTranslations[locale].openApp)}</a>`
      : undefined,
    script: apex ? FRAGMENT_LINKS_SCRIPT : undefined,
  })
}

export const handleHandoffPage = async (
  context: AppContext
): Promise<Response> => {
  const locale = resolveContactLinkLocale(
    context.req.query('lang'),
    context.req.header('Accept-Language')
  )
  const path =
    context.req.path === SHORT_HANDOFF_PATH ? SHORT_HANDOFF_PATH : HANDOFF_PATH
  const apex = isApexLinkHost(context.req.url)
  const page = renderPage(
    locale,
    path,
    pageOrigin(context.req.url),
    apex,
    apexAssetOrigin(context.req.url)
  )
  const script = apex ? await scriptSource(FRAGMENT_LINKS_SCRIPT) : undefined
  return context.html(page, 200, {
    'Cache-Control': 'public, max-age=3600',
    'Content-Language': locale,
    Vary: 'Accept-Language',
    'Content-Security-Policy': linkPageCsp(
      imageSources(context.req.url),
      script
    ),
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
  }) as Response
}
