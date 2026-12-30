import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock3,
  Cloud,
  LayoutGrid,
  Mic,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { Fragment, type ReactNode } from 'react'
import { messagesFor } from '@/components/landing/i18n'
import { WitnessWorkPage } from '@/components/landing/page-shell'
import { Field } from '@/components/landing/ui'
import { Island } from '@/islands/island'
import { BUG_REPORT, FEATURE_REQUEST, SUPPORT_EMAIL } from '@/lib/links'
import { supportPath } from '@/lib/paths'
import {
  categoryTitle,
  entryFor,
  type HelpCenter,
  type HelpQuestion,
} from '@/lib/help-center/load'
import {
  DEFAULT_LOCALE,
  HELP_LOCALES,
  localeDirection,
  type HelpLocale,
} from '@/lib/help-center/locales'
import { bundlePath, helpPageUrl, SITE_URL } from '@/lib/help-center/paths'
import { platformAttr, platformNoteKey } from '@/lib/help-center/platforms'
import type { HelpEntry } from '@/lib/help-center/types'
import { uiString, type UiKey } from './data'
import { RichText } from './rich-text'

type Ctx = { center: HelpCenter; locale: HelpLocale }

const ISLANDS_SCRIPT = import.meta.env.DEV
  ? '/src/islands/dev.ts'
  : '/islands.js'

const t = ({ center, locale }: Ctx, key: UiKey) => uiString(center, locale, key)
const absolute = (path: string) => new URL(path, SITE_URL).href

function platformProps(platforms: HelpEntry['platforms']) {
  const value = platformAttr(platforms)
  return value ? { 'data-ww-platforms': value } : {}
}

function categoryPlatforms(center: HelpCenter, category: string) {
  const all = new Set(
    center.questions
      .filter((q) => q.category === category)
      .flatMap((q) => q.platforms)
  )
  return [...all] as HelpEntry['platforms']
}

function platformNote(ctx: Ctx, entry: HelpEntry) {
  const key = platformNoteKey(entry.platforms)
  return key && t(ctx, key)
}

function PlatformNote({ ctx, entry }: { ctx: Ctx; entry: HelpEntry }) {
  const note = platformNote(ctx, entry)
  return note && <span className='ww-help-only'>{note}</span>
}

function Head({
  title,
  description,
  canonical,
  alternates,
  jsonLd,
}: {
  title: string
  description: string
  canonical: string
  alternates: { locale: HelpLocale; href: string }[]
  jsonLd?: object
}) {
  const english = alternates.find((a) => a.locale === DEFAULT_LOCALE)
  return (
    <>
      <title>{title}</title>
      <meta name='description' content={description} />
      <meta property='og:title' content={title} />
      <meta property='og:description' content={description} />
      <meta property='og:url' content={canonical} />
      <link rel='canonical' href={canonical} />
      {alternates.map((alternate) => (
        <link
          key={alternate.locale}
          rel='alternate'
          hrefLang={alternate.locale}
          href={alternate.href}
        />
      ))}
      {english && (
        <link rel='alternate' hrefLang='x-default' href={english.href} />
      )}
      {jsonLd && (
        <script
          type='application/ld+json'
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c'),
          }}
        />
      )}
    </>
  )
}

