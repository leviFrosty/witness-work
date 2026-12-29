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
<img src="./docs/screenshots/preview3.jpg" width="130" alt="Progress — Know Where You Stand">
<img src="./docs/screenshots/preview4.jpg" width="130" alt="Scribe AI — Scribe AI Fills It In">
<img src="./docs/screenshots/preview5.jpg" width="130" alt="Schedule — Plan Ahead With Ease">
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

[Open the diagram in Mermaid Live](https://mermaid.live/view#pako:eNp9VmFv2zYQ_SsH9cuW0klapGsSDAMUR529xLFhqXWLaEho6iRxpkmBpOJ5bf_7QFG2paYt_MU88r073r076nPAVIbBZZALtWEl1RaSq1QCmHpZaFqVMLwdR3dJfJ8GixI1QoWqEgi1QVhwK9GYhdKrNPjboQDC2ew-DR6PjjqbQKvq6CiVfBrDSwhlphXPHveQRXT1HKIk2BJhg0uHpFV1vPG7G6VXx7SqDvjoYzIP45aCWlY6f4bAhmcFWkMg5po7FltqVRdlQ1yVSiJ0eFBmqezdfHYbJu-m88l9GoSVu_MJ_KlUIRAM6ifO0OxDmD3En-6GPgQ-FKrO4Frzpw6kWbogzFYyyLlA89iB30Sf4h78BrespFzCCVwJxVYQW6UbAsqYqqWFFW67DGGSRHHiOcKqgtBaNBZOYCboFsbSYqG53TqGSqsnNEChQFnzfhoc1SSctcFMaHXD7eEWE1qZo6Pu2dn7eNQ6nd0ZOIF3w0njozYlZCj4E-penHEynUeHMJtrHRy4YD1cs5KaQ5Kel2f47j4NmmTlgmrsKHDs6TebAa04ODmh7mTOEPA5jreSEbiqs4yjk0lJNWYwpNqQVCaoNbdK-y2m-RIhHBPQqrYIlaBSclkQEFyuOqW8DpPw_peuf2OVpkVTuutXBK5rTZcCYbr8B5mLZf6awM2HxzT4dd8PYTKK5v4Scyy4klQskNoS9TfwRlA-7FxpZNRYYJSVCC9BU4sg-JrbQ3TTJPS0I2XhfZVR6zOjnlAPbIkDyjXUjd30GnQ03WlrgUunFyiVadxXojawphVQmcFS2QErka0g13Td5YjHSVv1b_rYcWxwabh1QY9QVDBEaVF3sFE4H7Yq6xwAg1Sz0hH4GhsIxz_WS_QxieZ34e19Gkxra3j2nT6OH25vJ97RtEI5d7VuEvQfajXIqKUDjRal5UrCWmUould8GEU7abt_jeSyTKMxaFxBVG25LLqASdRmdRIlcKf0xqv_VjHqXOxq2oXMhzthPKGscUgtvITYal41EovrqlLaZedZCzn0rE3jTBk7UkUToqRiazkzBHJBC0PA1PoJtz1cHN0l808eG6O0uolzSdkKZQaotdK984voKv4w7A2Rv9zwT2otjeUC27I75RAnG2hk86x6frbD74PBH-5pcaZwNgO_HLvlIrr63rLVbBcwTcLu0imyt25U5iz-HwyOv3Nq9yg4W_s0evTDbNRje5gP23hcHK3Np8WfGzc2Ny-660aBfYPTUsfyJQ1UZQdcwgwtbPxcSIMvu7nhvTZ_2-ObUgkcZFhoRCg0z9zpRnx9R_Nh3417rzUKdCJq2ltTJ2Dj4O0g7xN4lextxw2Lewk8wr0VTX4f5kOfzAOJt3nEBpelUisHaqrq9pmgxlxjDkxwlNa9oOLyxfJ1_nq5JMZqtcLLF6_zCzw7I0wJpS9fvEL364ErQW2u9LqF4wUyzPfws4s3p2_e_gS-acZMC85zPGdsD8bzNxen7CdgY91A3mHZ6dvzPTa7ODs_zX-CxX8taklFC89Ol3l-iPu3t2evsosfwJ0iySK6Im0r-fwdtv2nC_GfIGT3HUH8VwDxRSNtofb567KPyTQJSatz4vqFtA3k03U467ROdtJs0nHYa3RPvNhJo03iJEFcX5Gdssiug_YJSWVAgjXqNeVZcBl8TgNb4hrT4DINMsxpLWwafA1IQGur3HsfXFpdIwn8I3fNaaHp2hu__g9YNIf5) to zoom and pan.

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
accounts, Cloud Sync, Buddies, Shared Cars,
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
  class S_LLM,S_HERE,S_MET,S_RC,S_PH,S_SENTRY,S_WEBSVC external
```

## License

WitnessWork © 2023-2026 by Levi Wilkerson is licensed under [Attribution-NonCommercial 4.0 International](./LICENSE)
