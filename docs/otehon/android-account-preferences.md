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

The selected radio button identifies the declaration. On a later visit the
saved group is selected and the person can choose another one or use **Remove
age group**. Both ask for the Android screen lock at that moment; an unlocked
device alone is not enough, and cancelling the prompt changes nothing. The
**Storage, correction and deletion** disclosure explains the purpose, local
retention and what a removal erases.

States of the settings dialog since 2026-12-25:

| State | Age group | Actions |
| --- | --- | --- |
| Never declared, or removed | three choices, none selected | Save |
| Declared | three choices, the saved one selected | Save, Remove age group |
| Remove | confirmation names what is erased and that apps are limited until the next declaration | Remove, Cancel |
| Screen lock refused | unchanged, dialog stays open | Save, Remove age group |

States added on 2027-01-01, for a PC that is slow or was just restarted:

| State | What the person sees | Actions |
| --- | --- | --- |
| Settings open, the account is still being checked (longer than 0.5 s) | "Reading your account settings…" | Close |
| Saving | "Saving…"; Home waits up to 20 s and tries once more by itself | Save is off until it ends |
| The check did not end in time | nothing was saved, keep the device unlocked and press Save again; the choice stays | Save, Cancel |
| An app is tapped and the record is not read yet | Home is still reading; the app opens when it is done | Close |
| The record could not be read | the age group is unchanged, keep the device unlocked | Try again, Close |
| Linking on a PC whose own browser is still closed | the QR code at once, no "approve in this device's browser" | Set up later |

On a PC the account settings open right after the account is linked, before the
rest of the setup. An account link lasts 30 days. The record of the age group
stays when the link ends.

### Age group without an account (proposal, AWAI-181, not decided)

A person can state the age group on this device without an account. It is kept in
the same private folder as the records of the accounts, under a key that no
account can have. The screen lock is asked before it is set, changed or removed.
Nothing is sent.

| State | What counts |
| --- | --- |
| No account | the device's age group |
| An account is linked | the younger one of the device's and the account's; when only one was stated, that one |
| The link ended by time | as before the end; only what needs the account stops, and Home says so once, when it next comes to the front, and offers to link again |
| The proof of the account fails | nothing, every app under the rule stays closed |
| No screen lock | nothing; the text asks for a screen lock first |

The first age group of an account is saved without the screen lock when the device
has none or has the same one: the person has just approved the link with the
passkey. When the device has another group, the lock is asked.

Linking an account therefore never opens more by itself. A change in the dialog
writes the account's record and, if there is one, the device's, so that an old
statement does not hold a new one back. Removing the age group erases both. Home
has no button to remove an account yet; the one that adds it must also delete
`last-account`, so that the group stated with that account stops to count.
The Store still needs a linked account, and it uses the younger age group too.

| State | What the person sees | Actions |
| --- | --- | --- |
| An app is tapped, no age group | set the age group, no account needed | Set age group, Close |
| Age group of this device | three choices, stays on this device | Save, Remove age group, Cancel |
| The link ended by time, once | apps open as before, link again for the Store | Link account, Close |

The states since 2026-12-25 are not in Figma yet: the account used for this work
can only view the file, and cannot make a new one.

The Figma proposal covers phone and PC/tablet setup, returning accounts,
settings, retry and the storage disclosure. [AwaiSpec proposal](https://www.figma.com/design/umqCqP5KSjLWh9fhCI1HaN?node-id=932-415) · [Disclosure](https://www.figma.com/design/umqCqP5KSjLWh9fhCI1HaN?node-id=933-441).

## Storage and enforcement

Home derives the local record key from the active Awai account as verified by
the existing signed-link broker and device key. Each Android user or profile
has its own credential-encrypted app sandbox. Records use the no-backup
directory and an atomic file. The first committing save writes both choices.
Later saves require an existing declaration and a country choice. A correction
or removal also names the declaration that was on the screen and is refused if
the record changed since. A removal erases the age group and country of that
account only. Invalid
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
sandbox. Deleting an Awai account does not yet erase this record; the
person can remove it in the dialog.

Store's display, manually confirmed installs and standing-approved updates
use verified catalog entries and fresh eligibility decisions. Manual
confirmation rechecks the staged version and digest. Existing signer, digest,
version, update-approval, operation declarations and broker-consent checks
still apply where required. A reviewed rule must identify the exact package,
operation, version and artifact digest. A geographic rule also needs current,
independently verified jurisdiction evidence and a matching unexpired reviewed
policy. The eligibility evaluator does not consult the country preference.

### Opening an app from Home (AWAI-181, decided 2026-12-24)

One rule, `LaunchRule`, decides for every way to open an app from Home:

| App | 18 and over | Under 18 | Not declared, or the age group cannot be read |
| --- | --- | --- | --- |
| In Awai's app list and part of the signed system image | opens | opens when its approved age class allows it | opens when its approved class is all ages |
| In Awai's app list, installed later | stays closed | stays closed | stays closed |
| The browser of the Android base (`org.lineageos.jelly`) | opens | stays closed | stays closed |
| Any other Android app | opens | opens | opens |

The browser of the base shows the same web as Awai's own browser, so `LaunchRule`
judges it too. It has no row in `reviewed-age-classes.json`: without an approved
class a minor does not open it, and an adult does. This is about opening the
browser itself. A web link, also the one that links an account, still goes to a
browser without this question.

Android keeps the image's signer for every update of a system app, so an update
does not change the first row. A closed app is explained in one sentence, with a
button to the account settings when declaring the age group helps. Home holds the
declared group in memory only, forgets it before the record or the linked account
changes, and reads it again before it refuses anybody. An unknown value opens
nothing. Android keeps the record closed until the first unlock after a start, so
Home reads it at that unlock. An app that was tapped before the answer was there
opens when the answer allows it, at most 45 seconds later and only while the
device is unlocked. The classes are the rows of `android/home/reviewed-age-classes.json`. Each
row is a proposal (`approval: null`) and changes nothing until the owner approves
it in AWAI-181.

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
Other Store apps with unknown classification and Torihiki remain restricted for
installing and updating.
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

## Correction, removal and market qualification

The person at the device corrects or removes a declaration in the native dialog
after confirming the screen lock. Every evaluation reads the record again, so
the Store follows the new state with its next decision: a lower group gives
`AGE_RESTRICTED` where it applies, a removed one gives `ACCOUNT_REQUIRED`.

The screen lock shows that the request comes from someone who can unlock the
device. It does not show who that is. Someone who knows the lock can raise the
group, as they could on the first declaration, because it is self-declared and
no identity is checked. A review by a parent or guardian, with a hold while it
is pending, needs an owned account service that can verify the requester; none
exists. No birth date or ID collection, timestamp inference or automatic age
promotion is present. Provider-side confirmations and Shinshi's separate
consent remain independent of the local declaration.

Market launch remains tracked in [AWAI-4084](https://linear.app/kotobalabs/issue/AWAI-4084)
with Legal #345. California's four bands, safe statutory signal API and
correction UI review, and Brazil's verification, age signal and guardian
supervision are outstanding. Covered features and markets require review of
the source-built image distribution, licensing, operator role and data flows
through the appropriate local legal review.
