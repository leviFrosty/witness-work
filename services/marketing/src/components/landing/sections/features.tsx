import {
  Accessibility,
  AudioLines,
  CalendarSync,
  Car,
  Check,
  Clock,
  DatabaseBackup,
  Download,
  LayoutGrid,
  LockKeyhole,
  NotebookPen,
  Palette,
  Plus,
} from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Phone, Screen } from '../devices'
import type { LandingMessages } from '../i18n'
import type { ScreenName } from '../screens'
import { Reveal, Rich } from '../ui'

function Chapter({
  id,
  eyebrow,
  title,
  body,
  visual,
  reverse,
  accent = 'var(--ww-green)',
}: {
  id?: string
  eyebrow: string
  title: string
  body: string
  visual: ReactNode
  reverse?: boolean
  accent?: string
}) {
  return (
    <section
      id={id}
      className='ww-chapter relative mx-auto grid max-w-[1200px] items-center gap-12 px-5 py-14 sm:px-8 sm:py-20 lg:grid-cols-2 lg:gap-20'
      style={{ '--accent': accent } as CSSProperties}
      aria-label={eyebrow}
    >
      <div
        className={cn(
          'flex flex-col items-center gap-5 text-center lg:items-start lg:text-start',
          reverse && 'lg:order-2'
        )}
      >
        <Reveal
          as='p'
          className='ww-eyebrow'
          style={{ color: 'var(--accent)' }}
        >
          {eyebrow}
        </Reveal>
        <Reveal as='h2' className='ww-h2' delay={60}>
          {title}
        </Reveal>
        <Reveal as='p' className='ww-lead max-w-xl' delay={120}>
          <Rich text={body} />
        </Reveal>
      </div>
      <div className={cn('relative', reverse && 'lg:order-1')}>{visual}</div>
    </section>
  )
}

function PhonePair({
  front,
  back,
  frontAlt,
  backAlt,
  flip,
}: {
  front: ScreenName
  back: ScreenName
  frontAlt: string
  backAlt: string
  flip?: boolean
}) {
  return (
    <div
      className='ww-pair mx-auto'
      data-flip={flip ? '' : undefined}
      data-ww-progress=''
      suppressHydrationWarning
    >
      <div className='ww-pair-glow' aria-hidden />
      <Reveal className='ww-pair-back' delay={140} variant='scale'>
        <Phone
          screen={back}
          alt={backAlt}
          sizes='(min-width: 1024px) 270px, 48vw'
        />
      </Reveal>
      <Reveal className='ww-pair-front' variant='scale'>
        <Phone
          screen={front}
          alt={frontAlt}
          sizes='(min-width: 1024px) 290px, 54vw'
        />
      </Reveal>
    </div>
  )
}

