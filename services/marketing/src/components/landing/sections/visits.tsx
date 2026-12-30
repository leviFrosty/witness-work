import {
  CalendarDays,
  ChevronRight,
  MapPin,
  NotebookPen,
  RotateCw,
} from 'lucide-react'
import { Phone } from '../devices'
import type { LandingMessages } from '../i18n'
import { Rich } from '../ui'

function NoteCard({ t }: { t: LandingMessages }) {
  const note = t.visits.note
  return (
    <figure
      className='ww-note-card'
      data-ww-typing=''
      suppressHydrationWarning
      aria-label={`Maria Santos, ${note.when}: ${note.text} ${note.next}`}
    >
      <figcaption className='flex items-center gap-3' aria-hidden>
        <span className='ww-note-avatar'>M</span>
        <span className='flex min-w-0 flex-col'>
          <span className='text-[15px] font-semibold'>Maria Santos</span>
          <span className='text-[12.5px] text-[var(--ww-muted)]'>
            {note.when}
          </span>
        </span>
      </figcaption>
      <p className='ww-note-text' aria-hidden>
        <span className='ww-note-ghost'>{note.text}</span>
        <span>
          <span data-ww-typed={note.text} suppressHydrationWarning>
            {note.text}
          </span>
          <span className='ww-caret' />
        </span>
      </p>
      <p className='ww-note-next' aria-hidden>
        <RotateCw className='size-3.5' aria-hidden />
        {note.next}
      </p>
    </figure>
  )
}

export function Visits({ t }: { t: LandingMessages }) {
  const v = t.visits
  const steps = [
    {
      key: 'conversation',
      icon: NotebookPen,
      screen: 'iphone-contact',
      alt: v.contactAlt,
    },
    {
      key: 'followUp',
      icon: CalendarDays,
      screen: 'iphone-contacts',
      alt: v.listAlt,
    },
    { key: 'nearby', icon: MapPin, screen: 'iphone-map', alt: v.mapAlt },
  ] as const
  return (
    <section
      id='features'
      className='ww-visits'
      aria-labelledby='ww-visits-title'
    >
      <div
        className='ww-trail'
        data-ww-progress=''
        aria-hidden
        suppressHydrationWarning
      >
        <svg
          className='ww-trail-line'
          viewBox='0 0 100 100'
          preserveAspectRatio='none'
          fill='none'
          stroke='currentColor'
        >
          <path
            d='M100 0 C100 80 0 20 0 100'
            vectorEffect='non-scaling-stroke'
          />
        </svg>
        <span>
          <CalendarDays />
        </span>
      </div>
      <div className='ww-visits-copy'>
        <p className='ww-eyebrow'>{v.eyebrow}</p>
        <h2 className='ww-h2 mt-4' id='ww-visits-title'>
          {v.title}
        </h2>
        <p className='ww-lead mt-5'>
          <Rich text={v.body} />
        </p>
      </div>
      <div
        className='ww-questions'
        data-ww-progress=''
        suppressHydrationWarning
        role='group'
        aria-labelledby='ww-visits-title'
      >
        {steps.map(({ key, icon: Icon }, i) => (
          <label key={key} className='ww-question'>
            <input
              className='ww-radio'
              type='radio'
              name='ww-visit'
              value={key}
              defaultChecked={i === 0}
              aria-controls={`ww-${key}`}
            />
            <span className='ww-stop'>
              <Icon aria-hidden />
            </span>
            <span>{v[key]}</span>
            <ChevronRight
              aria-hidden
              className='ms-auto size-5 shrink-0 rtl:-scale-x-100'
            />
          </label>
        ))}
      </div>
      <div className='ww-examples'>
        <div className='ww-pair-glow' aria-hidden />
        {steps.map(({ key, screen, alt }) => (
          <div key={key} className='ww-example' id={`ww-${key}`}>
            <Phone
              screen={screen}
              alt={alt}
              sizes='(min-width: 640px) 300px, 65vw'
            />
            {key === 'conversation' && (
              <div className='ww-note-wrap'>
                <NoteCard t={t} />
              </div>
            )}
            {key === 'followUp' && (
              <div className='ww-note-wrap ww-note-card flex items-center gap-3'>
                <CalendarDays
                  aria-hidden
                  className='shrink-0 text-[var(--ww-teal)]'
                />
                <span>
                  <strong>Maria Santos</strong>
                  <span className='block text-sm text-[var(--ww-teal)]'>
                    {v.note.next}
                  </span>
                </span>
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}
