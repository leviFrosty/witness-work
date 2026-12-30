import { ArrowRight, Pause, Play } from 'lucide-react'
import type { CSSProperties, ElementType, ReactNode } from 'react'
import { WEB_APP } from '@/lib/links'
import { cn } from '@/lib/utils'
import type { LandingLocale, LandingMessages } from './i18n'
import { AndroidIcon } from './brand-icons'
import { appStoreBadge, storeLinks } from './store'

export function Rich({ text }: { text: string }) {
  return (
    <>
      {text
        .split('**')
        .map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part))}
    </>
  )
}

export function Reveal({
  children,
  className,
  delay = 0,
  variant,
  as: Tag = 'div',
  style,
  ...rest
}: {
  children: ReactNode
  className?: string
  delay?: number
  variant?: 'scale' | 'blur'
  as?: ElementType
  style?: CSSProperties
  id?: string
}) {
  return (
    <Tag
      suppressHydrationWarning
      className={cn('ww-reveal', className)}
      data-variant={variant}
      style={{ '--delay': `${delay}ms`, ...style } as CSSProperties}
      {...rest}
    >
      {children}
    </Tag>
  )
}

export function SectionHeading({
  eyebrow,
  title,
  body,
  align = 'center',
  className,
  id,
}: {
  eyebrow?: string
  title: string
  body?: string
  align?: 'center' | 'start'
  className?: string
  id?: string
}) {
  return (
    <div
      className={cn(
        'flex flex-col gap-4',
        align === 'center'
          ? 'mx-auto max-w-3xl items-center text-center'
          : 'max-w-2xl items-start text-start',
        className
      )}
    >
      {eyebrow && (
        <Reveal as='p' className='ww-eyebrow'>
          {eyebrow}
        </Reveal>
      )}
      <Reveal as='h2' id={id} className='ww-h2' delay={60}>
        {title}
      </Reveal>
      {body && (
        <Reveal as='p' className='ww-lead max-w-2xl' delay={120}>
          <Rich text={body} />
        </Reveal>
      )}
    </div>
  )
}

export function Field({ className }: { className?: string }) {
  return (
    <div
      className={cn('ww-field', className)}
      data-ww-field=''
      aria-hidden
      suppressHydrationWarning
    >
      <canvas className='ww-field-silk' suppressHydrationWarning />
    </div>
  )
}

export function WebAppLink({
  label,
  size = 'md',
  variant = 'primary',
  className,
}: {
  label: string
  size?: 'md' | 'lg'
  variant?: 'primary' | 'ghost'
  className?: string
}) {
  return (
    <a
      href={WEB_APP}
      className={cn(
        'ww-btn',
        variant === 'primary' ? 'ww-btn-primary' : 'ww-btn-ghost',
        size === 'lg' && 'ww-btn-lg',
        className
      )}
    >
      {label}
      <ArrowRight className='size-4 rtl:-scale-x-100' aria-hidden />
    </a>
  )
}

export function StoreBadges({
  locale,
  labels,
}: {
  locale: LandingLocale
  labels: LandingMessages['store']
}) {
  const links = storeLinks(locale)
  return (
    <div className='ww-badges'>
      <a
        href={links.appStore}
        className='ww-store'
        aria-label={labels.appStore}
      >
        <img src={appStoreBadge(locale)} alt='' width={120} height={40} />
      </a>
      <a href={links.android} className='ww-store ww-android-link'>
        <AndroidIcon className='w-7 shrink-0 text-[#3ddc84]' />
        <span>
          <span className='block text-[11px] font-medium'>{labels.getFor}</span>
          <span className='block text-[19px] font-semibold tracking-tight'>
            Android
          </span>
        </span>
      </a>
    </div>
  )
}

export function Stars({ className }: { className?: string }) {
  return (
    <span
      className={cn('inline-flex gap-0.5 text-[var(--ww-gold)]', className)}
      aria-hidden
    >
      {[0, 1, 2, 3, 4].map((i) => (
        <svg key={i} viewBox='0 0 20 20' className='size-[1em]'>
          <path
            fill='currentColor'
            d='M10 1.5l2.6 5.5 6 .7-4.4 4.1 1.2 5.9L10 14.8l-5.4 2.9 1.2-5.9L1.4 7.7l6-.7z'
          />
        </svg>
      ))}
    </span>
  )
}

export function PauseToggle({ id, label }: { id: string; label: string }) {
  return (
    <>
      <input type='checkbox' id={id} className='ww-radio ww-pause-input' />
      <label htmlFor={id} className='ww-pause' title={label}>
        <Pause className='ww-pause-off size-4' aria-hidden />
        <Play className='ww-pause-on size-4' aria-hidden />
        <span className='sr-only'>{label}</span>
      </label>
    </>
  )
}
