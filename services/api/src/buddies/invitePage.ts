import type { AppContext } from '../types'
import {
  FRAGMENT_LINKS_SCRIPT,
  LEGACY_LINK_ORIGIN,
  apexAssetOrigin,
  imageSources,
  isApexLinkHost,
  pageOrigin,
  scriptSource,
  webAppOrigin,
} from '../linkHosts'
import { linkPageCsp, renderLinkCardPage } from '../linkPage'

/**
 * `GET /buddies/invite` — no-app fallback for Buddy invite links
 * (`https://witnesswork.app/buddies/invite#1<secret>`, and older builds'
 * `https://ww-proxy.leviwilkerson.com/b#1<secret>`). Every host serves it
 * (docs/link-pages.md); the short `/b` is on the old host only.
 *
 * The secret lives in the fragment, which browsers never send to a server.
 * This handler reads nothing from the request but its host, and the page is
 * generic (no names, no ids). Its one inline script copies the invite link to
 * the clipboard on tap (always the old host's `/b#…`, the one form every
 * build's paste field reads) and builds "Continue on the web" (and, on the apex,
 * "Open in WitnessWork") from the fragment; the CSP (`connect-src` falls back
 * to `'none'`) keeps the page from sending anything anywhere.
 */

const OG_TITLE = 'A WitnessWork buddy invite'
const OG_DESCRIPTION =
  'Open this invite in WitnessWork, the service time and contact management app for Jehovah’s Witnesses.'

const INVITE_PATH = '/buddies/invite'
const SHORT_INVITE_PATH = '/b'

/**
 * On the apex, "Open in WitnessWork" goes to the old host's `/b`, which every
 * build claims and parses: a tap on a link to another domain opens the app.
 */
const OPEN_APP_BASE = `${LEGACY_LINK_ORIGIN}${SHORT_INVITE_PATH}`

const COPY_SCRIPT = `
(function () {
  var button = document.getElementById('copy');
  var status = document.getElementById('copy-status');
  function show(message) { status.textContent = message; }
  var fragment = location.hash.slice(1);
  var link = /^[A-Za-z0-9_-]+$/.test(fragment)
    ? '${OPEN_APP_BASE}#' + fragment
    : location.href;
  function fallback() {
    var field = document.createElement('textarea');
    field.value = link;
    field.setAttribute('readonly', '');
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.appendChild(field);
    field.select();
    var copied = false;
    try { copied = document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(field);
    show(copied ? 'Invite link copied.' : 'Copy the link from the address bar instead.');
  }
  button.hidden = false;
  button.addEventListener('click', function () {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).then(function () {
        show('Invite link copied.');
      }, fallback);
    } else {
      fallback();
    }
  });
})();
`

const PAGE_SCRIPT = COPY_SCRIPT + FRAGMENT_LINKS_SCRIPT

const renderPage = (
  path: typeof INVITE_PATH | typeof SHORT_INVITE_PATH,
  origin: string,
  apex: boolean,
  assets: string | undefined,
  web: string | undefined
): string =>
  renderLinkCardPage({
    lang: 'en',
    path,
    origin,
    assets,
    title: OG_TITLE,
    heading: 'Open this invite in WitnessWork',
    description: OG_DESCRIPTION,
    imageAlt: 'WitnessWork app icon',
    iconAlt: 'WitnessWork',
    instructions:
      'Install WitnessWork from the App Store or Google Play. After installing, tap the invite link again to open it in the app.',
    appStoreLabel: 'Get it on the App Store',
    googlePlayLabel: 'Get it on Google Play',
    extraStyles: `
    .stores { margin-bottom: 1.25rem; }
    .btn.secondary { background: #F0F0F0; color: #003D46; margin-top: 0.75rem; }
    .status { min-height: 1.25rem; margin: 0.75rem 0 0; font-size: 0.85rem; }`,
    afterStores: `${apex ? `
    <div><a id="open-app" class="btn secondary" data-base="${OPEN_APP_BASE}" hidden>Open in WitnessWork</a></div>` : ''}${web ? `
    <div><a id="continue-web" class="btn secondary" data-base="${web}${INVITE_PATH}" hidden>Continue on the web</a></div>` : ''}
    <div><button id="copy" class="btn secondary" type="button" hidden>Copy invite link</button></div>
    <p id="copy-status" class="status" role="status"></p>
    <p>Already have the app? Copy the invite link and paste it in WitnessWork.</p>`,
    script: PAGE_SCRIPT,
  })

export const handleBuddyInvitePage = async (
  context: AppContext
): Promise<Response> => {
  const policy = linkPageCsp(
    imageSources(context.req.url),
    await scriptSource(PAGE_SCRIPT)
  )
  const path =
    context.req.path === SHORT_INVITE_PATH ? SHORT_INVITE_PATH : INVITE_PATH
  const page = renderPage(
    path,
    pageOrigin(context.req.url),
    isApexLinkHost(context.req.url),
    apexAssetOrigin(context.req.url),
    webAppOrigin(context.env)
  )
  return context.html(page, 200, {
    'Cache-Control': 'public, max-age=3600',
    'Content-Security-Policy': policy,
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
  })
}
