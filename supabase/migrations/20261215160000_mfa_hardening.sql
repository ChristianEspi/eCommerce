-- =============================================================================
-- MFA · endurecimiento tras la revisión de seguridad (QA-01, 2026-12-15).
--
-- Sobre 20261215100000 y 20261215110000. Cuatro hallazgos confirmados:
--
-- 1. `mfa_reset_member` podía alcanzar a personas AJENAS al tenant. Un owner/
--    admin puede crear la fila de `tenant_members` de cualquier cuenta de Auth
--    (`add_tenant_member` o un INSERT directo) y el borrado del factor y de las
--    sesiones es GLOBAL para la persona. Ahora se rechaza al objetivo si:
--      · es `@ebim.pe` (operador de la plataforma, contrato §13);
--      · tiene CUALQUIER otra membresía, en cualquier sociedad y estado;
--      · es comprador (cuenta B2B o consumidor) en cualquier tienda.
--    Así solo se recupera a quien únicamente trabaja en esta sociedad.
-- 2. El aviso iba a `tenant_members.email`, que un admin podía editar para
--    desviarlo. Ahora va al correo de `auth.users`, que el tenant no toca.
-- 3. `authenticated` podía actualizar TODAS las columnas de `tenant_members`
--    (incluidos `email` y `user_id`). La app solo cambia `role` y `status`.
-- 4. Tras cerrar las sesiones, el JWT ya emitido seguía abriendo la RLS hasta
--    vencer. Las funciones de membresía exigen ahora la sesión viva
--    (`ebim.session_is_active`, que acepta tokens sin `session_id`).
--
-- Y `@ebim.pe` no puede ser miembro de un tenant (CHECK). En QAS no había
-- ninguno al escribir esto.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- tenant_members: sin @ebim.pe y solo `role`/`status` editables por la app.
-- ---------------------------------------------------------------------------
alter table public.tenant_members drop constraint if exists tenant_members_not_suite;
alter table public.tenant_members
  add constraint tenant_members_not_suite check (position('@ebim.pe' in lower(email)) = 0);

revoke update on public.tenant_members from authenticated;
grant update (role, status) on public.tenant_members to authenticated;

-- ---------------------------------------------------------------------------
-- Membresía: además de MFA, la sesión del token sigue abierta.
-- Cuerpos de 20261215100000 más `ebim.session_is_active()`.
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
    and ebim.session_is_active()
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
     and ebim.mfa_satisfied(m.organization_id, m.company_id, m.role)
     and ebim.session_is_active();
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
     and ebim.mfa_satisfied(m.organization_id, m.company_id, m.role)
     and ebim.session_is_active();
$fn$;

-- ---------------------------------------------------------------------------
-- Recuperación: solo sobre quien únicamente trabaja en esta sociedad.
-- Cuerpo de 20261215110000 con los rechazos nuevos y el aviso a auth.users.
-- ---------------------------------------------------------------------------
create or replace function public.mfa_reset_member(p_user_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_org        uuid := ebim.org_id();
  v_company    uuid := ebim.active_company();
  v_reason     text := btrim(coalesce(p_reason, ''));
  v_member     public.tenant_members%rowtype;
  v_auth_email text;
  v_factors    integer;
  v_sessions   integer;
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

  select lower(u.email) into v_auth_email from auth.users u where u.id = p_user_id;

  -- El operador de la plataforma nunca es actor de negocio de un tenant (§13).
  if position('@ebim.pe' in coalesce(v_auth_email, '')) > 0
     or position('@ebim.pe' in lower(v_member.email)) > 0 then
    raise exception 'MFA_RESET_OPERADOR: la cuenta del operador de la plataforma no se recupera desde un tenant'
      using errcode = '42501';
  end if;

  -- El factor es de la PERSONA: borrarlo desde aquí la desprotege en todo lo
  -- demás que tenga. Solo se recupera a quien únicamente trabaja en esta
  -- sociedad: ninguna otra membresía (de ningún estado) ni cuenta de comprador.
  if exists (
       select 1 from public.tenant_members o
        where o.user_id = p_user_id
          and not (o.organization_id = v_org and o.company_id = v_company)
     )
     or exists (select 1 from public.business_account_users b where b.user_id = p_user_id)
     or exists (select 1 from public.consumer_addresses c where c.user_id = p_user_id) then
    raise exception 'MFA_RESET_OTRA_ORGANIZACION: la persona tiene otros accesos en la plataforma; la recuperación la hace el operador'
      using errcode = '42501';
  end if;

  delete from auth.mfa_factors f where f.user_id = p_user_id;
  get diagnostics v_factors = row_count;

  delete from auth.sessions s where s.user_id = p_user_id;
  get diagnostics v_sessions = row_count;

  perform ebim.audit(
    v_org, v_company, 'mfa.factor_reset', 'tenant_member', v_member.id, null, null,
    jsonb_build_object('factors_removed', v_factors, 'sessions_revoked', v_sessions),
    jsonb_build_object('reason', v_reason, 'target_role', v_member.role::text));

  -- Al correo de la CUENTA (auth.users), no a la copia de tenant_members.
  if v_auth_email is not null then
    perform ebim.queue_notification_email(
      v_org, v_company, null, 'member.mfa_reset', v_auth_email,
      jsonb_build_object('path', '/app'),
      'member.mfa_reset:' || v_member.id::text || ':' || extract(epoch from now())::bigint::text);
  end if;

  return jsonb_build_object('factors_removed', v_factors, 'sessions_revoked', v_sessions);
end;
$fn$;
revoke execute on function public.mfa_reset_member(uuid, text) from public, anon, authenticated;
grant execute on function public.mfa_reset_member(uuid, text) to authenticated;
