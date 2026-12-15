-- =============================================================================
-- MFA, fase 2: sesión viva, verificación reciente y recuperación (2026-12-15).
--
-- Sobre 20261215100000_mfa_aal2.sql. Tres piezas del estándar EBIM de MFA:
--
-- 1. **Tokens revocados en rutas críticas.** Un JWT sigue siendo válido hasta
--    que vence aunque su sesión se haya cerrado (cambio de factor, recuperación,
--    «cerrar todas las sesiones»). Las Edge Functions ya lo rechazan: validan con
--    `auth.getUser()` y el servidor de Auth comprueba la sesión. PostgREST no:
--    acepta cualquier JWT con firma válida. `ebim.session_is_active()` mira la
--    sesión del token en `auth.sessions` y lo usan las RPC críticas de MFA.
--
-- 2. **Verificación reciente para cambios sensibles.** AAL2 no basta para
--    quitarle el factor a otra persona: hay que haber pasado el reto TOTP hace
--    poco (`amr` del JWT, entrada `totp` con su `timestamp`).
--
-- 3. **Recuperación ante pérdida del dispositivo** (`mfa_reset_member`): el owner
--    o un admin, tras verificar a la persona por otro canal, le quita el factor y
--    le cierra TODAS las sesiones, con motivo, auditoría y aviso por correo. La
--    persona vuelve a entrar con su contraseña y, si su rol está obligado, el
--    front la lleva a enrolar un factor nuevo antes de devolverle el acceso.
--
-- Límites, a propósito (decisiones abiertas del operador, ver STATE.md):
--   · No se recupera al OWNER desde aquí: no hay nadie por encima en el tenant.
--     Su recuperación la hará el operador de la plataforma.
--   · No se recupera a quien es miembro de OTRA organización: el factor es de la
--     persona, no del tenant, y borrarlo desde un tenant le bajaría la seguridad
--     en el otro.
--   · Uno mismo cambia su factor desde Mi perfil (Supabase Auth ya exige AAL2
--     para quitar un factor verificado), no con esta función.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Sesión viva.
--
-- Sin `session_id` en el token (JWT de terceros del hub, Modo A) no hay sesión
-- local que mirar y se acepta: la firma ya la validó la plataforma.
-- ---------------------------------------------------------------------------
create or replace function ebim.session_is_active()
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select case
    when ebim.safe_uuid(ebim.claims() ->> 'session_id') is null then true
    else exists (
      select 1 from auth.sessions s
       where s.id      = ebim.safe_uuid(ebim.claims() ->> 'session_id')
         and s.user_id = ebim.user_id()
         and (s.not_after is null or s.not_after > now())
    )
  end;
$fn$;
comment on function ebim.session_is_active() is
  'La sesión del JWT sigue abierta en auth.sessions (sin session_id: token de terceros, se acepta). Para RPC críticas: PostgREST no comprueba revocación.';

-- ---------------------------------------------------------------------------
-- Verificación reciente: el reto TOTP se pasó hace como mucho p_seconds.
-- ---------------------------------------------------------------------------
create or replace function ebim.mfa_verified_within(p_seconds integer)
returns boolean
language sql
stable
set search_path = ''
as $fn$
  select ebim.session_aal() = 'aal2'
     and exists (
       select 1
         from jsonb_array_elements(
                case when jsonb_typeof(ebim.claims() -> 'amr') = 'array'
                     then ebim.claims() -> 'amr' else '[]'::jsonb end) a
        where a ->> 'method' = 'totp'
          and (a ->> 'timestamp') ~ '^[0-9]{1,12}$'
          and (a ->> 'timestamp')::bigint >= extract(epoch from now())::bigint - greatest(p_seconds, 0)
     );
$fn$;
comment on function ebim.mfa_verified_within(integer) is
  'AAL2 y reto TOTP pasado hace como mucho p_seconds (claim amr). Para cambios sensibles.';

