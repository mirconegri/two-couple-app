// ---------------------------------------------------------------------------
// notify-partner
//
// Triggered by the `pg_net` database trigger on `messages` INSERT
// (migration 20260101001200). Sends a push notification to the other member
// of the space: the title is the sender's display name and the body is the
// message text. A sticker message shows a generic sticker label instead of
// the sticker itself.
//
// Privacy: the message text travels in the payload by design, so anyone who
// can see the recipient's lock screen can read new messages without opening
// the app. Do not widen what the payload carries without maintainer approval.
//
// Deploy:
//   supabase functions deploy notify-partner --no-verify-jwt
// The trigger comes from migration 20260101001200_notify_partner_trigger.sql;
// no Dashboard webhook is needed. Since migration 20260101001400 the trigger
// reads this function's URL from the Vault secret `notify_partner_url`, so
// each project stores its own URL once after db push.
// ---------------------------------------------------------------------------

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

interface WebhookRecord {
  id: string;
  couple_id: string;
  sender_id: string;
  body: string;
  deleted_at: string | null;
}

interface WebhookPayload {
  type: 'INSERT' | 'UPDATE' | 'DELETE';
  table: string;
  record: WebhookRecord | null;
}

interface ExpoTicket {
  status: 'ok' | 'error';
  id?: string;
  message?: string;
  details?: { error?: string };
}

interface ExpoResponse {
  data?: ExpoTicket[];
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') {
    return json({ ok: false, error: 'method not allowed' }, 405);
  }

  let payload: WebhookPayload;
  try {
    payload = (await req.json()) as WebhookPayload;
  } catch {
    return json({ ok: false, error: 'invalid json' }, 400);
  }

  // Only brand-new messages are interesting. A soft delete must not notify.
  if (
    payload.type !== 'INSERT' ||
    payload.table !== 'messages' ||
    !payload.record ||
    payload.record.deleted_at !== null
  ) {
    return json({ ok: true, skipped: 'not a new message' });
  }

  const record = payload.record;

  const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2.45.4');

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !serviceRoleKey) {
    console.error('missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
    return json({ ok: false, error: 'server misconfigured' }, 500);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Every token in this space that does not belong to the sender.
  const { data: tokens, error } = await admin
    .from('push_tokens')
    .select('expo_token, user_id')
    .eq('couple_id', record.couple_id)
    .neq('user_id', record.sender_id);

  if (error) {
    console.error('push token lookup failed', error.message);
    return json({ ok: false, error: 'token lookup failed' }, 500);
  }

  if (!tokens || tokens.length === 0) {
    return json({ ok: true, skipped: 'no recipient tokens' });
  }

  // Look up the sender's display name for the notification title.
  let senderName = 'Two';
  try {
    const { data: profile } = await admin
      .from('profiles')
      .select('display_name')
      .eq('id', record.sender_id)
      .maybeSingle();

    if (profile?.display_name && profile.display_name.trim().length > 0) {
      senderName = profile.display_name.trim();
    }
  } catch (lookupErr) {
    console.error('sender name lookup failed', lookupErr);
  }

  const rawBody = record.body ? record.body.trim() : '';
  const isSticker =
    rawBody.startsWith('[sticker:') ||
    rawBody.startsWith('[sticker_img:') ||
    rawBody.startsWith('[sticker_storage:');
  const notificationBody = isSticker
    ? '❤️ Sticker'
    : rawBody || 'New message';

  interface RecipientMessage {
    to: string;
    userId: string;
    title: string;
    body: string;
    data: { type: string; coupleId: string };
    priority: string;
    channelId: string;
    sound: string;
  }

  const messages: RecipientMessage[] = tokens.map((row: { expo_token: string; user_id: string }) => ({
    to: row.expo_token,
    userId: row.user_id,
    title: senderName,
    body: notificationBody,
    data: { type: 'chat', coupleId: record.couple_id },
    priority: 'high',
    channelId: 'messages',
    sound: 'default',
  }));

  const expoAccessToken = Deno.env.get('EXPO_ACCESS_TOKEN');

  const response = await fetch(EXPO_PUSH_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(expoAccessToken ? { Authorization: `Bearer ${expoAccessToken}` } : {}),
    },
    body: JSON.stringify(messages),
  });

  if (!response.ok) {
    console.error('expo push request failed', response.status);
    return json({ ok: false, error: 'push request failed' }, 502);
  }

  const result = (await response.json()) as ExpoResponse;

  // A ticket only means Expo accepted the request. Delivery is confirmed
  // later by a receipt, which this function deliberately does not poll.
  const stale: string[] = [];
  const failures: Array<{
    user_id: string;
    couple_id: string;
    error: string;
    details: unknown;
  }> = [];

  (result.data ?? []).forEach((ticket, index) => {
    const target = messages[index];
    if (ticket.status === 'error') {
      console.error(`push ticket error for token ${target?.to}:`, ticket.message, ticket.details);
      if (ticket.details?.error === 'DeviceNotRegistered') {
        if (target) stale.push(target.to);
      } else if (target) {
        failures.push({
          user_id: target.userId,
          couple_id: record.couple_id,
          error: ticket.details?.error || ticket.message || 'unknown error',
          details: ticket,
        });
      }
    }
  });

  if (stale.length > 0) {
    await admin.from('push_tokens').delete().in('expo_token', stale);
    console.log(`removed ${stale.length} unregistered token(s)`);
  }

  if (failures.length > 0) {
    const { error: insertError } = await admin.from('push_failures').insert(failures);
    if (insertError) {
      console.error('failed to record push failures', insertError.message);
    }
  }

  return json({
    ok: true,
    requested: messages.length,
    stale: stale.length,
    failures: failures.length,
  });
});
