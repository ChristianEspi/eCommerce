-- =============================================================================
-- Dominio propio · lo que faltaba (2026-12-15): lista negra, reservas ajenas,
-- límite atómico, orígenes para CORS, dominio en correos y sitemap, y
-- re-verificación periódica. Sobre 20261207160000 y 20261215150000.
--
-- 1. Lista negra (DOM-03). Un comercio no puede declarar un dominio de la
--    plataforma: ebim.pe, amplifyapp.com, supabase.co/.in, cloudfront.net,
--    localhost. Lo hace un trigger en `stores`, así cubre todos los caminos
--    de escritura.
-- 2. Reservas ajenas (revisión QA-01, baja). `stores.domain` es único y se
--    escribía sin prueba de propiedad: un tenant podía dejar «pendiente» el
--    dominio de otro y bloquearlo. Ahora:
--      · si el otro ya lo VERIFICÓ → `DOMINIO_EN_USO`;
--      · si lo tiene sin verificar desde hace más de 7 días → se le libera
--        (su verificación se reinicia con el trigger que ya existe) y queda
--        en la bitácora de AMBOS tenants;
--      · si es más reciente → `DOMINIO_EN_VERIFICACION`, con la fecha en que
--        quedará libre.
--    `stores.domain_set_at` guarda desde cuándo la tienda declara su dominio.
-- 3. Límite de frecuencia atómico (revisión QA-01, baja). `domain-verify` pide
--    turno con `store_domain_take_check_slot`, un UPDATE condicional: dos
--    peticiones en paralelo no pueden pasar a la vez.
-- 4. CORS (DOM-06). `store_origin_allowed(origin)`: ¿es `https://<dominio>` de
--    una tienda activa con el dominio verificado Y conectado? Lo consultan las
--    funciones de la vitrina para aceptar ese origen además de la lista fija.
-- 5. Correos y sitemap (DOM-08). `store_public_origin(slug)` y `store_domain`
--    en los parámetros de correo: si la tienda tiene dominio verificado y
--    conectado, sus enlaces van a él. Sin eso, a la URL de la plataforma.
-- 6. Re-verificación (DOM-09). La función `domain-reverify`, que corre cada día
--    con pg_cron, comprueba los registros de conexión de los dominios
--    conectados. Si se pierden avisa al comercio; si siguen perdidos tras 7
--    días, el dominio pasa a `failed`: deja de abrir la tienda y de valer para
--    CORS. El TXT de verificación NO se vuelve a exigir: borrarlo tras
--    verificar es habitual.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1 y 2 · Lista negra y reservas ajenas
-- ---------------------------------------------------------------------------
alter table public.stores add column if not exists domain_set_at timestamptz;
update public.stores set domain_set_at = coalesce(domain_set_at, updated_at, now())
 where domain is not null and domain_set_at is null;

comment on column public.stores.domain_set_at is
  'Desde cuándo la tienda declara su dominio actual. Una reserva sin verificar con más de 7 días se puede liberar.';

create or replace function ebim.domain_is_reserved(p_domain text)
returns boolean
language sql
immutable
set search_path = ''
as $fn$
  select lower(coalesce(p_domain, '')) ~ '(^|\.)(ebim\.pe|amplifyapp\.com|supabase\.co|supabase\.in|cloudfront\.net|localhost)$';
$fn$;
comment on function ebim.domain_is_reserved(text) is
  'Dominios de la plataforma que ningún comercio puede declarar como propios.';

create or replace function ebim.guard_store_domain()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_other  record;
  v_domain text := lower(btrim(coalesce(new.domain, '')));
begin
  if tg_op = 'UPDATE' and new.domain is not distinct from old.domain then
    return new;
  end if;

  if v_domain = '' then
    new.domain_set_at := null;
    return new;
  end if;

  if ebim.domain_is_reserved(v_domain) then
    raise exception 'DOMINIO_RESERVADO: ese dominio pertenece a la plataforma y no se puede usar como propio'
      using errcode = '22023';
  end if;

  select s.id, s.organization_id, s.company_id, s.domain, s.domain_set_at, ss.custom_domain_status
    into v_other
    from public.stores s
    left join public.store_settings ss on ss.store_id = s.id
   where lower(s.domain) = v_domain and s.id <> new.id
   for update of s;

  if found then
    if v_other.custom_domain_status = 'verified' then
      raise exception 'DOMINIO_EN_USO: otro comercio ya verificó ese dominio' using errcode = '23505';
    end if;
    if coalesce(v_other.domain_set_at, now()) > now() - interval '7 days' then
      raise exception 'DOMINIO_EN_VERIFICACION: otro comercio lo está verificando; si es tuyo, quedará libre el %',
        to_char(coalesce(v_other.domain_set_at, now()) + interval '7 days', 'DD/MM/YYYY')
        using errcode = '23505';
    end if;

    -- Reserva vencida sin verificar: se libera. El trigger AFTER UPDATE OF domain
    -- que ya existe reinicia la verificación de esa tienda.
    update public.stores set domain = null where id = v_other.id;
    perform ebim.audit(v_other.organization_id, v_other.company_id,
      'store.domain_released', 'store', v_other.id, v_domain, v_other.id,
      '{}'::jsonb, jsonb_build_object('reason', 'reserva sin verificar vencida', 'claimed_by_store', new.id), 'system');
    perform ebim.audit(new.organization_id, new.company_id,
      'store.domain_claimed_released', 'store', new.id, v_domain, new.id,
      '{}'::jsonb, jsonb_build_object('released_from_store', v_other.id), 'system');
  end if;

  new.domain := v_domain;
  new.domain_set_at := now();
  return new;
