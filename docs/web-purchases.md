# Web purchases

How WitnessWork on the web sells Supporter subscriptions and Tips, and how
phones and the web agree on who is a Supporter. The decision is
[ADR 0041](./adr/0041-web-purchases-through-revenuecat.md). Who counts as a
Supporter is [ADR 0014](./adr/0014-supporter-status-rule.md). How ww-api learns
it is [ADR 0029](./adr/0029-supporter-status-on-the-server-account.md) and
[Supporter status](./accounts-protocol.md#supporter-status). Which RevenueCat
customer an account uses is [ADR 0040 §7](./adr/0040-sync-is-free-and-cloud-sync-carries-photos.md).

## How the web sells

The web sells through **RevenueCat Billing**, with our own Stripe account as
the payment gateway. We are the merchant of record. Checkout is RevenueCat's
hosted **Web Purchase Link** page on `pay.rev.cat`, so no RevenueCat or Stripe
script ever runs on the app's origin (ADR 0037 §5).

- **The SDK.** The web uses `react-native-purchases` in browser mode, as the
  phones use it natively. `CustomerProvider` configures it with
  `EXPO_PUBLIC_REVENUECAT_WEB_API_KEY` on the web. Prices come from
  `getOfferings()`, and status from `getCustomerInfo()`. Both are plain
  requests to RevenueCat's API (`api.revenuecat.com`), which the CSP's
  `connect-src` allows.
- **Never `purchasePackage` on the web.** In browser mode it renders Stripe's
  checkout inside the app. Buy opens the Web Purchase Link instead. The CSP's
  `script-src` doesn't allow Stripe, and both `beta` and `production` enforce
  CSP (`"csp": "enforce"` in `config/web-environments.json`; only `local` is
  report-only), so a mistaken call is blocked without loading anything.
- **Store-only calls** throw "not supported on web platform", so the web never
  makes them:
  - `syncPurchases`;
  - `showManageSubscriptions`;
  - `invalidateCustomerInfoCache`;
  - `getProducts` and `getStorefront`;
  - `getPromotionalOffer` and `purchaseDiscountedProduct`, used for Supporter
    Pause;
  - the Customer Center.

  `restorePurchases` only returns the customer info, so the web offers no
  Restore Purchases: purchases follow the account.

### Products, entitlements and offerings

Every App Store product has a web twin in the production RevenueCat Billing
config, and in the Beta sandbox config. The development config mirrors its own
project's catalog instead (see
[Configs and keys per environment](#configs-and-keys-per-environment)):

| App Store product    | Web product              | Type                                | Offering / package           |
| -------------------- | ------------------------ | ----------------------------------- | ---------------------------- |
| `jwtime_<n>_1mo`     | `web_jwtime_<n>_1mo`     | Auto-renewing, 1 month              | `Monthly $x` / `$rc_monthly` |
| `jwtime_<n>_1yr`     | `web_jwtime_<n>_1yr`     | Auto-renewing, 1 year               | `Annual $x` / `$rc_annual`   |
| `jwtime_<n>_oneTime` | `web_jwtime_<n>_oneTime` | Consumable, so a User can tip again | `One Time $x` / `One Time`   |

Each offering holds one package, at the same USD price as its App Store
product (in development, its Test Store product). Like the stores, web products have no trial, introductory offer or
grace period.

- **Ids.** Web ids differ from store ids because RevenueCat's REST v1
  `subscriptions` map is keyed by product id, and ww-api reads it (ADR 0014).
- **Names.** Checkout and receipts show "WitnessWork Supporter (Monthly)",
  "WitnessWork Supporter (Annual)" and "WitnessWork Tip". Stripe accepts tips
  for a service provided, not donations, so web names never say donate or
  donation.
- **Entitlements.** Each web product is attached to the same entitlement as
  its App Store twin: subscriptions to `Monthly Donator`, Tips to
  `One Time Donator`. ADR 0014's rule covers them: a web subscription is in
  `activeSubscriptions` under its `web_` id, and a Tip is a non-subscription
  transaction.
- **Offerings.** Each web product is attached to the same package, in the same
  offering, as its App Store twin. So `getOfferings()` on the web has the same
  offerings and packages as on a phone, and the paywall code is shared.
- **Prices** are USD only for now. Outside the US and Canada, RevenueCat
  Billing prices include tax, like the stores' prices.
- **Changing the catalog.** A new store product needs its web twin, the same
  entitlement and the same package, in the production config and the Beta
  sandbox config, and in the development config for any product WitnessWork
  Dev's offerings sell.
  RevenueCat Billing can't edit a price: make a new product and swap it into
  the package.

### Configs and keys per environment

A Stripe sandbox needs its own RevenueCat Billing config, so there are three,
each in the RevenueCat project its builds and worker already use (ADR 0067):

| Build                   | RevenueCat project | Config                          | Stripe                        | Key        |
| ----------------------- | ------------------ | ------------------------------- | ----------------------------- | ---------- |
| Development (localhost) | WitnessWork Dev    | `WitnessWork Web (Dev Sandbox)` | A Stripe sandbox, test cards  | `rcb_sb_…` |
| Beta                    | WitnessWork        | `WitnessWork Web (Sandbox)`     | A Stripe sandbox, test cards  | `rcb_sb_…` |
| Production              | WitnessWork        | `WitnessWork Web`               | Our Stripe account, live mode | `rcb_…`    |

- **One project per environment.** A purchase shows on another device, and on
  ww-api, only inside its own RevenueCat project. Development phone builds
  (Test Store keys) and the local development worker use WitnessWork Dev, so
  the development web config lives there too, and a sandbox web purchase on
  localhost reaches a development phone and the local worker. Beta and
  production phones and the Beta and production workers use WitnessWork, so
  the Beta and production web configs live there.

- **Sandbox in development and Beta, live in production.**
  `webBillingFor(variant)` (`src/lib/webBilling.ts`) names the mode. A
  sandbox build (development, Beta) keeps only `sandbox/…` links, and a
  RevenueCat Billing sandbox subscription counts toward its Supporter status.
  A live build (production) keeps only live links and ignores sandbox web
  purchases. The workers match: `REVENUECAT_COUNT_WEB_SANDBOX` is on for the
  development and Beta workers only (ADR 0014, ADR 0067). So testers buy on
  Beta web with Stripe test cards, as Beta phone testers buy in the stores'
  sandboxes.
- **Where a development build gets them.** `EXPO_PUBLIC_REVENUECAT_WEB_API_KEY`
  and `EXPO_PUBLIC_REVENUECAT_WEB_PURCHASE_LINKS` come from `.env` or
  `.env.local`. When either is empty, a `local` web build reads it from
  the 1Password Agents vault item `RevenueCat web billing sandbox (Dev project)` (the
  `revenueCatWebItem` in `config/web-environments.json`), so a clean checkout
  doesn't build a paywall with no key. Without both, or when the key isn't
  `rcb_sb_…` or no link is `sandbox/…`, the build warns and goes on. Beta and
  production use their own env files and never read that item. A Beta build
  checks its values the same way and warns. A production build stops when its
  key is a sandbox key or any link is a sandbox link. See
  `docs/web-hosting.md`.
- **Each config mirrors its project's catalog.** The production and Beta
  configs each have a web twin of every store product. The development config has one for each
  product WitnessWork Dev's offerings sell, which are Test Store products with
  their own prices. Every twin is attached to the same entitlement and package
  as its store product.

### A build without RevenueCat Billing

A Beta or production build made before RevenueCat Billing is set up has no
`EXPO_PUBLIC_REVENUECAT_WEB_API_KEY`, or no Web Purchase Links. Its paywall
doesn't fail to load prices: it keeps the benefits and, in place of prices and
Buy, says buying on the web is coming soon and points to the app stores, like
the region notice. It needs nothing else: the paywall sells once a build
carries both values. Supporter status comes from ww-api meanwhile (see
[Supporter status and managing on the web](#supporter-status-and-managing-on-the-web)).

## Which RevenueCat customer the web uses

The web is the **account's** RevenueCat customer: the app user id kept in the
account's encrypted sync data (ADR 0040 §7, ADR 0041 §4). Every device that
unlocks the account is the same customer, so a web purchase shows on the
User's phones as soon as they refresh customer info, and a phone purchase
shows on the web.

- **Where the id comes from.** A web-only account creates the id, and a
  browser joining an account adopts the one in its sync data, under the same
  rule as phones (ADR 0040 §7, ADR 0011).
- **Buy waits for a settled id.** Buy opens checkout only as the customer the
  account's devices agree on, and only as that id. The id is settled
  (`src/lib/settledRevenueCatId.ts`) once all of these hold:
  - this browser has an account session;
  - a complete Cloud Sync pull happened this launch (`cloudSyncPullSettled`,
    docs/web-storage.md "The complete pull"), so the peers' claims it read are
    all of them. An empty account, or one holding only this browser's slot,
    counts;
  - `AccountProvider` reconciled against that pull's claims, after the pull,
    and finished any adoption it decided, `Purchases.logIn` included;
  - RevenueCat is logged in as the id it kept, and ww-api would accept that id
    (`toRevenueCatAppUserId`), never RevenueCat's anonymous
    `$RCAnonymousID:…`: Web Purchase Links need an identified customer.

  A web-only account settles on its own claim. A browser that adopts another
  device's claim settles on it once `logIn` succeeds; a failed `logIn` settles
  nothing. An entitled browser beside an entitled phone keeps its own id (ADR
  0011), and settles on it. Without a RevenueCat key or SDK nothing settles.

  The id unsettles, until reconcile passes again, when a pull brings other
  claims, when the account id changes, and on a reset: an account-key change,
  leaving the account, or signing out. A pull with the same claims keeps it.
  An incomplete pull's claims, which may miss a slot it couldn't open, never
  settle it; the next complete pull does. A pull that started before a reset
  hands over no claims. Only the web reconciles on every complete pull; phones
  reconcile when the claims change, as before.
  Until it settles, the price says why in place of a working Buy: "Sign in to
  buy on the web", with a Sign In button, or that the account is getting ready
  to buy, while the pull and reconcile run. Only a development tab opened
  without an account (Create an Account, until web sign-up) can be without a
  session; Sign In forgets that choice and reloads into web sign-in.
  - **Development builds** (localhost) skip the session and
    settled-id checks and buy as the customer the browser is logged in as, so
    sandbox checkout stays testable without an account. Beta and production
    never skip them. On localhost, `?dev_buy_gate=1` keeps both checks, so the
    web specs can see the production gate.

- **The web links its customer to the account** (ADR 0029), as phones do, and
  again after every checkout return.
- **The id is never taken from a URL.** The return page's `app_user_id` is
  only removed. The web never logs in to RevenueCat with an id it was handed
  in a link. Otherwise a crafted link could make a User's purchases land on
  someone else's customer.
- **The id is never shown, logged or sent to analytics.** It reaches only
  RevenueCat (the SDK and the checkout URL) and ww-api.

## Links

Buy on a price opens:

```text
https://pay.rev.cat/<link>/<app user id>?package_id=<package id>&hide_back_button=true&skip_purchase_success=true
```

`<link>` is used as it is. The app user id and every query value are
URL-encoded; package ids can hold spaces (`One Time`).

- **One link per offering.** RevenueCat allows one Web Purchase Link per
  offering in a config, and it redirects to one URL. `<link>` comes from
  `EXPO_PUBLIC_REVENUECAT_WEB_PURCHASE_LINKS`, one line of JSON keyed by
  offering identifier:

  ```json
  { "Monthly $3.99": "<link>", "One Time $4.99": "<link>" }
  ```

  A sandbox link is `sandbox/<token>`. The web hides every price whose
  offering has no link. When a view (Monthly, Annual or Tips) has none left,
  it says so, as when there are no offerings.

- **Where checkout returns.** Each config's links return to one host: the
  development config to `http://localhost:8081`, the Beta config to
  `beta.app.witnesswork.app`, the production config to
  `app.witnesswork.app`. A build on another origin than its config's host adds
  `utm_content=<return key>` to the link, and RevenueCat passes `utm_*`
  parameters through to the redirect (see the return page). No build does
  that today.

- **Opening the link.** Buy builds the URL when it's pressed and opens it in
  the same tab with `location.assign`. The URL is never written into the page
  (no `href` or other attribute), so session replay and autocapture can't
  record it. The app's `Referrer-Policy: no-referrer` keeps the referrer out.
  The app's own state is already saved on the device, so leaving the page
  loses nothing.
- **Each link's settings in RevenueCat:**
  - package selection: the default page, which `package_id` skips;
  - success: redirect to the return page on the config's host, with the
    offering's `tier`;
  - returning customers: allowed to make another purchase, so a Donor can
    still subscribe and tip again.
- **Checkout** asks for the buyer's email for the receipt, and their full
  billing address (address collection is **Always**), so Stripe knows the
  billing country. Stripe and RevenueCat keep the email; the app never sees or
  stores it (ADR 0041 §6). Receipts and lifecycle emails come from RevenueCat
  under WitnessWork's name, and each one links to RevenueCat's customer
  portal.

## The return page

`/supporter/thank-you?tier=supporter|tip`. The link's success redirect sets
`tier`. RevenueCat appends `app_user_id` and any `utm_*` parameter the checkout
link had.

1. **The ids leave the address first.** The web entry removes `app_user_id`,
   and any other id RevenueCat may add (`redeem_url`), with
   `history.replaceState`. This runs before the app mounts and before
   analytics, session replay or error tracking start, so none of them sees the
   id. The removed `app_user_id` is kept in memory for step 4 only, and never
   saved.
   - **Analytics as a backstop.** The analytics client also drops these
     parameters from any URL it sends (`$current_url`, `$referrer`,
     `$initial_referrer`, and element `href`s), and keeps only the origin of a
     `pay.rev.cat` URL.
   - **What stays.** The checkout page's own entry in the browser's history
     holds the id in its path, and the app can't remove it. That's the
     known-id trade-off ADR 0029 §2 accepts.
2. **It forwards a checkout that started elsewhere.** When `utm_content` is a
   return key, the web entry replaces the page with the return page on that
   key's origin, carrying only `tier` and `forwarded=1` (which that origin's
   entry removes, and analytics counts), before the app mounts. The keys are a
   fixed list in the app, never an origin read from the URL:
   - `beta` → `https://beta.app.witnesswork.app`, in production builds only.
     It serves checkouts that started on Beta while Beta web used the
     production config (ADR 0067).

   Development and Beta builds have no key: their configs return straight to
   `http://localhost:8081/supporter/thank-you` and
   `https://beta.app.witnesswork.app/supporter/thank-you`.

3. **It checks the purchase.** It asks RevenueCat for the customer info again,
   bypassing any copy the SDK keeps, then forces the account link
   (`ensureRevenueCatLinked({ force: true })`). It shows the thank-you screen
   for the tier once customer info confirms it:
   - `supporter`: the User is a Supporter under ADR 0014;
   - `tip`: a non-subscription transaction from after checkout opened. Buy
     records only the time and the tier on the device; no id.

   Until then, it retries a few times and then says the purchase is still
   being confirmed, with Retry. It never suggests buying again. It forgets
   the device's checkout record once it confirms.
   - **No tier it can name** (missing or unknown): it never claims a purchase.
     It confirms only what customer info shows, a Supporter or a web Tip from
     after checkout opened, and names that. Otherwise, signed out or not, it
     says it couldn't find a purchase here, with Back.

4. **Another customer, or none.** The page never switches customers. A
   purchase the first check confirms, for this browser's customer (or with no
   `app_user_id` to compare), is confirmed whatever the account link says;
   these apply only otherwise.
   - **Signed out or locked** (an installed web app whose checkout returned in
     the browser, which has its own storage): it says the purchase is
     complete, and to go back to WitnessWork to see it. The installed app
     refreshes customer info when the User returns to it.
   - **A different customer.** The removed `app_user_id` isn't the customer
     this browser is logged in as, because checkout started in another
     browser or under another account. It says the purchase is on the
     account that started checkout.
   - **A forwarded return** has no `app_user_id`, so it skips this check and
     confirms from customer info alone.

## Countries the web doesn't sell to

We're the merchant of record, and EU and UK VAT apply from the first sale, as
do other countries' taxes on digital sales, so the web doesn't sell there
(ADR 0041 §3). It checks twice: the paywall checks
the visitor's country, and Stripe checks the card and billing country.

- **The paywall.** Visitors whose country is in the list see a notice instead
  of web prices and Buy buttons. It points them to WitnessWork in the App
  Store and on Google Play, where the stores sell and handle tax. The benefits
  still show.
- **The location** is the visitor's country and province as Cloudflare sees
  them: `country` and `regionCode` in ww-api's `GET /app/v1/config`, read
  once per launch and shared with the app's own config check. When the config
  can't be read in 5 seconds, or has no `country` (an older worker), the
  country comes from `loc=` in the app origin's `/cdn-cgi/trace`, with no
  province. The app's static Worker stays file-only (ADR 0037 §3). Session
  replay's EU and UK opt-in uses the same country (ADR 0043). On `localhost`,
  a development build can force a country or province to test the notice
  (`?dev_country=GB`, `?dev_country=CA-MB`).
- **An unknown country** (no answer, Tor's `T1`, or Cloudflare's `XX`) gets
  the prices. Stripe's check still stands behind it.
- **An unknown province** in a country with blocked provinces (Canada) gets
  the notice, since Stripe has no province check to stand behind it.
- **Countries with a registration threshold** stay open. We review sales
  against those thresholds and register or block before reaching one.
- **Stripe** blocks payments whose card country or billing country is in the
  list. It uses a Radar country list and two block rules, on the Stripe
  account behind each RevenueCat Billing config. Custom Radar rules need
  Stripe's paid Radar plan on that account. Checkout always asks for the
  full billing address, so the billing country is known. A blocked checkout
  fails at payment, before any charge. Setup checks in the sandbox that the
  rules also stop a renewal, and a card changed in the customer portal.
- **The list** is two constants in the app, countries and provinces,
  mirrored by the Radar list (countries only) and by the terms page's list
  (`services/marketing/src/lib/noWebSaleCountries.ts`). Change them together,
  and bump the Terms' Updated date. Tests in the app and in
  `services/marketing` (which services CI runs before the site deploys) fail
  when the two lists differ. It holds:
  - the EU-27: `AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL
PT RO SK SI ES SE`;
  - the UK (`GB`) and the EEA/EFTA countries: Iceland (`IS`), Liechtenstein
    (`LI`), Norway (`NO`), and Switzerland (`CH`);
  - `IM` and `MC`, which are inside the UK and French VAT areas;
  - the EU regions with their own codes, `AX GF GP MQ MF RE YT`. They're
    outside the EU VAT area, but blocking them keeps the rule simple;
  - the countries that tax digital sales from the first sale: `AL AO AM AW BS
BH BD CM CL CO GE GH GN IN CI KZ KE KG LA MR MX MD ME MA MK OM PE RU SA SN
RS KR TJ TZ TR AE UY UZ VN`;
  - Manitoba and Saskatchewan, `CA-MB` and `CA-SK`, which tax digital sales
    from the first sale. The rest of Canada stays open.

  Jersey (`JE`) and Guernsey (`GG`) are outside the UK VAT area, and aren't
  in the list.

- **Provinces are the paywall's check alone:** Radar blocks card and billing
  countries only, so Stripe doesn't check Manitoba and Saskatchewan. We
  accept that limit: the paywall blocks both provinces, and blocks Canada
  whenever it can't tell the province.
- **The terms page** names the list from that module: the EU-27 as "the
  European Union", the rest alphabetically.

## Supporter status and managing on the web

- **Status.** `useIsSupporter` applies ADR 0014's rule to the web's customer
  info, exactly as on phones. A web subscription counts because it's in
  `activeSubscriptions`. ww-api's answer for the account is the fallback when
  RevenueCat can't be reached (ADR 0040 §7), and the only source in a build
  without RevenueCat Billing's key. The web reads it again when a peer's
  claim disagrees with it, when it expires, and every 15 minutes while the
  tab is open ([when it's read](./icloud-sync.md#one-revenuecat-customer-per-account)).
- **Manage** opens `customerInfo.managementURL` in a new tab:
  - for a web subscription, RevenueCat's customer portal (cancel, payment
    method, receipts);
  - for an App Store or Google Play subscription, that store's subscriptions
    page.

  A grant with nothing to manage (a promotional grant or `Lifetime Supporter`)
  has no `managementURL`, so Manage is hidden.

  Supporter Pause is a store feature and isn't offered for web subscriptions.

- **Refunds.** Buyers can't refund themselves in the portal. We refund from
  the RevenueCat dashboard when a User asks support. Refunding a
  subscription's latest payment, or a Tip, ends what it unlocked right away.

## What phones must never do

App Store rules (3.1.1(a), 3.1.3) and Google Play's Payments policy don't let
an app steer buyers to another way to pay. The phones honor web purchases,
which 3.1.3(b) allows because everything sold on the web is also sold in the
app. They never point to the web checkout:

- **No mention** of buying on the web, web prices or the web checkout in the
  iOS or Android app: not on the paywall, in Settings, in notifications or
  toasts, in the tray, or in shared copy. Web-only strings are never rendered
  on a phone.
- **No links or buttons** to `pay.rev.cat`, to the web paywall, or to
  RevenueCat's customer portal. Phones never deep-link to `/supporter/*` on
  the web app. To manage a subscription they open only their own store's
  subscriptions page, never `customerInfo.managementURL`, which can point at
  the customer portal.
- **Pages phones link to** (the website, the privacy policy, Help Center
  pages) carry no web Buy button and no web prices.
- **No price comparisons** between the web and the stores, and nothing in the
  store listings, What's New, or Updates notes about buying on the web.
- **A web subscription on a phone** shows as Supporter status only. The phone's
  Manage Subscription sheet lists only that phone's store's subscriptions
  (`manageableSubscription`), so it offers nothing for a web one.
- **Help Center answers about web purchases** are marked web-only, because
  the in-app Help Center runs on phones too. A web subscriber manages it from
  the web, or from the link in any RevenueCat receipt email.
- **Phones keep selling through the stores** and never through RevenueCat
  Billing.

Apple allows link-outs on the US storefront. We don't use that.

## Analytics

The paywall's existing events run on the web with `platform: 'web'`. The web
adds:

- the checkout opening, with the tier, billing, product and price;
- the return, with the tier, and whether customer info confirmed it, was still
  pending, or came back to another customer;
- the EU and UK notice being shown;
- the coming-soon notice being shown, in a build without RevenueCat Billing.

Events never carry the app user id, the link, or the buyer's email.
[`analytics.md`](./analytics.md) lists them under "Paywall and Supporter".

## Help Center

All of these are web-only (`platforms: [web]`):

- buying a subscription or Tip on the web;
- why EU and UK visitors buy in the app stores;
- managing or cancelling a web subscription, through the customer portal;
- refunds, through support;
- web purchases following the account to the User's phones.