function ScribeDemo({ t }: { t: LandingMessages }) {
  const demo = t.scribe.demo
  return (
    <div
      className='ww-scribe'
      role='group'
      aria-label={t.scribe.alt}
      data-ww-scribe=''
      data-step='0'
      suppressHydrationWarning
    >
      <div className='ww-scribe-glow' aria-hidden />
      <div className='ww-scribe-panel'>
        <div className='flex items-center gap-4'>
          <div className='ww-orb ww-orb-sm' aria-hidden />
          <div className='flex flex-col'>
            <span className='text-[15px] font-semibold'>Scribe AI</span>
            <span className='ww-scribe-status text-[13px] text-[var(--ww-muted)]'>
              {demo.listening}
            </span>
          </div>
          <div className='ww-wave ms-auto' aria-hidden>
            <span />
            <span />
            <span />
            <span />
            <span />
          </div>
        </div>
        <div className='mt-6 flex flex-col gap-3'>
          <p className='ww-bubble' data-show='1'>
            <span className='ww-transcript'>{demo.transcript}</span>
            <span
              aria-hidden
              data-ww-type={demo.transcript}
              suppressHydrationWarning
            >
              {demo.transcript}
            </span>
          </p>
          <p className='text-[14px] text-[var(--ww-muted)]' data-show='2'>
            {demo.reply}
          </p>
          <ul className='flex flex-col gap-2.5' data-show='3'>
            {demo.cards.map((card, i) => (
              <li key={card.title} className='ww-proposal'>
                <span className='ww-proposal-check' aria-hidden>
                  <Check className='size-3.5' strokeWidth={3} />
                </span>
                <span className='ww-proposal-icon' aria-hidden>
                  {i === 0 ? (
                    <Clock className='size-4' />
                  ) : (
                    <CalendarSync className='size-4' />
                  )}
                </span>
                <span className='flex min-w-0 flex-col'>
                  <span className='text-[11px] font-medium tracking-wide text-[var(--ww-mint)] uppercase'>
                    {card.kind}
                  </span>
                  <span className='text-[15px] font-semibold'>
                    {card.title}
                  </span>
                  <span className='text-[13px] text-[var(--ww-muted)]'>
                    {card.detail}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          <p
            className='ww-report flex flex-wrap items-center justify-between gap-2 px-1 pt-2 text-sm'
            data-show='3'
            aria-live='polite'
          >
            <span className='text-[var(--ww-muted)]'>{demo.report.label}</span>
            <strong className='tabular-nums'>
              <span>{demo.report.before}</span>
              <span>{demo.report.after}</span>
            </strong>
          </p>
          <label className='ww-scribe-add' data-show='3'>
            <input type='checkbox' className='ww-radio' aria-label={demo.add} />
            <span className='ww-scribe-add-label'>{demo.add}</span>
            <span className='ww-scribe-added' aria-hidden>
              <Check className='size-4' strokeWidth={3} aria-hidden />
              {demo.added}
            </span>
          </label>
        </div>
      </div>
    </div>
  )
}

const APPLE_ONLY = new Set([0, 1])

const MORE_ICONS = [
  LayoutGrid,
  AudioLines,
  Car,
  LockKeyhole,
  Download,
  CalendarSync,
  DatabaseBackup,
  NotebookPen,
  Palette,
  Accessibility,
]

export function Scribe({ t }: { t: LandingMessages }) {
  return (
    <Chapter
      id='scribe'
      eyebrow={t.scribe.eyebrow}
      title={t.scribe.title}
      body={t.scribe.body}
      accent='var(--ww-mint)'
      reverse
      visual={<ScribeDemo t={t} />}
    />
  )
}

export function Features({ t }: { t: LandingMessages }) {
  return (
    <>
      <Chapter
        eyebrow={t.plan.eyebrow}
        title={t.plan.title}
        body={t.plan.body}
        accent='var(--ww-teal)'
        visual={
          <PhonePair
            front='iphone-schedule'
            back='iphone-plan'
            frontAlt={t.plan.alt}
            backAlt={t.plan.detailAlt}
          />
        }
      />

      <div className='mx-auto grid max-w-[1200px] gap-5 px-5 py-14 sm:px-8 sm:py-20 lg:grid-cols-2'>
        <BentoCard
          eyebrow={t.buddies.eyebrow}
          title={t.buddies.title}
          body={t.buddies.body}
          accent='var(--ww-violet)'
          screen='iphone-buddy'
          alt={t.buddies.alt}
        />
        <BentoCard
          eyebrow={t.route.eyebrow}
          title={t.route.title}
          body={t.route.body}
          note={t.supporter.included}
          accent='var(--ww-cyan)'
          screen='iphone-route'
          alt={t.route.alt}
          delay={120}
        />
      </div>

      <Chapter
        eyebrow={t.delight.eyebrow}
        title={t.delight.title}
        body={t.delight.body}
        accent='var(--ww-orange)'
        reverse
        visual={
          <PhonePair
            front='iphone-pet'
            back='iphone-badges'
            frontAlt={t.delight.petAlt}
            backAlt={t.delight.badgesAlt}
            flip
          />
        }
      />

      <section
        className='mx-auto max-w-[1200px] px-5 py-14 sm:px-8 sm:py-20'
        aria-labelledby='ww-more-title'
      >
        <Reveal as='h2' id='ww-more-title' className='ww-h2 text-center'>
          {t.more.title}
        </Reveal>
        <div className='mt-12 grid gap-4 lg:grid-cols-[1.15fr_1fr]'>
          <Reveal className='ww-card ww-widget-card relative flex flex-col items-center justify-center gap-5 p-6 sm:p-10'>
            <Screen
              screen='widget-calendar'
              alt={t.more.widgetAlt}
              sizes='(min-width: 1024px) 560px, 90vw'
              className='ww-widget-img'
            />
            <p className='ww-foot'>{t.more.appleOnly}</p>
          </Reveal>
          <ul className='grid grid-cols-2 gap-3 sm:gap-4'>
            {t.more.items.map((item, i) => {
              const Icon = MORE_ICONS[i] ?? Plus
              return (
                <Reveal
                  as='li'
                  key={item.title}
                  delay={(i % 4) * 60}
                  className='ww-card flex flex-col gap-2 p-4 sm:p-5'
                >
                  <Icon className='size-5 text-[var(--ww-mint)]' aria-hidden />
                  <h3 className='text-[15px] font-semibold leading-snug'>
                    {item.title}
                  </h3>
                  <p className='text-[13.5px] leading-relaxed text-[var(--ww-muted)]'>
                    {item.body}
                  </p>
                  {APPLE_ONLY.has(i) && (
                    <p className='ww-foot mt-auto pt-1'>{t.more.appleOnly}</p>
                  )}
                </Reveal>
              )
            })}
          </ul>
        </div>
      </section>
    </>
  )
}

function BentoCard({
  eyebrow,
  title,
  body,
  note,
  accent,
  screen,
  alt,
  delay = 0,
}: {
  eyebrow: string
  title: string
  body: string

  note?: string
  accent: string
  screen: ScreenName
  alt: string
  delay?: number
}) {
  return (
    <Reveal
      as='section'
      delay={delay}
      className='ww-card ww-bento flex flex-col'
      style={{ '--accent': accent } as CSSProperties}
      aria-label={eyebrow}
    >
      <div className='flex flex-col gap-4 p-7 sm:p-10'>
        <p className='ww-eyebrow' style={{ color: 'var(--accent)' }}>
          {eyebrow}
        </p>
        <h2 className='ww-h3'>{title}</h2>
        <p className='ww-body'>
          <Rich text={body} />
        </p>
        {note && <p className='ww-foot'>{note}</p>}
      </div>
      <div className='ww-bento-device mt-auto'>
        <Phone
          screen={screen}
          alt={alt}
          sizes='(min-width: 1024px) 300px, 70vw'
        />
      </div>
    </Reveal>
  )
}