end;
$fn$;
revoke all on function ebim.guard_store_domain() from public, anon, authenticated;

drop trigger if exists stores_guard_domain on public.stores;
create trigger stores_guard_domain
  before insert or update of domain on public.stores
  for each row execute function ebim.guard_store_domain();

-- ---------------------------------------------------------------------------
-- 3 · Límite atómico de comprobaciones
-- ---------------------------------------------------------------------------
alter table public.store_settings add column if not exists custom_domain_last_attempt_at timestamptz;

create or replace function public.store_domain_take_check_slot(p_store_id uuid, p_min_seconds integer default 10)
returns boolean
language sql
security definer
set search_path = ''
as $fn$
  with taken as (
    update public.store_settings ss
       set custom_domain_last_attempt_at = now()
     where ss.store_id = p_store_id
       and (ss.custom_domain_last_attempt_at is null
            or ss.custom_domain_last_attempt_at <= now() - make_interval(secs => greatest(p_min_seconds, 1)))
    returning 1
  )
  select exists (select 1 from taken);
$fn$;
revoke execute on function public.store_domain_take_check_slot(uuid, integer) from public, anon, authenticated;
grant execute on function public.store_domain_take_check_slot(uuid, integer) to service_role;
comment on function public.store_domain_take_check_slot(uuid, integer) is
  'Turno atómico para comprobar el DNS de una tienda: true si pasaron p_min_seconds desde el último intento. Solo servidor.';

