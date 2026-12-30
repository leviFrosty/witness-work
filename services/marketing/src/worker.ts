import { googlePlayUrl } from './components/landing/store.ts'
import { DEFAULT_LOCALE, isHelpLocale } from './lib/help-center/locales.ts'
import { helpPageUrl } from './lib/help-center/paths.ts'

type EdgeRequest = Request & { cf?: { country?: string | null } }
type Env = { ASSETS: { fetch(request: Request): Promise<Response> } }

export function androidRedirect(url: URL, country?: string | null) {
  if (url.pathname !== '/get/android' && url.pathname !== '/get/android/') {
    return
  }

  const lang = url.searchParams.get('lang')
  const locale = lang && isHelpLocale(lang) ? lang : DEFAULT_LOCALE
  // Our Play listing is unavailable in the US. The web app also works when
  // Cloudflare has no country data (XX) or the visitor uses Tor (T1).
  const useWeb = !country || ['US', 'XX', 'T1'].includes(country)
  const location = useWeb
    ? helpPageUrl(locale, 'general', 'android-web-app')
    : googlePlayUrl(locale)

  return new Response(null, {
    status: 302,
    headers: { Location: location, 'Cache-Control': 'no-store' },
  })
}

export default {
  fetch(request: EdgeRequest, env: Env) {
    return (
      androidRedirect(new URL(request.url), request.cf?.country) ??
      env.ASSETS.fetch(request)
    )
  },
}
