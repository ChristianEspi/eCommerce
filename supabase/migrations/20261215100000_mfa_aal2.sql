-- =============================================================================
-- MFA con app autenticadora (TOTP), fase 1: la base exige AAL2 (2026-12-15).
--
-- Estándar transversal EBIM «Autenticación multifactor» (02-dic-2026): el
-- acceso protegido a datos y archivos exige `aal = aal2` en el JWT, aplicado en
-- RLS, Storage y RPC. El factor lo gestiona Supabase Auth (auth.mfa_factors);
-- esta migración solo decide CUÁNDO se exige.
--
-- ## Regla
--
-- Una membresía cuenta (member_role / can_access / has_role / member_companies /
-- has_role_companies) solo si la sesión cumple MFA:
--
--   aal2   OR   NOT ( el usuario ya tiene un factor verificado
--                      OR su rol está en mfa_settings.required_roles de esa sociedad )
--
--   · Quien enroló un factor queda protegido por él: una sesión de un solo
--     factor (AAL1) ya no le abre los datos. Es la regla que recomienda Supabase.
--   · La obligación por rol se activa POR SOCIEDAD (principio 4 del contrato:
--     todo activable desde Configuración). Nace vacía: con la lista vacía y sin
--     factores, NADA cambia para nadie. Activar por grupos = añadir roles.
--
-- ## Dónde se aplica
--
-- En las cinco funciones de membresía, que son el único camino a los datos del
-- backoffice: 273 policies van por `has_role_companies` / `member_companies`
-- (InitPlan, una vez por consulta), las RPC usan `can_access` / `has_role`, y
-- las cuatro funciones de Storage (`can_write_*_object`) llaman a `has_role`.
-- Los cuerpos son los de 20260827090100 y 20260923100000 más UNA condición.
--
-- Lo que NO pasa por aquí, a propósito:
--   · Vitrina y comprador (anon / consumidor / B2B): no son miembros del tenant.
--     Quedan fuera de la primera etapa del estándar.
--   · M2M (API del ERP, platform-provisioning, webhooks, workers): no usan sesión
--     de usuario. Las Edge Functions que actúan POR un usuario se tratan en la
--     fase 2 (`requireVerifiedTenantContext`).
--   · `tenants_select_member`: una sesión AAL1 sigue viendo nombre y estado de su
--     tenant, que el front necesita para mostrar el paso de MFA.
--
-- El Super Admin de suite (contrato §13) sigue la regla del factor voluntario:
-- si tiene un factor verificado, sus atajos de operador exigen AAL2. La
-- obligación para él se enciende en la activación (fase de piloto), no aquí,
-- para no dejar al operador fuera antes de que exista la pantalla del código.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Nivel de la sesión y factor verificado.
-- ---------------------------------------------------------------------------
create or replace function ebim.session_aal()
returns text
language sql
stable
set search_path = ''
as $fn$
  select coalesce(nullif(ebim.claims() ->> 'aal', ''), 'aal1');
$fn$;
comment on function ebim.session_aal() is
  'Nivel de autenticación de la sesión (claim aal del JWT de Supabase): aal1 o aal2. Sin claim = aal1.';

-- `auth.mfa_factors` no es legible para `authenticated`: se consulta desde una
-- función definer que solo responde sobre el `sub` del token.
create or replace function ebim.has_verified_factor()
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select ebim.user_id() is not null
     and exists (
       select 1 from auth.mfa_factors f
        where f.user_id = ebim.user_id()
          and f.status::text = 'verified'
     );
$fn$;
comment on function ebim.has_verified_factor() is
  '¿El usuario del token tiene un factor MFA verificado? Solo responde sobre sí mismo.';

-- ---------------------------------------------------------------------------
-- Política por sociedad: qué roles DEBEN usar segundo factor.
-- ---------------------------------------------------------------------------
create table if not exists public.mfa_settings (
  id              uuid              primary key default gen_random_uuid(),
  organization_id uuid              not null,
  company_id      uuid              not null,
  required_roles  public.app_role[] not null default '{}',
  updated_by      uuid,
  created_at      timestamptz       not null default now(),
  updated_at      timestamptz       not null default now(),
  constraint mfa_settings_tenant_key unique (id, organization_id, company_id),
  constraint mfa_settings_company_key unique (company_id, organization_id)
);

drop trigger if exists mfa_settings_set_updated_at on public.mfa_settings;
create trigger mfa_settings_set_updated_at
  before update on public.mfa_settings
  for each row execute function ebim.set_updated_at();

alter table public.mfa_settings enable row level security;
alter table public.mfa_settings force  row level security;
revoke all on public.mfa_settings from public, anon, authenticated;
-- Se escribe solo con `mfa_settings_set`: valida, evita el autobloqueo y audita.
grant select on public.mfa_settings to authenticated;
grant all on public.mfa_settings to service_role;

drop policy if exists mfa_settings_select_member on public.mfa_settings;
create policy mfa_settings_select_member on public.mfa_settings
  for select to authenticated
  using (organization_id = (select ebim.org_id()) and company_id = any ((select ebim.member_companies())::uuid[]));

comment on table public.mfa_settings is
  'Roles que deben usar segundo factor (TOTP) en la sociedad. Vacío = obligación apagada; el factor voluntario se respeta siempre.';

