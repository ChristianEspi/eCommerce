-- =============================================================================
-- Dominio propio · verificación por DNS y conexión del sitio (2026-12-15)
--
-- ## Lo que había
--
--  · `stores.domain`: el comercio escribe su dominio (con marca blanca).
--  · `public.store_domain_claim`: el SERVIDOR genera el token TXT y deja el
--    estado en `pending`.
--  · `public.store_slug_for_domain`: la vitrina abre por dominio SOLO si está
--    `verified`.
--  · Nadie pasaba a `verified`: lo hacía el operador a mano por SQL.
--
-- ## Lo que añade
--
--  1. Cuatro columnas de estado, todas escritas solo por el servidor:
--     cuándo se comprobó el DNS y con qué resultado, los registros de conexión
--     que el hosting asignó a ESE dominio, y cuándo quedó conectado el sitio.
--  2. `public.store_domain_overview(store_id)`: lo que la pantalla «Dominio»
--     necesita, para owner/admin de la sociedad activa. Invoker.
--  3. `public.store_domain_record_check(...)`: el ÚNICO camino que pasa a
--     `verified`. Lo llama la Edge Function `domain-verify` con service_role
--     después de consultar el DNS. Sin EXECUTE para anon/authenticated.
--  4. Funciones de operador (solo servidor): listar dominios por conectar,
--     cargar los registros del hosting y marcar el sitio como conectado.
--
-- ## Por qué la conexión es un paso aparte
--
-- Verificar prueba que el dominio es del comercio. Conectar es otra cosa: el
-- hosting (Amplify) tiene que servir ese nombre con su certificado, y asigna a
-- CADA dominio sus propios registros (destino y validación del certificado).
-- No hay un destino único que la guía pueda escribir de antemano; los carga el
-- operador al dar de alta el dominio, y la pantalla se los enseña al comercio.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1 · Columnas
-- ---------------------------------------------------------------------------
alter table public.store_settings
  add column if not exists custom_domain_checked_at   timestamptz,
  add column if not exists custom_domain_check_result text,
  add column if not exists custom_domain_dns_records  jsonb not null default '[]'::jsonb,
  add column if not exists custom_domain_connected_at timestamptz;

-- Re-aplicable: los DROP primero (hay tests que vuelven a correr las migraciones
-- posteriores sobre una base ya migrada, `invoicing-peru-fiscal.test.ts`).
alter table public.store_settings
  drop constraint if exists store_settings_domain_check_result,
  drop constraint if exists store_settings_domain_connected,
  drop constraint if exists store_settings_domain_dns_records;

alter table public.store_settings
  add constraint store_settings_domain_check_result
    check (custom_domain_check_result is null
           or custom_domain_check_result in ('ok', 'txt_missing', 'txt_mismatch', 'dns_unavailable')),
  -- Un sitio conectado con un dominio sin verificar sería servir un nombre que
  -- nadie probó que es de este comercio.
  add constraint store_settings_domain_connected
    check (custom_domain_connected_at is null or custom_domain_status = 'verified'),
  add constraint store_settings_domain_dns_records
    check (jsonb_typeof(custom_domain_dns_records) = 'array'
           and jsonb_array_length(custom_domain_dns_records) <= 8);

comment on column public.store_settings.custom_domain_checked_at is
  'Última comprobación DNS del TXT de verificación. La escribe store_domain_record_check.';
comment on column public.store_settings.custom_domain_check_result is
  'Resultado de la última comprobación: ok, txt_missing, txt_mismatch o dns_unavailable.';
comment on column public.store_settings.custom_domain_dns_records is
  'Registros que el hosting asignó a este dominio ([{type, host, value}]). Los carga el operador.';
comment on column public.store_settings.custom_domain_connected_at is
  'Cuándo el operador dejó el sitio servido en el dominio (hosting + URL permitidas de Auth).';

-- ---------------------------------------------------------------------------
-- 2 · Coherencia: lo que depende del estado se limpia con él
--
-- BEFORE UPDATE y no dentro de cada función: los reinicios existentes (cambio
-- de dominio en `stores`, baja del addon de marca blanca, nuevo token) ponen el
-- estado en `none` o `pending` sin saber que estas columnas existen. El trigger
-- corre antes de los CHECK, así que ninguno de esos caminos choca con
-- `store_settings_domain_connected`.
-- ---------------------------------------------------------------------------
create or replace function ebim.sync_domain_state()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  if new.custom_domain_status <> 'verified' then
    new.custom_domain_connected_at := null;
  end if;
  if new.custom_domain_status = 'none' then
    new.custom_domain_checked_at   := null;
    new.custom_domain_check_result := null;
    new.custom_domain_dns_records  := '[]'::jsonb;
  end if;
  -- Un token nuevo es una verificación nueva: el resultado anterior era de otro.
  if new.custom_domain_token is distinct from old.custom_domain_token then
    new.custom_domain_checked_at   := null;
    new.custom_domain_check_result := null;
  end if;
  return new;
