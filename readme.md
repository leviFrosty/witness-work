# WitnessWork

WitnessWork is the easy way for Jehovah's Witnesses to manage their field service priorities.

It's available on iOS, Android, and the web, built in TypeScript with React Native and Expo.

## Sponsor

Please consider donating if you have found WitnessWork helpful to you in your service & you have the means.

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/leviwilkerson)

## View it live

[![App Store](https://img.shields.io/badge/App_Store-0D96F6?style=for-the-badge&logo=app-store&logoColor=white)](https://apps.apple.com/us/app/witnesswork/id6469723047)
[![Google Play](https://img.shields.io/badge/Google_Play-414141?style=for-the-badge&logo=google-play&logoColor=white)](https://play.google.com/store/apps/details?id=com.leviwilkerson.jwtime)
[![Web](https://img.shields.io/badge/Web-2f9e44?style=for-the-badge&logo=googlechrome&logoColor=white)](https://app.witnesswork.app)

<div float="left">
<img src="./docs/screenshots/preview1.jpg" width="130" alt="Home — Your Ministry, All in One Place">
<img src="./docs/screenshots/preview2.jpg" width="130" alt="Territories — Territories, Street by Street">
<img src="./docs/screenshots/preview3.jpg" width="130" alt="Report — Know Where You Stand">
<img src="./docs/screenshots/preview4.jpg" width="130" alt="Scribe AI — Scribe AI Fills It In">
<img src="./docs/screenshots/preview5.jpg" width="130" alt="Calendar — Plan Ahead With Ease">
<img src="./docs/screenshots/preview6.jpg" width="130" alt="Contacts — Never Miss a Follow-Up">
</div>

## Languages 🌐

WitnessWork is available in 19 languages, translated with AI, including Arabic with a right-to-left layout. If a translation looks wrong, please [open an issue](https://github.com/leviFrosty/witness-work/issues/new) with the language, the screen, and the correct wording. Thank you!

## Building

Development setup (iOS and Android) and the production build process are documented in [docs/build.md](./docs/build.md). Production builds are intentionally done **locally** (`pnpm run build:prod-auto-submit`) rather than on EAS Build cloud services.

## Environments

There are three. Everything in this repo (the apps, the API, the website) runs in exactly one of them.

|                         | Production                | Beta                                | Development                          |
| ----------------------- | ------------------------- | ----------------------------------- | ------------------------------------ |
| What it runs            | The last release          | The tip of `main`, always           | Your checkout                        |
| Who uses it             | Everyone                  | Testers                             | Whoever is working on the code       |
| iOS app                 | WitnessWork (App Store)   | WitnessWork Beta (TestFlight)       | A development build                  |
| Android app             | WitnessWork (Google Play) | None yet                            | A development build                  |
| Web app                 | `app.witnesswork.app`     | `beta.app.witnesswork.app`          | `localhost:8081`                     |
| API                     | `api.witnesswork.app`     | `api-beta.witnesswork.app`          | `localhost:8787`                     |
| Website and Help Center | `witnesswork.app`         | `beta.witnesswork.app`              | `localhost` (`pnpm dev` in services) |
| Accounts and data       | Real                      | Its own, separate from production   | On your machine                      |
| How code gets there     | By hand, at a release     | By itself, on every merge to `main` | You run it                           |

### Beta

Beta is the tip of `main`. A merge to `main` starts everything that puts it there, and you do nothing:

- **API deploy** deploys the Beta API when `services/api` changed.
- **Website deploy** deploys the Beta website and Help Center when `services/` changed.
- **Beta ship** waits for the Beta API, then ships the iOS Beta app (an over-the-air update when only JavaScript changed on the same version, a new TestFlight build when native code changed or a release bumped the version) and deploys the web beta.

The commit's **Beta ship** status on GitHub turns green when that commit is on Beta. Beta has its own accounts and data: nothing you do there touches production, and a production account does not exist there.

Android has no Beta app. A beta-profile Android build is the production app, so it uses production services.

### Production

Nothing reaches production by itself, with one exception: the website. The same merge that deploys the Beta website also deploys `witnesswork.app`.

- **Apps and web app:** the release process (`.agents/skills/release-process/SKILL.md`).
- **API:** `gh workflow run api-deploy.yml -f environment=production`. A release runs this first, so the API is live before the app that needs it.

### Development

Nothing is deployed for development. A development build talks to an API on your own machine.

1. Start the API. In `services/api`, copy `.dev.vars.example` to `.dev.vars` once, then run `pnpm install` and `pnpm dev`. It listens on `http://localhost:8787`.
2. Run the app from the repo root: `pnpm ios`, `pnpm android` or `pnpm web`. A development build calls `http://localhost:8787` unless `EXPO_PUBLIC_API_BASE_URL` in `.env` says otherwise. `EXPO_PUBLIC_API_DEV_BYPASS` in `.env` must match `NOTES_IMPORT_DEV_BYPASS_TOKEN` in `.dev.vars`, because a simulator cannot attest.
3. On a real phone, start the API with `pnpm dev --ip 0.0.0.0` and set `EXPO_PUBLIC_API_BASE_URL` to your Mac's address on the network, for example `http://192.168.1.20:8787`.

A development build borrows three read-only things from Beta, because they have no local copy: the Help Center content, Help Center search, and the map and verification frames the web app embeds.

Setup details are in [docs/build.md](./docs/build.md).

## Architecture

How the app, its backend API ([`services/api`](./services/api)), and the services they use connect. Arrows point from the caller to what it calls; dashed arrows are pushes and background work.

[Open the diagram in Mermaid Live](https://mermaid.live/view#pako:eNp9VmFv2zYQ_SsH9cuW0klapGsSDAMUR529xLEhqXWLaEho6iRxlkmBpOJ5bf_7QFK25aYt9EU88r07Ht_x-DlgMsfgMihquWYVVQbSq0wA6HZRKtpUMLwdR3dpcp8F8woVQoOyqRFajTDnRqDWc6mWWfC3RQGEs9l9FjweHfUmgTbN0VEm-DSBlxCKXEmeP-4g8-jqOUQKMBXCGhcWSZvmeO1n11Itj2nT7PHRxzQOk46CGlZZf5rAmuclGk0g4YpbFlMp2ZaVI24qKRB6PCjyTBzsfHYbpu-m8eQ-C8LG7vkE_pSyrBE0qifOUO9CmD0kn-6GPgQ-rGWbw7XiTz2IG9og9EYwKHiN-rEHv4k-JQfwG9ywinIBJ3BVS7aExEjlCChjshUGlrjpM4RpGiWp5wibBkJjUBs4gVlNNzAWBkvFzcYyNEo-oQYKJYqWH6bBUk3CWRfMhDY33Ox3MaGNPjrqr529T0ad09mdhhN4N5w4H62uIMeaP6E6iDNJp3G0D9Nta-_ABuvhilVU75P0_HiG7-6zwCWrqKnCngLHnn69HtCGg5UTql7mNAEmheGi5WbjfpWsNQGf-GQjGIGrNs85Wu1UVGEOQ6o0yUSKSnEjlZ9iii8QwjEBJVuD0NRUCC5KAjUXy975XodpeP9LPyhtpKKlO8_rVwSuW0UXNcJ08Q8yG2D8msDNh8cs-HVXJGE6imK_sxhLLgWt50hNheobuFOZD7uQChnVBhhlFcJLUNQg1HzFzT66aRp62pE08L7JqfHpkk-oBqbCAeUKWmfXB1U7mm4FN8eFFRFUUjv3Td1qWNEGqMhhIc2AVciWUCi66nMk47STwjfFbTnWuNDc2KBHWDcwRGFQ9bBRGA876fUWgEaqWGUJ_MFrCMc_FlH0MY3iu_D2PgumrdE8_05xJw-3txPvaNqgiO1ZuwT9h0oOcmroQKFBYbgUsJI51v0tPoyird7tn9NhnivUGrU9ENkaLso-YBJ1WZ1EKdxJtfYlcSsZtS62Z9qHxMOtMJ5QtDikBl5CYhRvnMSStmmkstl5VlcWPevSOJPajGTpQhS03hjONIGipqUmoFv1hJsDXHgbxenWcY1UI8i16MTTGCdRGKXpLAEuGM9RGFDI0N4JfZ4kukvjT54oQWGU2--CsiWKHFApqQ78zqOr5MPw4Ib6y3aWtFVCG15jJx-rQGLlB05-z1TgGwf8Phj8YfuWNYWzGfjh2A7n0dX3hp32-4BpGvaHVtkHY6dWa_F_MDj-zqptx7G2ru969MNsdMD2EA-7eGwcnc2nxa8bO5u9d_pjp-RDg9Vkz_IlC2RjBlzADA2s_f2SBV-294_36n675etK1jjIsVSIUCqe29VOxIeO4uGhG_sYUF412l0TitpC0BbedYlDAq-Sne3Ysax4qVxV7BSmvX-nzW8W257k6W3XcofxEA995vcevc0j1riopFxakJOAnWc11foaC2A1t4oueF1fvli8Ll4vFkQbJZd4-eJ1cYFnZ4TJWqrLF6_QfgfgpqamkGrVwfECGRY7-NnFm9M3b38CX7u7rQMXBZ4ztgPj-ZuLU_YTsDa2C2yx7PTt-Q6bX5ydnxY_weK_BpWtaw_PTxdFsY_7t7dnr_KLH8CtfMk8uiJd3fn87af9I4r4xxDZvmiIf48Qf2ikO6hd_vrsYzJNQ9IVBbHFRbpq8-nar7WFQbY6dunYz7kiIb4yiBMysZIgtgjJVoakUxjZlt0uMZkISLBCtaI8Dy6Dz1lgKlxhFlxmQY4FbWuTBV8DEtDWSPvYCC6NapEEvsNec1oquvLGr_8DPY65mg) to zoom and pan.

```mermaid
flowchart TB
  subgraph CLIENTS["Where people use WitnessWork"]
    APP["`**WitnessWork app**
iOS + Android`"]
    WEB["`**WitnessWork on the web**
app.witnesswork.app`"]
    EXTRAS["`**Watch apps, widgets, Siri**
through the phone app`"]
  end

  subgraph PLATFORM["Apple / Google services"]
    P_SYNC["`**iCloud Drive / Google Drive**
sync files`"]
    P_KEYS["`**iCloud Keychain / Block Store**
account key`"]
    P_ATTEST["`**App Attest / Play Integrity**
proves a genuine app`"]
    P_MAPS["`**MapKit / Google Maps**`"]
    P_PUSH["`**APNs / FCM**
push delivery`"]
    P_STORE["`**App Store / Google Play**
purchases`"]
  end

  subgraph CF["Cloudflare"]
    API["`**ww-api Worker**
accounts, continuity controls, Cloud Sync, Buddies, Shared Cars,
Territories, Scribe AI, route planning, links`"]
    DATA[("`**ww-api storage**
D1, Durable Objects, R2, KV`")]
    WEATHER["`**RegionalWeather Durable Object**
shared forecast cache + rate limit`"]
    OTA["`**Hot Updater**
over-the-air updates`"]
    WEBHOST["`**Web app host**
plus map and bot-check frames`"]
    SITE["`**witnesswork.app**
website + Help Center`"]
    SEARCH["`**Help Center search**
Workers AI`"]
  end

  subgraph EXTERNAL["Outside services"]
    S_LLM["`**OpenRouter**
zero-data-retention models`"]
    S_HERE["`**HERE**
addresses + routing`"]
    S_MET["`**MET Norway**
Locationforecast`"]
    S_RC["`**RevenueCat + Stripe**
Supporter purchases`"]
    S_PH["`**PostHog**
analytics, flags, surveys`"]
    S_ALERT["`**Release owner**
optional HTTPS incident receiver`"]
    S_SENTRY["`**Sentry**
backend errors`"]
    S_WEBSVC["`**MapKit JS + Turnstile**
web map, bot check`"]
  end

  EXTRAS <--> APP
  APP --> API
  WEB --> API
  WEB --> WEBHOST
  APP --> OTA
  APP --> SITE
  APP --> SEARCH
  SEARCH -.-> SITE
  APP --> PLATFORM
  CLIENTS --> S_PH
  APP --> S_RC
  WEBHOST --> S_WEBSVC
  API --> DATA
  API --> S_LLM
  API --> S_HERE
  API -->|"opt-in Pet weather"| WEATHER
  WEATHER -->|"whole-degree grid"| S_MET
  API --> S_RC
  API -->|"iOS releases and ratings"| P_STORE
  API --> S_SENTRY
  API -.->|"migration incidents"| S_ALERT
  API -.->|"push"| P_PUSH
  S_RC --> P_STORE
  S_RC -.->|"webhook"| API

  classDef client fill:#b2f2bb,stroke:#2f9e44,color:#1e1e1e
  classDef platform fill:#e9ecef,stroke:#495057,color:#1e1e1e
  classDef worker fill:#ffe8cc,stroke:#e8590c,color:#1e1e1e
  classDef state fill:#ffc078,stroke:#d9480f,color:#1e1e1e
  classDef external fill:#d0bfff,stroke:#6741d9,color:#1e1e1e
  class APP,WEB,EXTRAS client
  class P_SYNC,P_KEYS,P_ATTEST,P_MAPS,P_PUSH,P_STORE platform
  class API,OTA,WEBHOST,SITE,SEARCH worker
  class DATA,WEATHER state
  class S_LLM,S_HERE,S_MET,S_RC,S_PH,S_SENTRY,S_ALERT,S_WEBSVC external
```

## License

WitnessWork © 2023-2026 by Levi Wilkerson is licensed under [Attribution-NonCommercial 4.0 International](./LICENSE)
