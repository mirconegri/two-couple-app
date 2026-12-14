# Contributing to Two

Corrections and improvements are welcome — especially fixes to the sync engine, the security policies, and the database tests.

## How to contribute

1. Fork the repository.
2. Create a branch for your change (`git checkout -b feature/your-feature`).
3. Commit your changes with a clear message in English.
4. Open a Pull Request describing what you changed and how you tested it.

For bugs or questions, open an [Issue](https://github.com/mirconegri/two-couple-app/issues). When reporting a sync or push issue, include your device model, Android version, and whether the failure is reproducible offline.

## Guidelines

- Run the checks before opening a Pull Request: `npm run typecheck`, `npm test`, and, if you touched the database, `supabase test db`. Do not continue past a failing pgTAP suite — the eight suites assert that a third account sees nothing, that direct client writes are refused, and that profiles, notes, shared event editing and push failures respect the same boundaries.
- All database writes go through the `SECURITY DEFINER` RPCs. Never add a client-side `INSERT`/`UPDATE`/`DELETE` against a protected table, and never put the `service_role` key in the app — it bypasses Row Level Security.
- Keep the local-first invariant: a message or event must be written to SQLite and to the outbox in one transaction, so it can never appear in the UI without being queued for sync.
- Never commit `.env`. Copy `.env.example` to `.env` and fill in your own Supabase project values. Note that `app.json` `extra` values take precedence over `.env` in `src/lib/env.ts`; when you point the app at your own project, update both.
- Do not add analytics, advertising SDKs, or third-party tracking, and keep message content out of logs and crash reports. Push payloads currently include the sender's display name and message text (see `supabase/functions/notify-partner/`); that behaviour is under maintainer review against the original generic-payload design, so do not widen what a push carries without maintainer approval.
