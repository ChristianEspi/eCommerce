-- =============================================================================
-- MFA · estado del equipo, avisos de cambios de factor y días de gracia
-- (MFA-10, MFA-11 y MFA-04 de la lista de actividades, 2026-12-15).
--
-- Sobre 20261215100000 / 110000 / 160000.
--
-- 1. Días de gracia (MFA-04). Al obligar un rol nuevo se puede dar un plazo:
--    durante ese plazo la persona entra sin el código y el backoffice le avisa
--    «tu rol lo exigirá desde el día X». Se guarda por ROL
--    (`mfa_settings.pending`, {rol: vence}), así un plazo nuevo no alarga el de
--    otro rol ni reabre uno vencido. Vencido el plazo, el rol cuenta como
--    obligado sin que nada tenga que correr: la regla mira la hora.
-- 2. Estado del equipo (MFA-10). `mfa_team_status()`: quién de la sociedad
--    activa tiene app vinculada. Solo owner/admin; solo sobre esa sociedad.
-- 3. Avisos (MFA-11). `mfa_record_event('factor_added'|'factor_removed')` lo
--    llama el front tras vincular o quitar una app. No se fía de la llamada: el
--    alta solo se registra si de verdad hay un factor verificado reciente. Deja
--    bitácora (`mfa.factor_added` / `mfa.factor_removed`) y avisa por correo a
--    la cuenta de Auth. Si alguien lo llama sin motivo, a lo sumo se manda a sí
--    mismo un aviso, y la clave de deduplicación lo limita a uno por minuto.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1 · Días de gracia
-- ---------------------------------------------------------------------------
alter table public.mfa_settings
  add column if not exists pending    jsonb   not null default '{}'::jsonb,
  add column if not exists grace_days integer not null default 0;

alter table public.mfa_settings drop constraint if exists mfa_settings_pending_object;
alter table public.mfa_settings drop constraint if exists mfa_settings_grace_days_range;
alter table public.mfa_settings
  add constraint mfa_settings_pending_object check (jsonb_typeof(pending) = 'object'),
  add constraint mfa_settings_grace_days_range check (grace_days between 0 and 30);

comment on column public.mfa_settings.pending is
  'Roles obligados con plazo de gracia: {rol: fecha ISO desde la que se exige}. Vencido, cuenta como obligado.';

/** ¿El rol está obligado YA en la sociedad (incluye plazos vencidos)? */
create or replace function ebim.mfa_role_required(p_organization_id uuid, p_company_id uuid, p_role public.app_role)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce((
    select p_role = any (s.required_roles)
        or coalesce((s.pending ->> p_role::text)::timestamptz <= now(), false)
      from public.mfa_settings s
     where s.organization_id = p_organization_id and s.company_id = p_company_id
  ), false);
$fn$;

/** Hasta cuándo dura el plazo de gracia de ese rol (null si no tiene o ya venció). */
create or replace function ebim.mfa_role_grace_until(p_organization_id uuid, p_company_id uuid, p_role public.app_role)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $fn$
  select (s.pending ->> p_role::text)::timestamptz
    from public.mfa_settings s
   where s.organization_id = p_organization_id and s.company_id = p_company_id
     and (s.pending ->> p_role::text)::timestamptz > now();
$fn$;

-- La lista EFECTIVA de roles obligados (los de plazo vencido incluidos).
create or replace function ebim.mfa_required_roles(p_organization_id uuid, p_company_id uuid)
returns public.app_role[]
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce(array(
    select r from unnest(enum_range(null::public.app_role)) r
     where ebim.mfa_role_required(p_organization_id, p_company_id, r)
     order by r
  ), '{}'::public.app_role[]);
$fn$;

create or replace function ebim.mfa_satisfied(p_organization_id uuid, p_company_id uuid, p_role public.app_role)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select case
    when ebim.session_aal() = 'aal2' then true
    when ebim.has_verified_factor() then false
    else not ebim.mfa_role_required(p_organization_id, p_company_id, p_role)
  end;
$fn$;

revoke execute on function
  ebim.mfa_role_required(uuid, uuid, public.app_role),
  ebim.mfa_role_grace_until(uuid, uuid, public.app_role)
from public, anon;
grant execute on function
  ebim.mfa_role_required(uuid, uuid, public.app_role),
  ebim.mfa_role_grace_until(uuid, uuid, public.app_role)
to authenticated, service_role;