-- Guardián del ciclo de vida (suspensión desde MasterAdmin), como toda tabla de
-- negocio: un tenant suspendido no cambia su política.
select platform_lifecycle.ensure_guards();

create or replace function ebim.mfa_required_roles(p_organization_id uuid, p_company_id uuid)
returns public.app_role[]
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce(
    (select s.required_roles from public.mfa_settings s
      where s.organization_id = p_organization_id and s.company_id = p_company_id),
    '{}'::public.app_role[]);
$fn$;

/**
 * ¿La sesión cumple MFA para esta membresía? AAL2 primero: es lo barato y lo
 * que tendrá quien ya pasó el reto, así que no consulta nada más.
 */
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
    else not (p_role = any (ebim.mfa_required_roles(p_organization_id, p_company_id)))
  end;
$fn$;
comment on function ebim.mfa_satisfied(uuid, uuid, public.app_role) is
  'aal2, o sin factor verificado y con un rol que la sociedad no obliga. Condición de toda membresía.';

-- ---------------------------------------------------------------------------
-- Las cinco funciones de membresía, con la condición de MFA.
-- ---------------------------------------------------------------------------
create or replace function ebim.member_role(p_organization_id uuid, p_company_id uuid)
returns public.app_role
language sql
stable
security definer
set search_path = ''
as $fn$
  select m.role
  from public.tenant_members m
  join public.tenants t on t.organization_id = m.organization_id
  where m.organization_id = p_organization_id
    and m.company_id      = p_company_id
    and m.user_id         = ebim.user_id()
    and m.status          = 'active'
    and t.status          = 'active'
    and ebim.mfa_satisfied(m.organization_id, m.company_id, m.role)
  limit 1;
$fn$;

create or replace function ebim.member_companies()
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce(array_agg(m.company_id), '{}'::uuid[])
    from public.tenant_members m
    join public.tenants t on t.organization_id = m.organization_id
   where ebim.user_id()    is not null
     and m.organization_id = ebim.org_id()
     and m.company_id      = any (ebim.companies())
     and m.user_id         = ebim.user_id()
     and m.status          = 'active'
     and t.status          = 'active'
     and ebim.mfa_satisfied(m.organization_id, m.company_id, m.role);
$fn$;

create or replace function ebim.has_role_companies(p_roles public.app_role[])
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce(array_agg(m.company_id), '{}'::uuid[])
    from public.tenant_members m
    join public.tenants t on t.organization_id = m.organization_id
   where ebim.user_id()    is not null
     and m.organization_id = ebim.org_id()
     and m.company_id      = any (ebim.companies())
     and m.user_id         = ebim.user_id()
     and m.status          = 'active'
     and t.status          = 'active'
     and m.role            = any (p_roles)
     and ebim.mfa_satisfied(m.organization_id, m.company_id, m.role);
$fn$;
-- `can_access` y `has_role` no cambian de cuerpo: ya exigen `member_role`.

-- Super Admin de suite: el factor voluntario también le protege.
create or replace function ebim.is_suite_super_admin()
returns boolean
language sql
stable
set search_path = ''
as $fn$
  select ebim.email() = 'dcalagua@ebim.pe'
     and (ebim.session_aal() = 'aal2' or not ebim.has_verified_factor());
$fn$;

revoke execute on function
  ebim.session_aal(),
  ebim.has_verified_factor(),
  ebim.mfa_required_roles(uuid, uuid),
  ebim.mfa_satisfied(uuid, uuid, public.app_role)
from public, anon;
grant execute on function
  ebim.session_aal(),
  ebim.has_verified_factor(),
  ebim.mfa_required_roles(uuid, uuid),
  ebim.mfa_satisfied(uuid, uuid, public.app_role)
to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Lo que lee el front para decidir: reto, alta del factor o paso libre.
--
-- Debe responder en AAL1 —es justo cuando hace falta— así que NO usa
-- `member_role` (que ahora devuelve null a quien no cumple). Solo habla del
-- usuario del token y de su sociedad activa.
-- ---------------------------------------------------------------------------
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
           coalesce((select m.role = any (ebim.mfa_required_roles(m.organization_id, m.company_id)) from m), false)
             as role_required
  )
  select jsonb_build_object(
    'aal',           s.aal,
    'has_factor',    s.has_factor,
    'role',          s.role,
    'role_required', s.role_required,
    'required',      s.has_factor or s.role_required,
    'satisfied',     s.aal = 'aal2' or not (s.has_factor or s.role_required)
  )
  from s;
$fn$;
revoke execute on function public.my_mfa_status() from public, anon, authenticated;
grant execute on function public.my_mfa_status() to authenticated;
comment on function public.my_mfa_status() is
  'Estado MFA del usuario en su sociedad activa: aal, factor, rol, si se exige y si la sesión ya cumple. Responde también en AAL1.';

-- ---------------------------------------------------------------------------
-- Cambiar la política de la sociedad activa.
--
--  · Solo owner/admin (con `has_role`, que ya exige MFA si a ellos se les exige).
--  · No te puedes obligar a ti mismo sin estar en AAL2: el cambio te dejaría
--    fuera en el acto, sin factor con que volver a entrar.
--  · Se audita con la lista anterior y la nueva.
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
revoke execute on function public.mfa_settings_set(public.app_role[]) from public, anon, authenticated;
grant execute on function public.mfa_settings_set(public.app_role[]) to authenticated;