revoke execute on function ebim.session_is_active(), ebim.mfa_verified_within(integer) from public, anon;
grant execute on function ebim.session_is_active(), ebim.mfa_verified_within(integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- mfa_settings_set: igual que en 20261215100000, más la sesión viva.
-- ---------------------------------------------------------------------------
create or replace function public.mfa_settings_set(p_required_roles public.app_role[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_org     uuid := ebim.org_id();
  v_company uuid := ebim.active_company();
  v_role    public.app_role;
  v_prev    public.app_role[];
  v_new     public.app_role[];
  v_id      uuid;
begin
  if not ebim.session_is_active() then
    raise exception 'SESION_REVOCADA: la sesión se cerró; vuelve a iniciar sesión'
      using errcode = '42501';
  end if;

  if v_org is null or v_company is null
     or not ebim.has_role(v_org, v_company, array['owner', 'admin']::public.app_role[]) then
    raise exception 'MFA_NO_AUTORIZADO: solo el propietario o un administrador cambia la política de MFA'
      using errcode = '42501';
  end if;

  v_new := array(select distinct r from unnest(coalesce(p_required_roles, '{}'::public.app_role[])) r
                  where r is not null order by r);
  v_role := ebim.member_role(v_org, v_company);

  if v_role = any (v_new) and ebim.session_aal() <> 'aal2' then
    raise exception 'MFA_ACTIVA_TU_FACTOR: verifica tu app autenticadora antes de exigir MFA a tu propio rol'
      using errcode = '22023';
  end if;

  select s.required_roles into v_prev
    from public.mfa_settings s
   where s.organization_id = v_org and s.company_id = v_company;

  insert into public.mfa_settings as s (organization_id, company_id, required_roles, updated_by)
  values (v_org, v_company, v_new, ebim.user_id())
  on conflict (company_id, organization_id)
  do update set required_roles = excluded.required_roles, updated_by = excluded.updated_by
  returning s.id into v_id;

  if v_prev is distinct from v_new then
    perform ebim.audit(
      v_org, v_company, 'mfa.policy_updated', 'mfa_settings', v_id, null, null,
      jsonb_build_object('required_roles',
        jsonb_build_object('from', to_jsonb(coalesce(v_prev, '{}'::public.app_role[])), 'to', to_jsonb(v_new))));
  end if;

  return jsonb_build_object('required_roles', to_jsonb(v_new));
end;
$fn$;

-- ---------------------------------------------------------------------------
-- Recuperación: quitar el factor de un miembro y cerrarle todas las sesiones.
-- ---------------------------------------------------------------------------
create or replace function public.mfa_reset_member(p_user_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_org      uuid := ebim.org_id();
  v_company  uuid := ebim.active_company();
  v_reason   text := btrim(coalesce(p_reason, ''));
  v_member   public.tenant_members%rowtype;
  v_factors  integer;
  v_sessions integer;
begin
  if not ebim.session_is_active() then
    raise exception 'SESION_REVOCADA: la sesión se cerró; vuelve a iniciar sesión'
      using errcode = '42501';
  end if;

  if v_org is null or v_company is null
     or not ebim.has_role(v_org, v_company, array['owner', 'admin']::public.app_role[]) then
    raise exception 'MFA_NO_AUTORIZADO: solo el propietario o un administrador recupera el acceso de un miembro'
      using errcode = '42501';
  end if;

  -- 15 minutos: lo bastante para verificar a la persona por teléfono, no para
  -- dejar una sesión AAL2 de ayer quitando factores.
  if not ebim.mfa_verified_within(900) then
    raise exception 'MFA_VERIFICACION_RECIENTE: vuelve a ingresar el código de tu app autenticadora'
      using errcode = '42501';
  end if;

  if char_length(v_reason) < 10 or char_length(v_reason) > 300 then
    raise exception 'MOTIVO_REQUERIDO: explica en 10 a 300 caracteres cómo verificaste a la persona'
      using errcode = '22023';
  end if;

  if p_user_id is null or p_user_id = ebim.user_id() then
    raise exception 'MFA_RESET_PROPIO: tu propio factor se cambia desde Mi perfil'
      using errcode = '22023';
  end if;

  select * into v_member
    from public.tenant_members m
   where m.organization_id = v_org
     and m.company_id      = v_company
     and m.user_id         = p_user_id
     and m.status          = 'active';
  if not found then
    raise exception 'MIEMBRO_NO_ENCONTRADO: esa persona no es miembro activo de esta sociedad'
      using errcode = '22023';
  end if;

  if v_member.role = 'owner' then
    raise exception 'MFA_RESET_OWNER: la recuperación del propietario la hace el operador de la plataforma'
      using errcode = '42501';
  end if;

  if exists (
    select 1 from public.tenant_members o
     where o.user_id = p_user_id and o.status = 'active' and o.organization_id <> v_org
  ) then
    raise exception 'MFA_RESET_OTRA_ORGANIZACION: la persona también trabaja en otra organización; la recuperación la hace el operador'
      using errcode = '42501';
  end if;

  delete from auth.mfa_factors f where f.user_id = p_user_id;
  get diagnostics v_factors = row_count;

  -- Cierra TODAS sus sesiones: un token robado con el dispositivo deja de abrir
  -- las RPC críticas al instante y las Edge Functions en cuanto refresque.
  delete from auth.sessions s where s.user_id = p_user_id;
  get diagnostics v_sessions = row_count;

  perform ebim.audit(
    v_org, v_company, 'mfa.factor_reset', 'tenant_member', v_member.id, null, null,
    jsonb_build_object('factors_removed', v_factors, 'sessions_revoked', v_sessions),
    jsonb_build_object('reason', v_reason, 'target_role', v_member.role::text));

  perform ebim.queue_notification_email(
    v_org, v_company, null, 'member.mfa_reset', v_member.email,
    jsonb_build_object('path', '/app'),
    'member.mfa_reset:' || v_member.id::text || ':' || extract(epoch from now())::bigint::text);

  return jsonb_build_object('factors_removed', v_factors, 'sessions_revoked', v_sessions);
end;
$fn$;
revoke execute on function public.mfa_reset_member(uuid, text) from public, anon, authenticated;
grant execute on function public.mfa_reset_member(uuid, text) to authenticated;
comment on function public.mfa_reset_member(uuid, text) is
  'Recuperación por pérdida del dispositivo: owner/admin con reto TOTP reciente quita el factor de un miembro (no owner, sin otra organización), cierra sus sesiones, audita y avisa.';