-- my_mfa_status: igual que antes, más `grace_until` para el aviso del front.
create or replace function public.my_mfa_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $fn$
  with m as (
    select m.organization_id, m.company_id, m.role
      from public.tenant_members m
      join public.tenants t on t.organization_id = m.organization_id
     where ebim.user_id()    is not null
       and m.user_id         = ebim.user_id()
       and m.organization_id = ebim.org_id()
       and m.company_id      = ebim.active_company()
       and m.status          = 'active'
       and t.status          = 'active'
     limit 1
  ), s as (
    select ebim.session_aal() as aal,
           ebim.has_verified_factor() as has_factor,
           (select role from m) as role,
           coalesce((select ebim.mfa_role_required(m.organization_id, m.company_id, m.role) from m), false)
             as role_required,
           (select ebim.mfa_role_grace_until(m.organization_id, m.company_id, m.role) from m) as grace_until
  )
  select jsonb_build_object(
    'aal',           s.aal,
    'has_factor',    s.has_factor,
    'role',          s.role,
    'role_required', s.role_required,
    'grace_until',   s.grace_until,
    'required',      s.has_factor or s.role_required,
    'satisfied',     s.aal = 'aal2' or not (s.has_factor or s.role_required)
  )
  from s;
$fn$;

-- mfa_settings_set: nueva firma con días de gracia. La de un argumento se
-- retira para que PostgREST no tenga dos candidatas.
drop function if exists public.mfa_settings_set(public.app_role[]);

create or replace function public.mfa_settings_set(p_required_roles public.app_role[], p_grace_days integer default 0)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_org       uuid := ebim.org_id();
  v_company   uuid := ebim.active_company();
  v_role      public.app_role;
  v_prev      public.mfa_settings%rowtype;
  v_desired   public.app_role[];
  v_effective public.app_role[];
  v_required  public.app_role[];
  v_pending   jsonb := '{}'::jsonb;
  v_prev_pend jsonb;
  v_grace     integer := coalesce(p_grace_days, 0);
  v_r         public.app_role;
  v_id        uuid;
begin
  if not ebim.session_is_active() then
    raise exception 'SESION_REVOCADA: la sesión se cerró; vuelve a iniciar sesión' using errcode = '42501';
  end if;

  if v_org is null or v_company is null
     or not ebim.has_role(v_org, v_company, array['owner', 'admin']::public.app_role[]) then
    raise exception 'MFA_NO_AUTORIZADO: solo el propietario o un administrador cambia la política de MFA'
      using errcode = '42501';
  end if;

  if v_grace < 0 or v_grace > 30 then
    raise exception 'MFA_GRACIA_INVALIDA: los días de gracia van de 0 a 30' using errcode = '22023';
  end if;

  v_desired := array(select distinct r from unnest(coalesce(p_required_roles, '{}'::public.app_role[])) r
                      where r is not null order by r);
  v_role := ebim.member_role(v_org, v_company);

  select * into v_prev from public.mfa_settings s
   where s.organization_id = v_org and s.company_id = v_company;
  v_effective := ebim.mfa_required_roles(v_org, v_company);
  -- Sin fila previa, `v_prev` es todo null: un null aquí haría que un rol nuevo sin
  -- gracia se cayera de la lista.
  v_prev_pend := coalesce(v_prev.pending, '{}'::jsonb);

  -- Qué queda obligado ya y qué con plazo:
  --  · lo que ya se exigía sigue exigiéndose (no se le «regala» un plazo nuevo);
  --  · lo que tenía plazo vigente lo conserva tal cual;
  --  · lo nuevo, con gracia > 0, recibe el plazo; con gracia 0, se exige ya.
  v_required := array(select r from unnest(v_desired) r
                       where r = any (v_effective)
                          or (v_grace = 0 and not (v_prev_pend ? r::text
                                                   and (v_prev_pend ->> r::text)::timestamptz > now())));
  foreach v_r in array v_desired loop
    if v_r = any (v_required) then
      continue;
    end if;
    if v_prev_pend ? v_r::text and (v_prev_pend ->> v_r::text)::timestamptz > now() then
      v_pending := v_pending || jsonb_build_object(v_r::text, v_prev_pend ->> v_r::text);
    else
      v_pending := v_pending || jsonb_build_object(v_r::text, to_jsonb(now() + make_interval(days => v_grace)));
    end if;
  end loop;

  -- No te obligues a ti mismo YA sin estar en AAL2 (con plazo sí se puede).
  if v_role = any (v_required) and ebim.session_aal() <> 'aal2' then
    raise exception 'MFA_ACTIVA_TU_FACTOR: verifica tu app autenticadora antes de exigir MFA a tu propio rol'
      using errcode = '22023';
  end if;

  insert into public.mfa_settings as s (organization_id, company_id, required_roles, pending, grace_days, updated_by)
  values (v_org, v_company, v_required, v_pending, v_grace, ebim.user_id())
  on conflict (company_id, organization_id)
  do update set required_roles = excluded.required_roles, pending = excluded.pending,
                grace_days = excluded.grace_days, updated_by = excluded.updated_by
  returning s.id into v_id;

  if v_prev.required_roles is distinct from v_required or v_prev_pend is distinct from v_pending then
    perform ebim.audit(
      v_org, v_company, 'mfa.policy_updated', 'mfa_settings', v_id, null, null,
      jsonb_build_object(
        'required_roles', jsonb_build_object('from', to_jsonb(coalesce(v_prev.required_roles, '{}'::public.app_role[])),
                                             'to', to_jsonb(v_required)),
        'pending', jsonb_build_object('from', v_prev_pend, 'to', v_pending)),
      jsonb_build_object('grace_days', v_grace));
  end if;

  return jsonb_build_object('required_roles', to_jsonb(v_required), 'pending', v_pending, 'grace_days', v_grace);
