---
status: accepted
supersedes: [0027]
---

# Android distribution and account verification

## Context

Publishers may be unable to get WitnessWork from Google Play. Some of their
phones still have Google Play services. Others cannot obtain a Play Integrity
token at all. Requiring a second Android application ID or a different signer
would strand local records when someone changes distribution channels.

## Decision

Distribute Google's universal phone APK with the production package and Play
app-signing certificate. Check both, the launch activity, the architectures and
the version before attaching the APK to the corresponding GitHub release. The
watch shares the package and signing certificate. Reject watch artifacts.
After verifying the uploaded digest, advance the website's version and version
code together.

Use the installer reported by Android only to choose an update destination.
Google Play installations keep updating through Play. Direct installations
can follow GitHub releases with Obtainium or use a daily check and the website.
The app hands installation to the browser and the system installer. There is
no package installation permission in the shared binary. Older versions
without installer information retain their existing behavior.

Keep Play Integrity as the first choice. When the Play Store or Play services
are missing, an interactive account action can ask for a security check if
the API advertises support. A failed integrity verdict does not offer this
option. The API assumes any client can request the alternative flow.

The account key signs the session request as in ADR 0027. The verification
page gets an opaque, expiring challenge bound to that key. The API checks
Turnstile's hostname, action and challenge, consumes the challenge once and
applies the same registration and recovery limits as the web. The existing
device-only store protects session credentials with Android Keystore.

## Consequences

A Turnstile result provides bot mitigation only. The server retains a
separate session type through refreshes, presents the device as Android,
and refuses to let it approve a browser login or send an account handoff.
As with web recovery, a fresh signed sign-in allows five minutes for passkey
setup and other sensitive operations. Refreshing or renewing never extends
that window. Existing account quotas still apply.

These sessions depend on connectivity and a working WebView during setup.
They do not provide Google Drive, Play Billing, or Google push services on
phones that lack them. The API can turn off new Turnstile sessions without
affecting existing sessions or web verification.
