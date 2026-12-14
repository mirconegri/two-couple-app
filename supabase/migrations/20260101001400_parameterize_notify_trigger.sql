-- -----------------------------------------------------------------------------
-- 20260101001400_parameterize_notify_trigger.sql
--
-- Replaces the hardcoded function URL from 20260101001200 with a Supabase
-- Vault secret, so the same migrations work on any project without editing
-- SQL. Also pins the trigger function's search_path.
--
-- One-time setup per project (SQL editor or psql), after `supabase db push`:
--
--   select vault.create_secret(
--     'https://<project-ref>.supabase.co/functions/v1/notify-partner',
--     'notify_partner_url'
--   );
--
-- Until that secret exists the trigger is a no-op: messages still sync,
-- only push notifications wait. To change the URL later, update the secret
-- with vault.update_secret instead of creating a second one.
-- -----------------------------------------------------------------------------

create extension if not exists supabase_vault with schema vault;

create or replace function public.notify_partner_on_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
begin
  -- Only trigger for actual messages (not soft-deleted rows)
  if NEW.deleted_at is null then
    select decrypted_secret into v_url
    from vault.decrypted_secrets
    where name = 'notify_partner_url';

    if v_url is not null then
      perform net.http_post(
        url := v_url,
        headers := '{"Content-Type": "application/json"}'::jsonb,
        body := json_build_object(
          'type', TG_OP,
          'table', TG_TABLE_NAME,
          'record', row_to_json(NEW)
        )::jsonb
      );
    end if;
  end if;

  return NEW;
end;
$$;
