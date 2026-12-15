# Two — a private space for two

[![React Native](https://img.shields.io/badge/React_Native-Expo_Router-20232A?style=for-the-badge&logo=react&logoColor=61DAFB)](https://reactnative.dev/)
[![Supabase](https://img.shields.io/badge/Backend-Supabase-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white)](https://supabase.com/)
[![Android](https://img.shields.io/badge/Android-3DDC84?style=for-the-badge&logo=android&logoColor=white)](https://www.android.com/)
[![Status](https://img.shields.io/badge/Status-Not_Yet_Deployed-orange?style=for-the-badge)]()
[![License](https://img.shields.io/badge/License-MIT-green?style=for-the-badge)](LICENSE)

A small Android application for exactly two people: a private one-to-one chat and a shared calendar, backed by a hosted Supabase project on the free tier.

**Status:** complete application source, database migrations, Row Level Security policies, automated unit tests, and pgTAP database tests. It has not been run against a live Supabase project or on physical devices from this environment — see [What has and has not been verified](#what-has-and-has-not-been-verified).

## Table of Contents

- [Features](#features)
- [Overview](#overview)
- [Security Model](#security-model)
- [Zero-Cost Assessment](#zero-cost-assessment)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [Getting Started](#getting-started)
- [Usage](#usage)
- [Configuration and Environment](#configuration-and-environment)
- [Contributing](#contributing)
- [License](#license)

## Features

- Private one-to-one chat between exactly two people — no groups, no third member possible
- Shared calendar with events, including private events the partner never sees
- Notes and checklists, shared with your partner
- Local-first: messages and events are written to encrypted on-device SQLite (SQLCipher) first, then synced through Supabase
- Offline support — messages and event edits made offline are queued in an outbox and synced when the connection returns, without duplicates
- Delivery and read receipts: a single check when the server confirms a message, a double check when your partner's phone has synced it, and a highlighted double check once they have opened the chat
- Stickers: built-in emoji packs (love, animals, everyday, reactions) plus custom image stickers stored in a private bucket only your space can read
- Push notifications for new messages via an Edge Function, showing the sender's display name and the message text (a sticker message shows a generic sticker label instead of the sticker itself)
- Local event reminders that fire with no network
- Invitation codes: a 64-character hexadecimal code (two concatenated UUIDs), shown once, expiring in 48 hours, revocable; only its SHA-256 hash is stored

## Overview

### Architecture

```
┌──────────── Android phone A ────────────┐        ┌──────────── Android phone B ────────────┐
│                                          │        │                                          │
│  Expo Router screens                     │        │  Expo Router screens                     │
│        │                                 │        │        │                                 │
│  Repository layer (SQLite)               │        │  Repository layer (SQLite)               │
│        │                                 │        │        │                                 │
│  ┌─────▼──────────┐   ┌───────────────┐  │        │  ┌─────▼──────────┐   ┌───────────────┐  │
│  │ SQLite(SQLCipher)│  │ outbox queue  │  │        │  │ SQLite(SQLCipher)│  │ outbox queue  │  │
│  └────────────────┘   └───────┬───────┘  │        │  └────────────────┘   └───────┬───────┘  │
│                               │          │        │                               │          │
└───────────────────────────────┼──────────┘        └───────────────────────────────┼──────────┘
                                │  HTTPS (anon key, RLS enforced)                   │
                                ▼                                                    ▼
            ┌──────────────────────────────────────────────────────────────────────────┐
            │  Supabase (hosted, free tier, always on, not your hardware)              │
            │                                                                          │
            │  Postgres + RLS ── SECURITY DEFINER RPCs (writes)                       │
            │  Realtime ──────── hint only, delivery not guaranteed                   │
            │  Edge Function ─── notify-partner → Expo Push API                       │
            └──────────────────────────────────────────────────────────────────────────┘
```

### Why not peer-to-peer

Direct P2P fails three of the requirements:

| Requirement | Hosted backend | P2P |
|---|---|---|
| Sync while one phone is offline | Server holds the row | Impossible — no third party stores it |
| Notifications while the app is closed | Edge Function → Expo Push | Needs an always-on relay |
| Works across mobile networks / CGNAT | Public HTTPS endpoint | Needs STUN/TURN relay |

A hosted free tier is the always-on third party. No device you own needs to be powered on. That is the distinction that satisfies "no personal server".

### The synchronisation model

Local-first, with the server as the authority:

1. A message or event is written to SQLite **and** to the outbox in one `withExclusiveTransactionAsync` transaction — it can never appear in the UI without being queued for sync.
2. The outbox drains through an idempotent RPC. The primary key is a client-generated UUID, so a retry after a timeout upserts the same row instead of creating a duplicate.
3. A pull loop reconciles against the server on launch, on foreground, every 30 seconds while active, and whenever a Realtime event arrives.
4. **Realtime is a hint, never a transport.** Delivery is best-effort, and under RLS `payload.old` carries only the primary key — conflicts are resolved by re-fetching the row and comparing `updated_at`, never from the event payload.

### Honest message states

Two separate signals describe a message. The local sync status says what this device knows:

| State | Meaning |
|---|---|
| `pending` | Stored on this device, not yet confirmed by the server (clock icon) |
| `sent` | The server confirmed the row is persisted (single check) |
| `failed` | Retryable failure, shown with a retry control |

Once a message is `sent`, two receipts from your partner's phone refine it:

| Receipt | Meaning |
|---|---|
| Delivered (double check) | Your partner's phone pulled the message during sync and marked it delivered (`mark_messages_delivered`) |
| Read (highlighted double check) | Your partner opened the chat (`mark_messages_read`) |

A successful push ticket is still not proof of anything: receipts are set by the recipient app after it syncs, never by the push pipeline.

## Security Model

**End-to-end encryption is not implemented.** The Supabase project operator, and anyone with database or administrative access, can technically read message content and sticker images.

What is implemented:

- TLS for all network traffic
- Encryption at rest by the database provider
- **SQLCipher** on the device — a lost phone does not expose a plaintext chat database
- Strict RLS on every table, with grants reviewed separately from policies
- All writes go through `SECURITY DEFINER` RPCs that re-validate membership and sender identity themselves
- Push notifications include the sender's display name and the message text, so anyone who can see the lock screen can read new messages without opening the app. Message content is not written to the Edge Function logs, and the app ships no crash-reporting SDK
- No analytics, no advertising SDKs, no third-party tracking
- The `service_role` key is never in the app bundle

### Why grants and policies are both checked

They are two independent gates. A grant decides whether a role may touch the table at all (failure raises `42501` before any policy runs); a policy decides which rows. Adding a policy never revokes an existing grant, and new tables in `public` can arrive with `anon` privileges already granted. Every migration therefore does:

```sql
revoke all on public.messages from anon;
grant select on public.messages to authenticated;   -- writes go through RPCs only
alter table public.messages enable row level security;
-- then policies
```

### Why a `SECURITY DEFINER` helper exists

A policy on `messages` that reads `couple_members`, plus a policy on `couple_members` that reads `couples`, produces:

```
42P17  infinite recursion detected in policy for relation
```

and every query fails for both partners. `public.is_couple_member(uuid)` breaks the cycle by running as `postgres` (which has `BYPASSRLS`). It is declared with `set search_path = ''`, fully schema-qualified names, and `execute` granted only to `authenticated`. Those are security requirements, not style.

### Pairing

1. User A creates an account and calls `create_couple()`.
2. `create_invitation()` returns a 64-character hexadecimal code (two concatenated UUIDs) **once**, displayed in groups of eight characters — only its SHA-256 hash is stored. It expires in 48 hours and can be revoked.
3. User B calls `redeem_invitation(code)`. The function locks the invitation row, takes a per-couple advisory lock, then checks used/revoked/expired and that the space still has fewer than two members — all inside one transaction.
4. A third account cannot join: `couple_members` has a unique index on `user_id`, and the RPC refuses a space that already has two members.
5. Malformed and unknown codes return the same error, so redemption cannot be used to probe which codes exist.

### Recovery

- **Forgot password:** not recoverable in this build — no reset email is configured. Keep the password safe.
- **New phone:** sign in with the same credentials; history is re-downloaded.
- **Lost account:** the space is lost. There is no transfer flow in v1. This is the deliberate tradeoff between easy recovery and keeping the space restricted to two people.

## Zero-Cost Assessment

Every figure below is a hard limit that returns errors or pauses the project.

### Supabase Free

| Resource | Free limit | Impact here |
|---|---|---|
| Database size | 500 MB | ~1–2M short messages — not a constraint for two people |
| Egress | 5 GB / month | Text and sticker payloads; generous by orders of magnitude for two people |
| Edge Function invocations | 500,000 / month | A few hundred messages/day is negligible |
| Realtime connections | 200 concurrent | You need 2 |
| Monthly active users | 50,000 | You need 2 |
| Active projects | 2 | You need 1 |
| **Inactivity pause** | **after 7 days** | The one real risk — see below |

**The 7-day pause** is the only free-tier behaviour likely to bite. If neither partner opens the app for a week, the project pauses and wakes on the next request (a latency blip, not data loss). Optional mitigation, at zero cost, entirely inside Supabase:

```sql
-- Run once in the SQL editor (pg_cron is available on the free tier).
select cron.schedule(
  'keepalive',
  '0 3 */5 * *',          -- every 5 days
  $$ select 1 from public.couples limit 1; $$
);
```

Do not add an external uptime monitor for this — it introduces an account and a dependency for a problem the database can solve itself.

### Expo Free

| Resource | Free limit |
|---|---|
| EAS Build | 15 Android + 15 iOS builds / month, low-priority queue |
| Push notifications | Free, 600/second per project |

Fifteen Android builds is enough to ship but tight during iteration. Use `npx expo run:android` locally (unlimited) for day-to-day work and reserve EAS builds for the installable APK.

### Costs that would appear only if you deviate

| Deviation | Cost |
|---|---|
| > 500 MB database, > 2 projects | Supabase Pro, $25/mo |
| iOS distribution | Apple Developer Program, $99/yr |
| Public Play Store listing | Google Play Console, $25 one-time |

None are triggered by this app. Sideloading an APK needs no Play account.

> Zero cost is a current property of the free tiers, not a guarantee. Provider terms, quotas and inactivity policies change. Re-check before relying on these numbers long-term.

## Tech Stack

- **App:** Expo (SDK 58) with Expo Router, React Native, TypeScript (strict mode)
- **Local storage:** `expo-sqlite` with SQLCipher encryption, plus an outbox queue for offline writes
- **Backend:** Supabase (hosted Postgres, Row Level Security, Realtime, Edge Functions, private Storage bucket for custom stickers) — 13 migrations in `supabase/migrations/`
- **Push:** Expo Push API via the `notify-partner` Edge Function, backed by an FCM V1 service account key
- **Tests:** Eight Jest suites (`npm test`) and eight pgTAP database suites, 58 assertions (`supabase test db`)

## Project Structure

```
app/                          # Expo Router routes
  _layout.tsx, index.tsx      # Root layout and entry redirect
  (auth)/                     # Sign-in, sign-up
  (onboarding)/               # Start, create space, join with code
  (app)/(tabs)/               # Home, chat, calendar, notes
  (app)/event/                # New event, event detail, edit
  (app)/note/                 # New note, note detail
  (app)/                      # Invite, profile, settings
src/
  auth/AuthProvider.tsx       # Session and membership context
  lib/                        # Supabase client, environment, ids, haptics
  sync/                       # Engine, remote port, realtime, backoff, merge
  db/                         # SQLite schema, migrator, repositories, outbox
  hooks/                      # Event, message and note hooks
  components/                 # Material 3 component set, incl. StickerPicker
  theme/                      # Tokens, colour, motion, stickers, wallpaper
  settings/                   # Locally stored personalization
  notifications/              # Local reminders, push registration, sounds
  utils/                      # Date/DST, error redaction, invitation codes
  __tests__/                  # Jest unit tests (8 suites)
  types.ts                    # Shared domain types
supabase/
  config.toml                 # Local Supabase configuration
  migrations/                 # 13 migrations: schema, RLS, RPCs, receipts, stickers
  functions/notify-partner/   # Edge Function (sender name + message text push)
  tests/                      # pgTAP suites (8 suites, 58 assertions)
docs/
  push-setup.md               # Push notification setup notes
assets/                       # App icon, notification icon, splash image
app.json, app.config.js       # Expo configuration
eas.json                      # EAS build profiles
.env.example                  # Environment template (copy to .env)
```

## Getting Started

### Prerequisites

- Node.js 20 or newer
- Android Studio (for a local build) **or** an Expo account (for an EAS cloud build)
- Two physical Android phones — push notifications do not work on emulators
- The Supabase CLI: `npm i -g supabase`

### 1. Create the backend

```bash
# Create a project at https://supabase.com/dashboard (free plan, no card required)
# Then link this repository to it:
supabase login
supabase link --project-ref <your-project-ref>

# The notification trigger reads its function URL from Supabase Vault
# (migration 20260101001400), so no SQL needs editing per project; you
# store the URL once after the push (see step 4).

# Apply the migrations (schema, RLS, RPCs, realtime publication, trigger)
supabase db push

# Verify the security policies work correctly
supabase test db
```

`supabase test db` runs the eight pgTAP suites in `supabase/tests/` (58 assertions). **Do not continue until they pass.** They assert that a third account sees nothing, that an expired or reused invitation is refused, that a client cannot `INSERT` into `messages` directly, that a partner cannot modify a private event, and that profiles, notes, shared event editing and the push-failures table respect the same boundaries.

### 2. Configure the app

```bash
cp .env.example .env
```

Fill in from **Project Settings → API** (see [Configuration and Environment](#configuration-and-environment)). That is all it takes to point the app at your project: `src/lib/env.ts` reads the `.env` variables first and only falls back to the committed `app.json` `extra` values when no `.env` value is set (for example in EAS cloud builds).

```bash
npm install
npx expo install --fix     # reconciles every package against the installed SDK
eas init                   # creates the EAS project and writes its id to app.json; mirror it as EAS_PROJECT_ID in .env
```

### 3. Build and install on both phones

Push notifications require a development or preview build. Expo Go does not support remote push from SDK 53 onward, and on older SDKs it silently uses Expo's own credentials — which hides missing FCM configuration until the first real build.

```bash
# One-time: create a Firebase project, generate an FCM V1 service account key,
# then upload it to Expo.
eas credentials            # Android → Google Service Account → upload the JSON key

# Build the installable APK
eas build --profile preview --platform android
```

Download the resulting `.apk` on each phone and install it. You will need to allow "install unknown apps" for the browser or file manager you use.

### 4. Enable message notifications

Deploy the function:

```bash
supabase functions deploy notify-partner --no-verify-jwt
```

No Dashboard webhook is needed: migration `20260101001200_notify_partner_trigger.sql` installs a `pg_net` trigger (`tr_notify_partner_on_message`) that calls the function on every `messages` INSERT, and migration `20260101001400_parameterize_notify_trigger.sql` makes it read the function URL from Supabase Vault instead of a hardcoded project ref. After `supabase db push`, store your function URL once (SQL editor or psql):

```sql
select vault.create_secret(
  'https://<your-project-ref>.supabase.co/functions/v1/notify-partner',
  'notify_partner_url'
);
```

Until that secret exists the trigger is a no-op: messages still sync, only push notifications wait. To change the URL later, update the secret with `vault.update_secret` instead of creating a second one. Do not also create a Dashboard webhook for the same event, or every message notifies twice.

The function needs `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, which the platform injects automatically. `EXPO_ACCESS_TOKEN` is optional (only if you enable Expo push security). See [docs/push-setup.md](docs/push-setup.md) for the full push setup, including FCM credentials and verification.

### 5. Pair the two phones

1. **Phone A:** create an account → *Create our space* → *Generate invitation code*
2. Send the code to Phone B (copy or use the Share button)
3. **Phone B:** create an account → *I have an invitation* → paste the code → Join
4. Both phones now show the same chat and calendar

### 6. Run the automated tests

```bash
npm run typecheck     # tsc --noEmit, strict mode
npm test              # jest unit tests
supabase test db      # pgTAP database and RLS tests
```

### Remaining manual steps

1. Create the Supabase project, run `supabase db push` + `supabase test db`, then store your function URL in Vault as `notify_partner_url` (step 4)
2. Fill in `.env` with your project's URL and anon key (it takes precedence over the committed `app.json` fallback values)
3. `eas init`, then upload an FCM V1 service account key with `eas credentials`
4. `eas build --profile preview --platform android`
5. Install the APK on both phones and pair
6. Deploy `notify-partner` (the `messages` INSERT trigger comes from migrations `0012` + `0014`; no Dashboard webhook)
7. Optionally schedule the `pg_cron` keepalive

Everything else is in this repository.

## Usage

### Manual Verification Procedure

Work through this in order. Every step is observable.

| # | Step | Expected |
|---|---|---|
| 1 | Install the APK on both phones | App launches to sign-in |
| 2 | Phone A: sign up, create space, generate code | A 64-character code is shown once, in groups of eight |
| 3 | Phone B: sign up, redeem the code | Both phones show the same empty chat |
| 4 | Phone B: try to redeem the same code again with a new account | Rejected: already used / space full |
| 5 | Phone A sends "hello" | Appears immediately as pending (clock), then sent (single check) |
| 6 | Phone B | Message appears within a few seconds; on Phone A it gains a double check (delivered), highlighted once Phone B opens the chat (read) |
| 7 | Phone B replies | Phone A receives it |
| 8 | Phone A sends a built-in sticker, then a custom image sticker | Both appear on Phone B as stickers, not as text codes |
| 9 | Phone A creates an event for tomorrow | Visible on both calendars |
| 10 | Phone B edits the event title | Phone A shows the new title |
| 11 | Phone A creates a private event | Phone B never sees it, even after sync |
| 12 | Phone A: airplane mode, send "offline" | Appears with a pending clock icon |
| 13 | Phone A: still offline, edit an event | Saved locally, marked waiting |
| 14 | Phone A: disable airplane mode | Message and event sync — no duplicates |
| 15 | Kill both apps, reopen | History and events are still there |
| 16 | Phone B: uninstall, reinstall, sign in | History re-downloads |
| 17 | Phone B is backgrounded; Phone A sends a message | Push shows Phone A's display name and the message text; a sticker message shows a generic sticker label |
| 18 | Tap the notification | Opens the chat |
| 19 | Set an event reminder 10 minutes out, close the app | Local notification fires with no network |
| 20 | Third account attempts to read the couple via the API | Returns zero rows |

Step 20 can be done with `curl` using the anon key and a third account's JWT — it must return an empty array, not an error and not data.

### What has and has not been verified

**Written and reviewed:**

- Database migrations, RLS policies, grants, `SECURITY DEFINER` helpers, RPCs
- Eight pgTAP suites (58 assertions) covering membership, invitations, messages, events, profiles, notes, shared event editing, and push failures
- Local SQLite schema, migrator, repositories, outbox, sync engine
- Eight Jest suites covering backoff, conflict merge, date/DST handling, error redaction, invitation-code formatting, reminder scheduling, stickers, and wallpaper
- All screens, the Material 3 design system, and the Edge Function
- `npm run typecheck`, `npm test`, `npx expo-doctor`, and `npx expo prebuild --clean --platform android`

**Not verified in this environment:**

| Item | Why |
|---|---|
| `supabase test db` passing | Requires a linked live project or a local Docker stack |
| EAS build succeeding | Requires an Expo account and FCM credentials |
| SQLCipher working on device | Must be confirmed on the built APK |
| Two-device end-to-end flow | Requires two physical phones |
| Dynamic colour from the wallpaper | Needs the rebuilt APK on Android 12 or newer |
| Predictive back, haptics, keyboard insets | Only observable on a device |

Nothing in this document claims those steps have been run. Run them, and treat any failure as real.

### Known Limitations

1. **No end-to-end encryption.** The operator can read messages. Stated in the app's Settings screen and here.
2. **No password reset.** Supabase's reset flow requires configuring email delivery — deliberately out of scope for v1. Keep the password safe.
3. **No account transfer.** Losing the account loses the space.
4. **No recurring events.** Correct recurrence with exceptions and per-instance time zones is a project in itself; v1 prioritises reliability.
5. **Chat scope.** Text and stickers (built-in emoji packs and custom images) are supported. No voice notes, reactions, typing indicators, or general file attachments.
6. **7-day inactivity pause** unless the optional `pg_cron` keepalive is enabled.
7. **Push is best-effort.** Aggressive Android battery optimisation (Xiaomi, Huawei, Samsung) can delay delivery — `dontkillmyapp.com` is the relevant reference.
8. **iOS is not built or verified.** The Expo configuration retains an iOS bundle identifier and an `ios` run script, but push credentials, builds and device verification in this project target Android only.

### Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Partner sees no realtime updates, no errors | Table not in the `supabase_realtime` publication | Migration `0005` handles it — verify in Dashboard → Database → Publications |
| `42P17 infinite recursion detected in policy` | A policy subqueries `couple_members` directly | Route it through `is_couple_member()` |
| `42501` on a query the policy should allow | Missing grant | Check `grant select on ... to authenticated` |
| Push works in dev, silent in the release build | Expo Go used Expo's credentials | Upload the FCM V1 key via `eas credentials` |
| First message after opening is missed | Write landed in the gap between `SUBSCRIBED` and the listener | The 30-second pull loop and foreground reconcile cover it |
| Duplicate messages | Upsert missing `ON CONFLICT (id)` | All writes go through the RPC — verify the migration applied |
| All-day event on the wrong day | Stored as `timestamptz` | The schema's `CHECK` constraint prevents this — verify the migration |
| App crashes on launch with SQLCipher enabled | Old `expo-sqlite` | `npx expo install --fix` — then test the built APK |
| `getExpoPushTokenAsync` hangs | Missing `projectId` | Run `eas init` so `extra.eas.projectId` is written to `app.json`, and mirror it as `EAS_PROJECT_ID` in `.env` |

## Configuration and Environment

Copy `.env.example` to `.env` and fill in:

```
EXPO_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=<anon key>
EAS_PROJECT_ID=<id from eas init>
```

> Use the **anon / publishable** key. Never the `service_role` key — it bypasses RLS.

`src/lib/env.ts` resolves the Supabase values from `.env` first and `app.json` second: `EXPO_PUBLIC_SUPABASE_URL` before `extra.supabaseUrl`, and `EXPO_PUBLIC_SUPABASE_ANON_KEY` before `extra.supabaseAnonKey`. The EAS project id still comes from `extra.eas.projectId` first, since `eas init` writes it there. The committed `app.json` values are therefore only a fallback for builds without a `.env`, such as EAS cloud builds: filling in `.env` is enough to point a fresh clone at your own backend.

The `notify-partner` Edge Function takes its secrets from the Supabase platform, not from `.env`: `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically, and `EXPO_ACCESS_TOKEN` is optional (only if you enable Expo push security). Never commit `.env` — it is gitignored.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to contribute.

Maintained by **Mirco Negri** — Computer Science @ UniTrento.

## License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.
