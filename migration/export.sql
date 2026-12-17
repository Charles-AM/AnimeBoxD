-- Run against the original Supabase database using a privileged PostgreSQL connection.
-- Output contains password hashes and private data. Keep it outside the repository.
create or replace function pg_temp.export_public_table(table_name text)
returns jsonb language plpgsql as $$
declare result jsonb;
begin
  if to_regclass('public.' || table_name) is null then return '[]'::jsonb; end if;
  execute format('select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from public.%I t', table_name)
    into result;
  return result;
end;
$$;

select jsonb_build_object(
  'version', 1,
  'auth_users', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', u.id, 'email', u.email, 'password_hash', u.encrypted_password,
      'email_verified', u.email_confirmed_at is not null,
      'created_at', u.created_at, 'metadata', u.raw_user_meta_data,
      'identities', coalesce((
        select jsonb_agg(jsonb_build_object('provider', i.provider,
          'subject', coalesce(i.identity_data->>'sub', i.provider_id)))
        from auth.identities i where i.user_id = u.id
      ), '[]'::jsonb)
    )) from auth.users u
  ), '[]'::jsonb),
  'profiles', pg_temp.export_public_table('profiles'),
  'user_app_data', pg_temp.export_public_table('user_app_data'),
  'user_reports', pg_temp.export_public_table('user_reports'),
  'activity_events', pg_temp.export_public_table('activity_events'),
  'page_views', pg_temp.export_public_table('page_views'),
  'favorite_picks', pg_temp.export_public_table('favorite_picks'),
  'admin_notifications', pg_temp.export_public_table('admin_notifications')
);
