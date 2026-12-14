# Push Notifications Setup Guide for "Two"

This guide outlines the end-to-end setup required for remote push notifications to deliver reliable message alerts between partners.

---

## 1. Prerequisites and Architecture Overview

Remote push notifications rely on four components:
1. **Physical Devices / APKs**: Push tokens are only generated on physical Android devices running a development build (`expo run:android`) or standalone production APK. Expo Go does not support remote push notifications in SDK 53+.
2. **EAS Project**: Configured via EAS CLI, providing a valid `projectId` linked to the application bundle.
3. **Firebase Cloud Messaging (FCM v1)**: Google Cloud service account key uploaded to the Expo Dashboard to authorise Expo to forward pushes to Android devices via FCM.
4. **Supabase Edge Function (`notify-partner`)**: Triggered by a `pg_net` database trigger whenever a row is inserted into `public.messages`.

---

## 2. EAS Project Configuration

1. Log in to EAS:
   ```bash
   npx eas-cli login
   ```
2. Initialize or link your project:
   ```bash
   npx eas-cli init
   ```
3. Set `EAS_PROJECT_ID` in your `.env` file matching the generated UUID:
   ```env
   EAS_PROJECT_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
   ```
4. Verify `app.json` contains:
   ```json
   "extra": {
     "eas": {
       "projectId": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
     }
   }
   ```
   `src/lib/env.ts` reads `extra.eas.projectId` before `EAS_PROJECT_ID`, so the `app.json` value wins when both are set; keep them identical. The same precedence applies to the Supabase values (`extra.supabaseUrl` / `extra.supabaseAnonKey` before the `EXPO_PUBLIC_*` variables) — see the README's Configuration section.

---

## 3. Firebase Cloud Messaging (FCM v1) Credentials

1. Go to the [Firebase Console](https://console.firebase.google.com/) and open or create your project.
2. In **Project Settings** → **General**:
   - Register your Android app with package name `app.twocouple.space`.
   - Download `google-services.json` and place it in the project root (ensure it is git-ignored).
3. In **Project Settings** → **Service Accounts**:
   - Click **Generate new private key** (JSON format).
4. In the [Expo Dashboard](https://expo.dev/):
   - Navigate to your project → **Credentials** → **Android**.
   - Under **FCM V1 Service Account Key**, upload the private key JSON file downloaded from Firebase.

---

## 4. Deploying the Edge Function

1. Ensure the Supabase CLI is authenticated:
   ```bash
   npx supabase login
   ```
2. Link your remote Supabase project:
   ```bash
   npx supabase link --project-ref <your-project-id>
   ```
3. Deploy the `notify-partner` Edge Function with `--no-verify-jwt`:
   ```bash
   npx supabase functions deploy notify-partner --no-verify-jwt
   ```
4. (Optional) Set an Expo access token if rate limiting or enhanced delivery is required:
   ```bash
   npx supabase secrets set EXPO_ACCESS_TOKEN=your-token-here
   ```

---

## 5. The Database Trigger

No Dashboard webhook is needed. Migration `20260101001200_notify_partner_trigger.sql` installs a `pg_net` trigger (`tr_notify_partner_on_message`) that POSTs every `messages` INSERT to the Edge Function, and migration `20260101001400_parameterize_notify_trigger.sql` points it at a Vault secret.

The trigger reads its function URL from Supabase Vault (migration `20260101001400_parameterize_notify_trigger.sql`), so no SQL needs editing per project. After `supabase db push`, store your function URL once (SQL editor or psql):

```sql
select vault.create_secret(
  'https://<your-project-ref>.supabase.co/functions/v1/notify-partner',
  'notify_partner_url'
);
```

Until that secret exists the trigger is a no-op: messages still sync, only push notifications wait. To change the URL later, update the secret with `vault.update_secret` instead of creating a second one.

Verify the trigger exists:

```sql
select tgname from pg_trigger where tgname = 'tr_notify_partner_on_message';
```

Do not also create a Dashboard webhook on `messages` INSERT: the trigger and a webhook would both fire, and every message would notify twice.

---

## 6. Verifying & Troubleshooting

### Check Push Status inside the App
1. Open the app on a physical Android device.
2. Go to **Settings** → **Notifications**.
3. Confirm the **Push notifications** row shows `Active (token registered)` underneath it.
4. Tap **Send a test notification** to confirm local notification channels and system permissions are active.

### Test Edge Function Directly via `curl`
```bash
curl -X POST 'https://<your-project-ref>.supabase.co/functions/v1/notify-partner' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <service-role-key>' \
  -d '{
    "type": "INSERT",
    "table": "messages",
    "record": {
      "id": "00000000-0000-0000-0000-000000000001",
      "couple_id": "<your-couple-id>",
      "sender_id": "<sender-user-id>",
      "body": "Test message",
      "deleted_at": null
    }
  }'
```

Expected response:
```json
{
  "ok": true,
  "requested": 1,
  "stale": 0,
  "failures": 0
}
```

The recipient device should show a notification titled with the sender's display name and the body `Test message`. Sticker messages arrive with a generic sticker label as the body instead of the sticker itself.

### Review Failed Deliveries
If push fails to deliver, inspect the `public.push_failures` table in Supabase SQL editor:
```sql
select * from public.push_failures order by created_at desc limit 10;
```
Common ticket errors:
- `DeviceNotRegistered`: Automatically pruned from `public.push_tokens`.
- `InvalidCredentials` / `SenderIdMismatch`: FCM credentials in Expo Dashboard do not match `google-services.json`.
- `MessageRateExceeded`: Sending messages too quickly in a burst.