-- ---------------------------------------------------------------------------
-- 4 y 5 · Orígenes del dominio propio (CORS, correos, sitemap)
-- ---------------------------------------------------------------------------
/** El dominio de una tienda que ya sirve su vitrina: verificado, conectado y tienda activa. */
create or replace function ebim.store_live_domain(p_store_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $fn$
  select lower(s.domain)
    from public.stores s
    join public.store_settings ss on ss.store_id = s.id
   where s.id = p_store_id
     and s.status = 'active'
     and s.domain is not null
     and ss.custom_domain_status = 'verified'
     and ss.custom_domain_connected_at is not null;
$fn$;
revoke all on function ebim.store_live_domain(uuid) from public, anon, authenticated;

create or replace function public.store_origin_allowed(p_origin text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce(p_origin, '') ~ '^https://[a-z0-9.-]{4,253}$'
     and exists (
       select 1
         from public.stores s
         join public.store_settings ss on ss.store_id = s.id
        where s.status = 'active'
          and ss.custom_domain_status = 'verified'
          and ss.custom_domain_connected_at is not null
          and lower(s.domain) in (substr(lower(p_origin), 9), regexp_replace(substr(lower(p_origin), 9), '^www[.]', ''))
     );
$fn$;
revoke execute on function public.store_origin_allowed(text) from public, anon, authenticated;
grant execute on function public.store_origin_allowed(text) to anon, authenticated, service_role;
comment on function public.store_origin_allowed(text) is
  'CORS de la vitrina: ¿el origen es https://<dominio> de una tienda activa con dominio verificado y conectado?';

create or replace function public.store_public_origin(p_store_slug text)
returns text
language sql
stable
security definer
set search_path = ''
as $fn$
  select 'https://' || ebim.store_live_domain(s.id)
    from public.stores s
   where s.slug = p_store_slug and ebim.store_live_domain(s.id) is not null;
$fn$;
revoke execute on function public.store_public_origin(text) from public, anon, authenticated;
grant execute on function public.store_public_origin(text) to anon, authenticated, service_role;

-- Los correos de la tienda llevan su dominio si ya sirve la vitrina.
create or replace function ebim.notification_store_params(p_store uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce((
    select jsonb_strip_nulls(jsonb_build_object(
      'store_name',   s.name,
      'store_slug',   s.slug,
      'store_logo',   st.logo_url,
      'store_domain', ebim.store_live_domain(s.id)))
    from public.stores s
    left join public.store_settings st on st.store_id = s.id
    where s.id = p_store
  ), '{}'::jsonb);
$fn$;

-- ---------------------------------------------------------------------------
-- 6 · Re-verificación periódica
-- ---------------------------------------------------------------------------
alter table public.store_settings add column if not exists custom_domain_lost_at timestamptz;
comment on column public.store_settings.custom_domain_lost_at is
  'Desde cuándo la re-verificación no encuentra los registros de conexión. A los 7 días el dominio pasa a failed.';

/** Dominios conectados que la re-verificación debe comprobar. Solo servidor. */
create or replace function public.custom_domains_to_recheck()
returns table (store_id uuid, domain text, dns_records jsonb, lost_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $fn$
  select s.id, lower(s.domain), ss.custom_domain_dns_records, ss.custom_domain_lost_at
    from public.stores s
    join public.store_settings ss on ss.store_id = s.id
   where s.domain is not null
     and ss.custom_domain_status = 'verified'
     and ss.custom_domain_connected_at is not null
     and jsonb_array_length(ss.custom_domain_dns_records) > 0;
$fn$;

/**
 * Resultado de la re-verificación de una tienda:
 *  · ok → se limpia la pérdida (y si avisamos, se avisa que volvió);
 *  · no ok, primera vez → se marca y se avisa al owner/admins;
 *  · no ok desde hace ≥ 7 días → `failed`: deja de servir la vitrina y CORS.
 */
create or replace function public.custom_domain_record_recheck(p_store_id uuid, p_ok boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_store public.stores%rowtype;
  v_ss    public.store_settings%rowtype;
  v_kind  text;
  v_out   text;
  v_staff record;
begin
  select * into v_store from public.stores s where s.id = p_store_id;
  select * into v_ss from public.store_settings ss where ss.store_id = p_store_id for update;
  if v_store.id is null or v_ss.store_id is null or v_ss.custom_domain_status <> 'verified' then
    return 'skipped';
  end if;

  if p_ok then
    if v_ss.custom_domain_lost_at is not null then
      update public.store_settings set custom_domain_lost_at = null where store_id = p_store_id;
      v_kind := 'store.domain_restored';
      v_out := 'restored';
    else
      return 'ok';
    end if;
  elsif v_ss.custom_domain_lost_at is null then
    update public.store_settings set custom_domain_lost_at = now() where store_id = p_store_id;
    v_kind := 'store.domain_lost';
    v_out := 'lost';
  elsif v_ss.custom_domain_lost_at <= now() - interval '7 days' then
    -- `verified_at` va con `verified` (CHECK store_settings_domain_verified_at); el
    -- trigger de sincronía limpia `connected_at` al salir de verified.
    update public.store_settings
       set custom_domain_status = 'failed', custom_domain_verified_at = null, custom_domain_lost_at = null
     where store_id = p_store_id;
    v_kind := 'store.domain_disabled';
    v_out := 'disabled';
  else
    return 'still_lost';
  end if;

  perform ebim.audit(v_store.organization_id, v_store.company_id,
    v_kind, 'store', v_store.id, v_store.domain, v_store.id,
    '{}'::jsonb, jsonb_build_object('source', 'domain-reverify'), 'system');

  for v_staff in select * from ebim.notification_staff(v_store.organization_id, v_store.company_id,
                                                      array['owner', 'admin']::public.app_role[]) loop
    perform ebim.queue_notification_email(v_store.organization_id, v_store.company_id, v_store.id,
      v_kind, v_staff.email,
      jsonb_build_object('domain', v_store.domain, 'path', '/app/settings#dominio'),
      v_kind || ':' || v_store.id::text || ':' || to_char(now(), 'YYYYMMDD'));
  end loop;
  return v_out;
end;
$fn$;

revoke all on function public.custom_domains_to_recheck() from public, anon, authenticated;
revoke all on function public.custom_domain_record_recheck(uuid, boolean) from public, anon, authenticated;
grant execute on function public.custom_domains_to_recheck() to service_role;
grant execute on function public.custom_domain_record_recheck(uuid, boolean) to service_role;

-- Corrida diaria a las 08:00 UTC (03:00 de Perú), con el mismo patrón que
-- integration-worker: URL y clave en Vault, la función valida la clave.
do $migracion$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron')
     or not exists (select 1 from pg_available_extensions where name = 'pg_net')
     or not exists (select 1 from pg_namespace where nspname = 'vault') then
    raise notice 'pg_cron, pg_net o Vault no disponibles: no se programa domain-reverify';
    return;
  end if;
  execute 'create extension if not exists pg_cron';
  execute 'create extension if not exists pg_net with schema extensions';
  if exists (select 1 from cron.job where jobname = 'ecommerce-domain-reverify') then
    perform cron.unschedule('ecommerce-domain-reverify');
  end if;
  perform cron.schedule(
    'ecommerce-domain-reverify',
    '0 8 * * *',
    $trabajo$
      select net.http_post(
        url     := url.decrypted_secret,
        headers := jsonb_build_object(
                     'Content-Type', 'application/json',
                     'x-ebim-worker-key', clave.decrypted_secret),
        body    := '{}'::jsonb,
        timeout_milliseconds := 60000)
      from vault.decrypted_secrets url
      join vault.decrypted_secrets clave on clave.name = 'integration_worker_key'
      where url.name = 'domain_reverify_url'
        and exists (select 1 from public.custom_domains_to_recheck());
    $trabajo$
  );
end
$migracion$;
