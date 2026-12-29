import { PolicyPage } from '@/components/landing/policy-page'
import { PRIVACY_PATH } from '@/lib/paths'

const sections = [
  {
    title: 'What we can see',
    body: (
      <p>
        Your account uses a random ID. You don’t need to give us a name, email,
        or phone number. To sign you in, protect your account, and keep your
        devices in sync, we keep passkey and device details, sign-in history,
        and the time and size of uploads. Our hosting and security providers
        process your IP address. We don’t sell your data or show ads.
      </p>
    ),
  },
  {
    title: 'Sync and sharing',
    body: (
      <p>
        Cloud Sync is on by default for new installs. You can turn it off on
        your phone. The web app needs it and keeps a copy in your browser until
        you sign out. For end-to-end encryption with iCloud or Google Drive,
        update all your devices. With Buddies, shared territories, and shared
        cars, only you and the people you invite can read what you share.
      </p>
    ),
  },
  {
    title: 'Online features',
    body: (
      <div className='space-y-4'>
        <p>
          When you use Scribe AI, we send your question and the records needed
          to answer it, including names, notes, or photos, through OpenRouter to
          AI providers. They keep no copy. We keep usage counts, not your
          questions or answers.
        </p>
        <p>
          Calendar sync sends plans and follow-ups to your calendar provider.
          Map services receive searches or coordinates, regional weather uses
          your approximate location, and Cloudflare handles Help Center
          searches. Loading a link preview reveals your IP address to that
          website.
        </p>
      </div>
    ),
  },
  {
    title: 'Purchases',
    body: (
      <p>
        App stores and RevenueCat verify purchases. If you pay on the web,
        Stripe and RevenueCat link your email and billing address to your
        WitnessWork account for receipts, refunds, and tax records. We can see
        those details, but never your full card number.
      </p>
    ),
  },
  {
    title: 'Usage and crashes',
    body: (
      <div className='space-y-4'>
        <p>
          PostHog receives usage statistics and crash reports to help us improve
          WitnessWork. These exclude your records and typed text but may include
          your Publisher role, which can reveal your religious affiliation.
          Sentry receives server errors without account IDs or IP addresses.
        </p>
        <p>
          PostHog records about 1 in 10 web sessions, hiding your text, inputs,
          images, and maps before sending. Replays never run in Data protection
          mode. In the EU, UK, and Switzerland, or if your country is unknown,
          they require your opt-in. PostHog stores usage statistics and replays
          in the US and deletes replays after 30 days.
        </p>
        <p>
          In <strong>Settings → Privacy</strong>, turn off usage statistics to
          stop replays and app update reports too. Crash reports have a separate
          switch. Feature checks and surveys you submit aren’t affected.
        </p>
      </div>
    ),
  },
  {
    title: 'Deleting your data',
    body: (
      <div className='space-y-4'>
        <p>
          You can delete records and manage backups in the app. Cloud Sync
          copies and backups expire within 400 days of the last upload. Security
          history expires after 400 days. We remove deleted Cloud Sync photos
          after 30 days, or all synced photos a day after you stop Cloud Sync.
        </p>
        <p>
          For questions or to request deletion of server or billing data, email
          Levi Wilkerson, creator of WitnessWork, at{' '}
          <a
            href='mailto:support@witnesswork.app?subject=WitnessWork%20Privacy'
            className='ww-link'
          >
            support@witnesswork.app
          </a>
          . We keep purchase records as long as the law requires.
        </p>
      </div>
    ),
  },
]

export default function WitnessWorkPrivacy() {
  return (
    <PolicyPage
      path={PRIVACY_PATH}
      eyebrow='Privacy'
      title='Privacy Policy'
      description='Your ministry records and photos are end-to-end encrypted in Cloud Sync and WitnessWork backups. We can’t read them.'
      updated='Updated December 29, 2026'
      sections={sections}
    />
  )
}
