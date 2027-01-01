import { Download, RefreshCw } from 'lucide-react'
import { ANDROID_RELEASE } from '@/lib/android-release'
import { entryFor } from '@/lib/help-center/load'
import { DEFAULT_LOCALE, type HelpLocale } from '@/lib/help-center/locales'
import { helpPageUrl } from '@/lib/help-center/paths'
import { androidPath, landingPath } from '@/lib/paths'
import { SITE } from '@/lib/site'
import { content } from '@/server/content'
import { messagesFor } from './i18n'
import { PageMeta } from './page-meta'
import { androidDownloads } from './store'
import { WebAppLink } from './ui'

export function AndroidPage({ locale }: { locale: HelpLocale }) {
  const t = messagesFor(locale)
  const links = androidDownloads(ANDROID_RELEASE)
  const guideId = links.apk ? 'androidDownload' : 'androidWebApp'
  const guide = content().questions.find((q) => q.id === guideId)!
  const entry = entryFor(guide, locale)

  return (
    <main
      data-page='ww'
      className='grid min-h-svh place-items-center px-6 py-12 text-center'
    >
      <PageMeta
        title='WitnessWork · Android'
        description={t.cta.body}
        path={androidPath(locale)}
      />
      {SITE.indexable && <meta name='robots' content='noindex' />}
      <div className='flex w-full max-w-sm flex-col items-center gap-7'>
        <a href={landingPath(locale)} aria-label={t.nav.home}>
          <img
            src='/images/icon.png'
            alt=''
            width={88}
            height={88}
            className='rounded-3xl'
          />
        </a>
        <header className='flex flex-col gap-3'>
          <h1 className='ww-display text-[2.65rem]'>WitnessWork</h1>
          <p className='ww-eyebrow' dir='ltr'>
            Android{links.apk && ` · ${ANDROID_RELEASE.version}`}
          </p>
        </header>
        <div className='flex w-full flex-col gap-3'>
          {links.apk && (
            <a href={links.apk} className='ww-btn ww-btn-lg ww-btn-primary'>
              <Download className='size-5 shrink-0' aria-hidden />
              {t.store.getFor} Android (APK)
            </a>
          )}
          {links.obtainium && (
            <a href={links.obtainium} className='ww-btn ww-btn-lg ww-btn-ghost'>
              <RefreshCw className='size-5' aria-hidden />
              Obtainium
            </a>
          )}
          <WebAppLink
            label={t.web.open}
            size='lg'
            variant={links.apk ? 'ghost' : 'primary'}
          />
        </div>
        <a
          href={helpPageUrl(locale, guide.category, guide.slug)}
          lang={entry.fallback ? DEFAULT_LOCALE : undefined}
          dir='auto'
          className='ww-link grid min-h-12 items-center py-2 text-pretty'
        >
          {entry.question}
        </a>
      </div>
    </main>
  )
}