end;
$fn$;
revoke execute on function public.mfa_settings_set(public.app_role[], integer) from public, anon, authenticated;
grant execute on function public.mfa_settings_set(public.app_role[], integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 2 · Estado del equipo
-- ---------------------------------------------------------------------------
create or replace function public.mfa_team_status()
returns table (user_id uuid, has_factor boolean, factors integer)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  v_org     uuid := ebim.org_id();
  v_company uuid := ebim.active_company();
begin
  if v_org is null or v_company is null
     or not ebim.has_role(v_org, v_company, array['owner', 'admin']::public.app_role[]) then
    raise exception 'MFA_NO_AUTORIZADO: solo el propietario o un administrador ve el estado del equipo'
      using errcode = '42501';
  end if;

  return query
    select m.user_id,
           exists (select 1 from auth.mfa_factors f where f.user_id = m.user_id and f.status::text = 'verified'),
           (select count(*)::integer from auth.mfa_factors f where f.user_id = m.user_id and f.status::text = 'verified')
      from public.tenant_members m
     where m.organization_id = v_org and m.company_id = v_company;
end;
$fn$;
revoke execute on function public.mfa_team_status() from public, anon, authenticated;
grant execute on function public.mfa_team_status() to authenticated;
comment on function public.mfa_team_status() is
  'Quién de la sociedad activa tiene app autenticadora vinculada. Solo owner/admin, solo su sociedad.';

-- ---------------------------------------------------------------------------
-- 3 · Bitácora y aviso de los cambios del propio factor
-- ---------------------------------------------------------------------------
create or replace function public.mfa_record_event(p_event text)
returns void
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_uid    uuid := ebim.user_id();
  v_org    uuid := ebim.org_id();
  v_comp   uuid := ebim.active_company();
  v_member public.tenant_members%rowtype;
  v_email  text;
  v_kind   text;
begin
  if v_uid is null or not ebim.session_is_active() then
    raise exception 'SESION_REVOCADA: la sesión se cerró; vuelve a iniciar sesión' using errcode = '42501';
  end if;
  if p_event not in ('factor_added', 'factor_removed') then
    raise exception 'MFA_EVENTO_INVALIDO: evento desconocido' using errcode = '22023';
  end if;

  -- Un alta solo se registra si de verdad hay un factor verificado reciente.
  if p_event = 'factor_added' and not exists (
    select 1 from auth.mfa_factors f
     where f.user_id = v_uid and f.status::text = 'verified'
       and greatest(f.created_at, f.updated_at) > now() - interval '15 minutes'
  ) then
    raise exception 'MFA_EVENTO_INVALIDO: no hay una app vinculada recientemente' using errcode = '22023';
  end if;

  select * into v_member from public.tenant_members m
   where m.user_id = v_uid and m.organization_id = v_org and m.company_id = v_comp and m.status = 'active'
   limit 1;
  if not found then
    return;  -- sin membresía en la sociedad activa no hay bitácora del tenant que escribir
  end if;

  v_kind := case p_event when 'factor_added' then 'member.mfa_enabled' else 'member.mfa_disabled' end;

  perform ebim.audit(v_org, v_comp,
    case p_event when 'factor_added' then 'mfa.factor_added' else 'mfa.factor_removed' end,
    'tenant_member', v_member.id, null, null, '{}'::jsonb,
    jsonb_build_object('aal', ebim.session_aal()));

  select lower(u.email) into v_email from auth.users u where u.id = v_uid;
  if v_email is not null then
    perform ebim.queue_notification_email(
      v_org, v_comp, null, v_kind, v_email, jsonb_build_object('path', '/app'),
      v_kind || ':' || v_uid::text || ':' || (extract(epoch from now())::bigint / 60)::text);
  end if;
end;
$fn$;
revoke execute on function public.mfa_record_event(text) from public, anon, authenticated;
grant execute on function public.mfa_record_event(text) to authenticated;
comment on function public.mfa_record_event(text) is
  'Registra en la bitácora y avisa por correo que la persona vinculó o quitó su app autenticadora. Valida el alta contra auth.mfa_factors.';