function Breadcrumbs({
  crumbs,
}: {
  crumbs: { label: string; href?: string }[]
}) {
  return (
    <nav aria-label='Breadcrumb'>
      <ol className='ww-crumbs'>
        {crumbs.map((crumb, index) => (
          <li key={index}>
            {index > 0 && (
              <ChevronRight className='size-3.5 rtl:rotate-180' aria-hidden />
            )}
            {crumb.href ? (
              <a href={crumb.href}>{crumb.label}</a>
            ) : (
              <span aria-current='page'>{crumb.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  )
}

function deviceLabels(ctx: Ctx) {
  return {
    label: t(ctx, 'device'),
    allLabel: t(ctx, 'all'),
    webLabel: t(ctx, 'web'),
  }
}

function Shell({
  ctx,
  head,
  hrefFor,
  available = () => true,
  breadcrumbs,
  children,
}: {
  ctx: Ctx
  head: ReactNode
  hrefFor: (locale: HelpLocale) => string
  available?: (locale: HelpLocale) => boolean

  breadcrumbs?: { label: string; href?: string }[]
  children: ReactNode
}) {
  return (
    <WitnessWorkPage
      locale={ctx.locale}
      languageHref={hrefFor}
      available={available}
    >
      <script src='/help-platform.js' />
      <script type='module' src={ISLANDS_SCRIPT} />
      {head}
      <main
        id='main'
        data-help-center=''
        lang={ctx.locale}
        dir={localeDirection(ctx.locale)}
        className={breadcrumbs ? 'ww-help' : 'ww-help ww-help-home'}
      >
        <div
          className={
            breadcrumbs
              ? 'mx-auto flex w-full max-w-[1040px] flex-col gap-16 px-5 sm:px-8 sm:gap-20'
              : 'mx-auto flex w-full max-w-[864px] flex-col px-5 sm:px-8'
          }
        >
          {breadcrumbs && (
            <div className='ww-help-bar'>
              <Breadcrumbs crumbs={breadcrumbs} />
              <Island name='platform' props={deviceLabels(ctx)} />
            </div>
          )}
          {children}
          {breadcrumbs && <StillNeedHelp ctx={ctx} />}
        </div>
      </main>
    </WitnessWorkPage>
  )
}

function StillNeedHelp({ ctx }: { ctx: Ctx }) {
  return (
    <section id='still-need-help' className='ww-card ww-help-contact'>
      <h2 className='ww-h3'>{t(ctx, 'stillNeedHelp')}</h2>
      <p className='ww-body max-w-2xl'>{t(ctx, 'stillNeedHelpDescription')}</p>
      <p className='ww-body'>
        {t(ctx, 'emailUs')}{' '}
        <a href={`mailto:${SUPPORT_EMAIL}`} className='ww-link'>
          {SUPPORT_EMAIL}
        </a>
      </p>
      <div className='mt-2 flex flex-wrap gap-3'>
        <a
          href={BUG_REPORT}
          target='_blank'
          rel='noopener noreferrer'
          className='ww-btn ww-btn-primary'
        >
          {t(ctx, 'bugReport')}
        </a>
        <a
          href={FEATURE_REQUEST}
          target='_blank'
          rel='noopener noreferrer'
          className='ww-btn ww-btn-ghost'
        >
          {t(ctx, 'featureRequest')}
        </a>
      </div>
    </section>
  )
}

function QuestionLink({ ctx, entry }: { ctx: Ctx; entry: HelpEntry }) {
  return (
    <li {...platformProps(entry.platforms)}>
      <a
        href={helpPageUrl(ctx.locale, entry.category, entry.slug)}
        className='ww-q-row group'
        data-question={entry.id}
      >
        <span className='flex flex-col gap-0.5'>
          <span lang={entry.fallback ? DEFAULT_LOCALE : undefined} dir='auto'>
            {entry.question}
          </span>
          <PlatformNote ctx={ctx} entry={entry} />
        </span>
        <ChevronRight className='ww-q-chevron' aria-hidden />
      </a>
    </li>
  )
}

function categoryTitles(ctx: Ctx) {
  return Object.fromEntries(
    ctx.center.categories.map((id) => [
      id,
      categoryTitle(ctx.center, ctx.locale, id),
    ])
  )
}

const topicIcons: Record<string, LucideIcon> = {
  general: CircleHelp,
  time: Clock3,
  backups: Cloud,
  scribe: Mic,
  buddies: Users,
}

function TopQuestions({ ctx }: { ctx: Ctx }) {
  const { center, locale } = ctx
  // Lead with installation and navigation, then follow the content order.
  const pinned = center.questions.filter((q) => q.pinned)
  const topics = [
    'general',
    ...center.categories.filter((id) => id !== 'general'),
  ]
    .map((category) => ({
      category,
      questions: pinned.filter((q) => q.category === category),
    }))
    .filter(({ questions }) => questions.length)
  if (!topics.length) return null
  return (
    <section data-section='pinned'>
      <h2
        id='top-questions'
        className='relative text-2xl font-semibold tracking-tight'
      >
        {t(ctx, 'topQuestions')}
      </h2>
      <fieldset aria-labelledby='top-questions' className='ww-topics'>
        {topics.map(({ category, questions }, index) => {
          const Icon = topicIcons[category] ?? CircleHelp
          const label = categoryTitle(center, locale, category)
          return (
            <Fragment key={category}>
              <label className='ww-topic'>
                <input
                  type='radio'
                  name='topic'
                  className='sr-only'
                  defaultChecked={index === 0}
                  value={category}
                />
                <Icon className='size-[18px] shrink-0' aria-hidden />
                {label}
              </label>
              <ul aria-label={label} className='ww-q-list'>
                {questions.map((question) => (
                  <QuestionLink
                    key={question.id}
                    ctx={ctx}
                    entry={entryFor(question, locale)}
                  />
                ))}
              </ul>
            </Fragment>
          )
        })}
      </fieldset>
    </section>
  )
}

function CategoryDirectory({ ctx }: { ctx: Ctx }) {
  const { center, locale } = ctx
  return (
    <details data-section='categories' className='group open:w-full'>
      <summary className='flex min-h-12 w-fit cursor-pointer list-none items-center justify-center gap-2 max-sm:mx-auto font-semibold text-[var(--ww-mint)] [&::-webkit-details-marker]:hidden'>
        <LayoutGrid className='size-[18px]' aria-hidden />
        {t(ctx, 'browseTopics')}
        <ChevronDown className='size-4 group-open:rotate-180' aria-hidden />
      </summary>
      <ul className='mt-2 grid gap-x-6 sm:grid-cols-2 lg:grid-cols-3'>
        {center.categories.map((category) => (
          <li
            key={category}
            id={category}
            data-category={category}
            className='scroll-mt-24'
            {...platformProps(categoryPlatforms(center, category))}
          >
            <a href={helpPageUrl(locale, category)} className='ww-q-row'>
              {categoryTitle(center, locale, category)}
              <ChevronRight className='ww-q-chevron' aria-hidden />
            </a>
          </li>
        ))}
      </ul>
    </details>
  )
}

export function HomePage({ ctx }: { ctx: Ctx }) {
  const { locale } = ctx
  const title = `WitnessWork ${t(ctx, 'helpCenter')}`
  return (
    <Shell
      ctx={ctx}
      hrefFor={(l) => helpPageUrl(l)}
      head={
        <Head
          title={title}
          description={t(ctx, 'intro')}
          canonical={absolute(helpPageUrl(locale))}
          alternates={HELP_LOCALES.map((l) => ({
            locale: l,
            href: absolute(helpPageUrl(l)),
          }))}
        />
      }
    >
      <header className='ww-help-hero'>
        <Field className='ww-help-field' />
        <h1 className='ww-display ww-help-title'>{t(ctx, 'helpCenter')}</h1>
        <div className='w-full text-start'>
          <Island
            name='search'
            props={{
              bundlePath: bundlePath(locale),
              device: deviceLabels(ctx),
              placeholder: t(ctx, 'searchPlaceholder'),
              unavailable: t(ctx, 'searchUnavailable'),
              noResults: t(ctx, 'noResults'),
              searching: t(ctx, 'searching'),
              clearLabel: t(ctx, 'clearSearch'),
              categoryTitles: categoryTitles(ctx),
              onlyLabels: {
                iosOnly: t(ctx, 'iosOnly'),
                androidOnly: t(ctx, 'androidOnly'),
                webOnly: t(ctx, 'webOnly'),
                appsOnly: t(ctx, 'appsOnly'),
              },
            }}
          />
        </div>
      </header>
      <TopQuestions ctx={ctx} />
      <div className='flex flex-wrap items-center justify-between gap-x-4 max-sm:flex-col'>
        <CategoryDirectory ctx={ctx} />
        <div
          id='still-need-help'
          className='flex flex-wrap items-center justify-center gap-x-4 text-sm'
        >
          <a
            className='inline-flex min-h-11 items-center gap-1 text-[var(--ww-muted)] hover:text-[var(--ww-ink)]'
            href={`${supportPath(locale)}#contact`}
          >
            {t(ctx, 'stillNeedHelp')}
            <ArrowRight className='size-4 rtl:-scale-x-100' aria-hidden />
          </a>
          <a
            href={`mailto:${SUPPORT_EMAIL}`}
            className='ww-link inline-flex min-h-11 items-center'
          >
            {SUPPORT_EMAIL}
          </a>
        </div>
      </div>
    </Shell>
  )
}

function faqJsonLd(entries: HelpEntry[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: entries.map((entry) => ({
      '@type': 'Question',
      name: entry.question,
      url: entry.url,
      acceptedAnswer: { '@type': 'Answer', text: entry.plainText },
    })),
  }
}

export function CategoryPage({
  ctx,
  category,
}: {
  ctx: Ctx
  category: string
}) {
  const { center, locale } = ctx
  const entries = center.questions
    .filter((q) => q.category === category)
    .map((q) => entryFor(q, locale))
  const title = categoryTitle(center, locale, category)
  return (
    <Shell
      ctx={ctx}
      hrefFor={(l) => helpPageUrl(l, category)}
      breadcrumbs={[
        { label: t(ctx, 'helpCenter'), href: helpPageUrl(locale) },
        { label: title },
      ]}
      head={
        <Head
          title={`${title} · WitnessWork ${t(ctx, 'helpCenter')}`}
          description={entries
            .map((e) => e.question)
            .slice(0, 3)
            .join(' ')}
          canonical={absolute(helpPageUrl(locale, category))}
          alternates={HELP_LOCALES.map((l) => ({
            locale: l,
            href: absolute(helpPageUrl(l, category)),
          }))}
          jsonLd={faqJsonLd(entries.filter((e) => !e.fallback))}
        />
      }
    >
      <div className='flex flex-col gap-8 sm:gap-10'>
        <h1 className='ww-h2 ww-help-page-title'>{title}</h1>
        <div className='ww-faq flex flex-col'>
          {entries.map((entry) => (
            <details
              key={entry.id}
              className='ww-faq-item group'
              data-question={entry.id}
              {...platformProps(entry.platforms)}
            >
              <summary className='flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-start text-[17px] font-semibold tracking-tight [&::-webkit-details-marker]:hidden'>
                <span className='flex flex-col gap-0.5'>
                  <span>{entry.question}</span>
                  <PlatformNote ctx={ctx} entry={entry} />
                </span>
                <ChevronDown
                  className='size-5 shrink-0 text-[var(--ww-muted)] transition-transform duration-300 group-open:rotate-180'
                  aria-hidden
                />
              </summary>
              <div className='flex flex-col items-start gap-2 pb-6'>
                <RichText doc={entry.doc} />
                <a
                  href={helpPageUrl(locale, category, entry.slug)}
                  className='mt-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-[var(--ww-mint)] hover:underline'
                >
                  {messagesFor(locale).faq.open}
                  <ArrowRight
                    className='size-3.5 rtl:-scale-x-100'
                    aria-hidden
                  />
                </a>
              </div>
            </details>
          ))}
        </div>
      </div>
    </Shell>
  )
}

export function QuestionPage({
  ctx,
  question,
}: {
  ctx: Ctx
  question: HelpQuestion
}) {
  const { center, locale } = ctx
  const entry = entryFor(question, locale)
  const translated = (l: HelpLocale) => !!question.translations[l]
  const hrefFor = (l: HelpLocale) =>
    helpPageUrl(l, question.category, question.slug)
  const title = categoryTitle(center, locale, question.category)
  const more = center.questions
    .filter((q) => q.category === question.category && q.id !== question.id)
    .slice(0, 6)
    .map((q) => entryFor(q, locale))

  const canonical = absolute(
    entry.fallback ? hrefFor(DEFAULT_LOCALE) : hrefFor(locale)
  )
  return (
    <Shell
      ctx={ctx}
      hrefFor={hrefFor}
      available={translated}
      breadcrumbs={[
        { label: t(ctx, 'helpCenter'), href: helpPageUrl(locale) },
        { label: title, href: helpPageUrl(locale, question.category) },
      ]}
      head={
        <Head
          title={`${entry.question} · WitnessWork ${t(ctx, 'helpCenter')}`}
          description={
            entry.plainText.length > 160
              ? `${entry.plainText.slice(0, 157)}…`
              : entry.plainText
          }
          canonical={canonical}
          alternates={HELP_LOCALES.filter(translated).map((l) => ({
            locale: l,
            href: absolute(hrefFor(l)),
          }))}
          jsonLd={faqJsonLd([entry])}
        />
      }
    >
      <article className='ww-help-article' data-question={entry.id}>
        <header className='flex flex-col gap-3'>
          {platformNote(ctx, entry) && (
            <p className='ww-eyebrow'>{platformNote(ctx, entry)}</p>
          )}
          <h1 className='ww-h2 ww-help-page-title'>{entry.question}</h1>
        </header>
        {entry.fallback && (
          <p className='ww-help-notice' data-fallback-notice=''>
            {t(ctx, 'notTranslated')}
          </p>
        )}
        <div
          lang={entry.fallback ? DEFAULT_LOCALE : locale}
          dir={entry.fallback ? 'ltr' : undefined}
        >
          <RichText doc={entry.doc} size='lg' />
        </div>
        <div>
          <Island
            name='copy-link'
            props={{ url: entry.url, label: t(ctx, 'copyLink') }}
          />
        </div>
      </article>

      {more.length > 0 && (
        <section className='flex flex-col gap-3'>
          <h2>
            <a
              href={helpPageUrl(locale, question.category)}
              className='ww-help-category'
            >
              {title}
            </a>
          </h2>
          <ul className='ww-q-list'>
            {more.map((other) => (
              <QuestionLink key={other.id} ctx={ctx} entry={other} />
            ))}
          </ul>
        </section>
      )}
    </Shell>
  )
}
