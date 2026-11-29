# Android account preferences

[AWAI-181](https://linear.app/kotobalabs/issue/AWAI-181) · Organizer #888 · AwaiSpec v0.1.1

## Setup and settings

The shared Android Home opens account preferences before finishing linked
setup. The existing explicit offline deferral still completes setup after the
Android screen lock is set. Completing deferred linking opens the same native
preferences. Existing linked accounts can use **Account settings** from Awai
Home settings. A missing declaration keeps account-dependent actions restricted.
The PC installer and its storage layout do not participate.

The country picker starts without a selection. It uses ISO country names in the
device language and offers 「国を指定しない（分散型）」 as an explicit
choice. A selection sets a display preference. Country-specific recommendation
or guidance surfaces have no current consumer in this APK.

Before saving, the selected radio button identifies the declaration, and the
screen states that the age group is fixed after saving. On a later visit the
age group is read-only and the country is editable. The **Storage, correction
and deletion** disclosure explains the purpose, local retention and current
deletion boundary.

The Figma proposal covers phone and PC/tablet setup, returning accounts,
settings, retry and the storage disclosure. [AwaiSpec proposal](https://www.figma.com/design/umqCqP5KSjLWh9fhCI1HaN?node-id=932-415) · [Disclosure](https://www.figma.com/design/umqCqP5KSjLWh9fhCI1HaN?node-id=933-441).

## Storage and enforcement

Home derives the local record key from the active Awai account as verified by
the existing signed-link broker and device key. Each Android user or profile
has its own credential-encrypted app sandbox. Records use the no-backup
directory and an atomic file. The first committing save writes both choices.
Later saves require an existing declaration and a country choice. Invalid
age, unknown schema, unreadable storage, and locked devices cannot provide an
age grant. Sign-out and relinking preserve the record for that account. The
format identifies the three-band self-declaration scheme explicitly. This
lets later schemes introduce different bands without interpreting a 13–17
declaration as a narrower age band.

The Store receives an operation decision from a same-Android-user Home
provider that checks the calling package, UID and signer. The provider accepts
only evaluation calls. The existing `itonami-session-v1` response remains
the account proof. Age and country values stay in the native preferences UI
and their private record. App metadata, WebView bridges, logs, export and
sync carry no age or country preference. Android profile removal erases its
sandbox. No individual Awai account deletion lifecycle was found in the
Android setup/account service. Integrating that lifecycle remains open.

Store's display, manually confirmed installs and standing-approved updates
use verified catalog entries and fresh eligibility decisions. Manual
confirmation rechecks the staged version and digest. Existing signer, digest,
version, update-approval, operation declarations and broker-consent checks
still apply where required. A reviewed rule must identify the exact package,
operation, version and artifact digest. A geographic rule also needs current,
independently verified jurisdiction evidence and a matching unexpired reviewed
policy. The eligibility evaluator does not consult the country preference.

Yotei's built-in offline calendar is the all-ages, region-neutral baseline.
Home checks the installed package ID and lack of requested permissions, then
matches the installed APK's version, byte count, digest and single signer to its
bundled approval list. The fixed Yotei v16 approval comes from the verified
Store catalog and nested APK in Organizer #244/e10635. An APK can match this
approval when Home has a different signer. The agenda preview also requires
Android's existing signature permission `READ_AGENDA`. Home omits the preview
when Android denies that permission.

A full build pins the calendar artifact it just built. A separately signed
Home build accepts an already reviewed Yotei artifact through
`--approved-yotei SHA256=APK`. The build checks its exact bytes, signer,
package, version and offline permission surface. Use the final signed
artifact's digest for new approvals. Store verifies the exact bundled
version, digest, size and signer against its signed catalog and checks the
actual APK requests no permissions. Ordinary Android apps outside the Store
catalog retain the existing launcher path.
Other Store apps with unknown classification and Torihiki remain restricted.
Itonami includes access to network, audio, accessibility and other capabilities.
Its general entry and restricted operations need their own review before applying
a baseline rule. No country-specific grants are enabled. The bundled Torihiki
host withholds its display and intercepted requests before network use. Android Settings,
alternate launchers, previously installed independent APKs, sideloading,
other service endpoints, and the separate web Store remain outside these
control points. Application removal and data destruction are outside eligibility
enforcement. Host-side enforcement at the independent service/API and global
launch enforcement require their respective owners. There is no country-policy
grant from the shared Android host in this release.

The Store-to-Home IPC remains same-signer. Split-signature installations
refuse those requests. A future positive account-gated rule needs a reviewed
Store authorization for the actual signing roles and its own positive-path
verification.

## Correction and market qualification

The confirmed flow starts when the user or an authorized parent or guardian
requests review of a mistake, a different primary user, a caregiver request,
or a change of age band. The requester and affected account must be verified
before accepting the request. Acceptance must atomically invalidate old
decisions for that account and restrict age-dependent actions with the minimal
reason “age eligibility unconfirmed.” While review is pending, relinking,
reboot and country changes must retain the hold. A decision needs a dedicated
OS-account privilege and an exact account, request and current-revision match.
Approval applies once atomically. Rejection or cancellation atomically clears
the hold, preserves the declaration and advances the decision revision.
Enforcement must check the current revision immediately before action. Account
deletion must erase the declaration and its pending state together.

The available Android account service has no approved requester-verification,
correction or account-deletion endpoint. The disclosure provides status and
purpose without offering submission. Correction holds, approvals, and
atomic decision revision are release conditions awaiting that owned flow. No
administrator mutation, retry reset, birth date or ID collection, timestamp
inference or automatic age promotion is present. Provider-side confirmations
and Shinshi's separate consent remain independent of the local declaration.

Market launch remains tracked in [AWAI-4084](https://linear.app/kotobalabs/issue/AWAI-4084)
with Legal #345. California's four bands, safe statutory signal API and
correction UI review, and Brazil's verification, age signal and guardian
supervision are outstanding. Covered features and markets require review of
the source-built image distribution, licensing, operator role and data flows
through the appropriate local legal review.
