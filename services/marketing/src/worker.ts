import { googlePlayUrl } from './components/landing/store.ts'
import { ANDROID_RELEASE } from './lib/android-release.ts'
import { androidPath } from './lib/paths.ts'
import { DEFAULT_LOCALE, isHelpLocale } from './lib/help-center/locales.ts'
import { helpPageUrl } from './lib/help-center/paths.ts'

type EdgeRequest = Request & { cf?: { country?: string | null } }
type Env = { ASSETS: { fetch(request: Request): Promise<Response> } }

export function androidResponse(
  url: URL,
  country?: string | null,
  release = ANDROID_RELEASE
) {
  if (url.pathname === '/get/android/version.json') {
    return Response.json(release, { headers: { 'Cache-Control': 'no-store' } })
  }
  if (url.pathname !== '/get/android' && url.pathname !== '/get/android/') {
    return
  }

  const lang = url.searchParams.get('lang')
  const locale = lang && isHelpLocale(lang) ? lang : DEFAULT_LOCALE

  const direct = url.searchParams.get('source') === 'direct'
  const usePlay = country && !['US', 'XX', 'T1'].includes(country)
  let location = androidPath(locale)
  if (!direct && usePlay) location = googlePlayUrl(locale)
  else if (!direct && !release.version)
    location = helpPageUrl(locale, 'general', 'android-web-app')

  return new Response(null, {
    status: 302,
    headers: { Location: location, 'Cache-Control': 'no-store' },
  })
}

export default {
  fetch(request: EdgeRequest, env: Env) {
    return (
      androidResponse(new URL(request.url), request.cf?.country) ??
      env.ASSETS.fetch(request)
    )
  },
}
