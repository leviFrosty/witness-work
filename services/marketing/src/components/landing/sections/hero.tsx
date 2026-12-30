import { ArrowUpRight, CalendarDays, Clock3 } from 'lucide-react'
import { Phone } from '../devices'
import type { LandingLocale, LandingMessages } from '../i18n'
import { Field, Stars, StoreBadges, WebAppLink } from '../ui'

export function Hero({
  locale,
  t,
}: {
  locale: LandingLocale
  t: LandingMessages
}) {
  const time = t.scribe.demo.cards[0]!
  return (
    <section
      className='ww-hero relative isolate overflow-hidden'
      aria-labelledby='ww-hero-title'
    >
      <Field />
      <div className='ww-grid-bg' aria-hidden />
      <div className='ww-hero-layout'>
        <div className='ww-hero-head'>
          <p className='ww-eyebrow'>{t.hero.note}</p>
          <h1 id='ww-hero-title' className='ww-display ww-hero-title'>
            {t.hero.title}
          </h1>
          <p className='ww-lead ww-hero-lead'>{t.hero.body}</p>
          <div className='ww-hero-actions'>
            <WebAppLink label={t.web.open} size='lg' />
            <StoreBadges locale={locale} labels={t.store} />
          </div>
          <a href='#reviews' className='ww-hero-rating'>
            <Stars className='text-[15px]' />
            <span>
              <strong className='text-[var(--ww-ink)]'>{t.hero.rating}</strong>{' '}
              {t.hero.ratingLabel}
            </span>
          </a>
        </div>
        <div
          className='ww-hero-device'
          data-ww-progress=''
          suppressHydrationWarning
        >
          <div className='ww-hero-halo' aria-hidden />
          <Phone
            screen='iphone-home'
            alt={t.hero.screenAlt}
            sizes='(min-width: 640px) 320px, 70vw'
            priority
          />
          <a className='ww-callout ww-time' href='#scribe'>
            <Clock3 aria-hidden />
            <span>
              <small>{time.detail}</small>
              {time.title}
            </span>
            <ArrowUpRight aria-hidden />
          </a>
          <a className='ww-callout ww-next' href='#features'>
            <CalendarDays aria-hidden />
            <span>
              <small>Maria Santos</small>
              {t.visits.note.next}
            </span>
            <ArrowUpRight aria-hidden />
          </a>
        </div>
      </div>
    </section>
  )
}