end;
$fn$;
revoke all on function ebim.sync_domain_state() from public, anon, authenticated;

drop trigger if exists store_settings_sync_domain_state on public.store_settings;
create trigger store_settings_sync_domain_state
  before update on public.store_settings
  for each row execute function ebim.sync_domain_state();

-- El INSERT del comercio tampoco puede nacer con estado de servidor. Las
-- escrituras UPDATE ya están cerradas por el GRANT por columna (las cuatro
-- columnas nuevas no lo tienen).
create or replace function ebim.guard_domain_verification()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  if current_user in ('anon', 'authenticated')
     and (new.custom_domain_status <> 'none' or new.custom_domain_verified_at is not null
          or new.custom_domain_token is not null
          or new.custom_domain_checked_at is not null or new.custom_domain_check_result is not null
          or new.custom_domain_connected_at is not null
          or coalesce(new.custom_domain_dns_records, '[]'::jsonb) <> '[]'::jsonb) then
    raise exception 'DOMINIO_SOLO_SERVIDOR: la verificacion del dominio la hace el servidor' using errcode = '42501';
  end if;
  return new;
end;
$fn$;
revoke all on function ebim.guard_domain_verification() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3 · Lo que ve la pantalla «Dominio»
--
-- Invoker: `ebim.managed_store` exige sesión, sociedad ACTIVA y owner/admin, y
-- una tienda de otro tenant ni se ve. El token va en la respuesta porque es lo
-- que el comercio publica en su DNS: no es un secreto, es la prueba.
-- ---------------------------------------------------------------------------
create or replace function public.store_domain_overview(p_store_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $fn$
declare
  v_store public.stores%rowtype;
  v_ss    public.store_settings%rowtype;
begin
  v_store := ebim.managed_store(p_store_id);

  select * into v_ss from public.store_settings ss where ss.store_id = v_store.id;

  return jsonb_build_object(
    'store_id',          v_store.id,
    'store_status',      v_store.status,
    'domain',            v_store.domain,
    'entitled',          ebim.has_capability(v_store.organization_id, v_store.company_id, 'content.white_label'),
    'status',            coalesce(v_ss.custom_domain_status, 'none'),
    'verification_host', case when v_store.domain is null then null else '_ebim-verify.' || v_store.domain end,
    'token',             v_ss.custom_domain_token,
    'verified_at',       v_ss.custom_domain_verified_at,
    'checked_at',        v_ss.custom_domain_checked_at,
    'check_result',      v_ss.custom_domain_check_result,
    'dns_records',       coalesce(v_ss.custom_domain_dns_records, '[]'::jsonb),
    'connected_at',      v_ss.custom_domain_connected_at
  );
end;
$fn$;

revoke all on function public.store_domain_overview(uuid) from public, anon;
grant execute on function public.store_domain_overview(uuid) to authenticated, service_role;

comment on function public.store_domain_overview(uuid) is
  'Estado del dominio propio de una tienda de la sociedad activa (owner/admin): token TXT, resultado de la ultima comprobacion, registros del hosting y conexion.';

-- ---------------------------------------------------------------------------
-- 4 · El resultado de la comprobación DNS — el único paso a `verified`
--
-- Lo llama `domain-verify` con service_role DESPUÉS de autorizar a quien pidió
-- la comprobación con su propio token (via `store_domain_overview`). Recibe el
-- dominio y el token que se comprobaron: si entre la lectura y la escritura el
-- comercio cambió el dominio o generó otro token, la comprobación ya no prueba
-- nada y se rechaza.
--
-- Un dominio ya verificado no se degrada porque el TXT haya desaparecido: es
-- habitual borrarlo después de verificar, y bajar la tienda por eso sería
-- castigar una limpieza de DNS.
-- ---------------------------------------------------------------------------
create or replace function public.store_domain_record_check(
  p_store_id     uuid,
  p_domain       text,
  p_token        text,
  p_result       text,
  p_requested_by uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_store  public.stores%rowtype;
  v_ss     public.store_settings%rowtype;
  v_status text;
begin
  if p_result is null or p_result not in ('ok', 'txt_missing', 'txt_mismatch', 'dns_unavailable') then
    raise exception 'DOMINIO_RESULTADO_INVALIDO: resultado de comprobacion desconocido' using errcode = '22023';
  end if;

  select * into v_store from public.stores s where s.id = p_store_id;
  if not found then
    raise exception 'TIENDA_NO_ENCONTRADA: la tienda no existe' using errcode = '22023';
  end if;

  select * into v_ss from public.store_settings ss where ss.store_id = p_store_id for update;
  if not found then
    raise exception 'TIENDA_NO_ENCONTRADA: la tienda no tiene ajustes' using errcode = '22023';
  end if;

  -- `company_is_entitled` y no `has_capability`: aquí no hay JWT de usuario.
  if not ebim.company_is_entitled(v_store.organization_id, v_store.company_id, 'content.white_label') then
    raise exception 'MODULO_NO_CONTRATADO: el dominio propio exige content.white_label' using errcode = '42501';
  end if;

  if v_store.domain is null
     or lower(v_store.domain) is distinct from lower(btrim(coalesce(p_domain, '')))
     or v_ss.custom_domain_token is null
     or v_ss.custom_domain_token is distinct from p_token then
    raise exception 'DOMINIO_VERIFICACION_OBSOLETA: el dominio o su token cambiaron durante la comprobacion'
      using errcode = '22023';
  end if;

  v_status := case
    when v_ss.custom_domain_status = 'verified' then 'verified'
    when p_result = 'ok' then 'verified'
    else 'failed'
  end;

  update public.store_settings ss
     set custom_domain_status       = v_status,
         custom_domain_verified_at  = case when v_status = 'verified'
                                           then coalesce(ss.custom_domain_verified_at, now())
                                           else null end,
         custom_domain_checked_at   = now(),
         custom_domain_check_result = p_result
   where ss.store_id = p_store_id
  returning * into v_ss;

  if v_status = 'verified' and p_result = 'ok' then
    perform ebim.audit(
      v_store.organization_id, v_store.company_id,
      'store.domain_verified', 'store', v_store.id, v_store.domain, v_store.id,
      '{}'::jsonb,
      jsonb_build_object('requested_by', p_requested_by, 'method', 'dns_txt')
    );
  end if;

  return jsonb_build_object(
    'status',       v_ss.custom_domain_status,
    'verified_at',  v_ss.custom_domain_verified_at,
    'checked_at',   v_ss.custom_domain_checked_at,
    'check_result', v_ss.custom_domain_check_result
  );
end;
$fn$;

revoke all on function public.store_domain_record_check(uuid, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.store_domain_record_check(uuid, text, text, text, uuid) to service_role;

comment on function public.store_domain_record_check(uuid, text, text, text, uuid) is
  'Registra la comprobacion DNS del TXT y, si coincide, pasa el dominio a verified. Solo servidor (domain-verify).';

-- ---------------------------------------------------------------------------
-- 5 · Operador: conectar el sitio
--
-- Cross-tenant a propósito: es la cola de trabajo del operador de la suite, no
-- una pantalla de un tenant. Sin EXECUTE para nadie salvo service_role (y el
-- dueño, que es quien corre la Management API). Se identifican por DOMINIO,
-- que es único y es lo que el operador tiene delante en el hosting.
-- ---------------------------------------------------------------------------
create or replace function ebim.custom_domains_overview()
returns table (
  domain          text,
  store_slug      text,
  store_status    text,
  organization_id uuid,
  company_id      uuid,
  status          text,
  verified_at     timestamptz,
  dns_records     jsonb,
  connected_at    timestamptz
)
language sql
stable
security definer
set search_path = ''
as $fn$
  select s.domain, s.slug, s.status::text, s.organization_id, s.company_id,
         ss.custom_domain_status, ss.custom_domain_verified_at,
         ss.custom_domain_dns_records, ss.custom_domain_connected_at
    from public.stores s
    join public.store_settings ss on ss.store_id = s.id
   where s.domain is not null
   order by (ss.custom_domain_status = 'verified' and ss.custom_domain_connected_at is null) desc,
            ss.custom_domain_verified_at desc nulls last, s.domain;
$fn$;

/** Registros válidos: lista de {type, host, value} con tipos de DNS conocidos. */
create or replace function ebim.custom_domain_records_or_fail(p_records jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $fn$
declare
  v_item jsonb;
begin
  if p_records is null or jsonb_typeof(p_records) <> 'array' or jsonb_array_length(p_records) > 8 then
    raise exception 'DOMINIO_REGISTROS_INVALIDOS: se espera una lista de hasta 8 registros' using errcode = '22023';
  end if;
  for v_item in select * from jsonb_array_elements(p_records) loop
    if jsonb_typeof(v_item) <> 'object'
       or coalesce(v_item ->> 'type', '') not in ('CNAME', 'A', 'AAAA', 'TXT', 'ALIAS')
       or char_length(coalesce(v_item ->> 'host', '')) not between 1 and 253
       or char_length(coalesce(v_item ->> 'value', '')) not between 1 and 512
       or (v_item - 'type' - 'host' - 'value' - 'purpose') <> '{}'::jsonb then
      raise exception 'DOMINIO_REGISTROS_INVALIDOS: cada registro es {type, host, value[, purpose]}' using errcode = '22023';
    end if;
  end loop;
  return p_records;
end;
$fn$;

create or replace function ebim.custom_domain_set_records(p_domain text, p_records jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_store public.stores%rowtype;
begin
  select * into v_store from public.stores s where lower(s.domain) = lower(btrim(coalesce(p_domain, '')));
  if not found then
    raise exception 'DOMINIO_NO_ENCONTRADO: ninguna tienda usa ese dominio' using errcode = '22023';
  end if;

  update public.store_settings ss
     set custom_domain_dns_records = ebim.custom_domain_records_or_fail(p_records)
   where ss.store_id = v_store.id
     and ss.custom_domain_status <> 'none';
  if not found then
    raise exception 'DOMINIO_SIN_RECLAMAR: el comercio aun no genero su registro de verificacion'
      using errcode = '22023';
  end if;

  perform ebim.audit(v_store.organization_id, v_store.company_id,
    'store.domain_records_set', 'store', v_store.id, v_store.domain, v_store.id,
    jsonb_build_object('records', p_records), '{}'::jsonb, 'service');
  return jsonb_build_object('domain', v_store.domain, 'records', p_records);
end;
$fn$;

create or replace function ebim.custom_domain_mark_connected(p_domain text, p_connected boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_store public.stores%rowtype;
  v_at    timestamptz;
begin
  select * into v_store from public.stores s where lower(s.domain) = lower(btrim(coalesce(p_domain, '')));
  if not found then
    raise exception 'DOMINIO_NO_ENCONTRADO: ninguna tienda usa ese dominio' using errcode = '22023';
  end if;

  if coalesce(p_connected, true) and not exists (
    select 1 from public.store_settings ss
     where ss.store_id = v_store.id and ss.custom_domain_status = 'verified'
  ) then
    raise exception 'DOMINIO_NO_VERIFICADO: no se conecta un dominio cuya propiedad no se comprobo'
      using errcode = '22023';
  end if;

  update public.store_settings ss
     set custom_domain_connected_at = case when coalesce(p_connected, true)
                                           then coalesce(ss.custom_domain_connected_at, now())
                                           else null end
   where ss.store_id = v_store.id
  returning ss.custom_domain_connected_at into v_at;

  perform ebim.audit(v_store.organization_id, v_store.company_id,
    case when coalesce(p_connected, true) then 'store.domain_connected' else 'store.domain_disconnected' end,
    'store', v_store.id, v_store.domain, v_store.id, '{}'::jsonb, '{}'::jsonb, 'service');
  return jsonb_build_object('domain', v_store.domain, 'connected_at', v_at);
end;
$fn$;

revoke all on function ebim.custom_domains_overview() from public, anon, authenticated;
revoke all on function ebim.custom_domain_records_or_fail(jsonb) from public, anon, authenticated;
revoke all on function ebim.custom_domain_set_records(text, jsonb) from public, anon, authenticated;
revoke all on function ebim.custom_domain_mark_connected(text, boolean) from public, anon, authenticated;
grant execute on function ebim.custom_domains_overview() to service_role;
grant execute on function ebim.custom_domain_records_or_fail(jsonb) to service_role;
grant execute on function ebim.custom_domain_set_records(text, jsonb) to service_role;
grant execute on function ebim.custom_domain_mark_connected(text, boolean) to service_role;

comment on function ebim.custom_domains_overview() is
  'Operador: todos los dominios propios, primero los verificados sin conectar. Cross-tenant, solo servidor.';
comment on function ebim.custom_domain_set_records(text, jsonb) is
  'Operador: registros DNS que el hosting asigno a ese dominio, para la guia del comercio.';
comment on function ebim.custom_domain_mark_connected(text, boolean) is
  'Operador: el sitio ya se sirve en el dominio (hosting + URL permitidas de Auth). Exige dominio verificado.';
