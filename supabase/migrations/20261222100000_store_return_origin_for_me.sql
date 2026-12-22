-- DOM-07 · Acceso de compradores desde el dominio propio (opción B, aprobada 2026-12-22).
--
-- El enlace de recuperación de contraseña termina SIEMPRE en la plataforma
-- (`/nueva-clave?tienda=<slug>`). Después de fijar la clave nueva, la pantalla
-- pregunta aquí si puede ofrecer «Volver a <Tienda>» en su dominio propio.
--
-- Devuelve `https://<dominio>` solo si:
--   1. la tienda está activa y su dominio está verificado Y conectado
--      (`ebim.store_live_domain`, la misma regla que CORS, sitemap y correos), y
--   2. la cuenta YA es cliente de esa tienda, probado con filas que solo escribe
--      la propia persona desde su sesión (`ebim.user_id()` en las funciones que
--      las crean): un carrito suyo en esa tienda, una dirección de consumidor en
--      esa tienda, o haber elegido una cuenta de empresa de esa sociedad.
--
-- NO cuenta el vínculo B2B (`business_account_users`) por sí solo: lo da de alta
-- el comercio, incluso como `active`, para cualquier correo que ya tenga cuenta.
-- Si contara, un comercio podría pedir la recuperación de un ajeno, «vincularlo»
-- y llevarlo a escribir su contraseña nueva en el dominio que controla.
--
-- En cualquier otro caso, `null`: la persona se queda en la plataforma.
--
-- SECURITY DEFINER porque lee filas de otras tablas sin RLS para el llamador;
-- la autorización es la propia sesión (`ebim.user_id()`), que solo pregunta por
-- sí misma. Sin sesión, error. Solo `authenticated` la ejecuta.

create or replace function public.store_return_origin_for_me(p_store_slug text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  v_user    uuid := ebim.user_id();
  v_store   public.stores%rowtype;
  v_domain  text;
begin
  if v_user is null then
    raise exception 'NO_AUTENTICADO: hace falta una sesión' using errcode = '42501';
  end if;

  select * into v_store
    from public.stores s
   where s.slug = lower(coalesce(p_store_slug, ''))
     and s.status = 'active';
  if not found then
    return null;
  end if;

  v_domain := ebim.store_live_domain(v_store.id);
  if v_domain is null then
    return null;
  end if;

  if exists (select 1 from public.carts c where c.user_id = v_user and c.store_id = v_store.id)
     or exists (select 1 from public.consumer_addresses a where a.user_id = v_user and a.store_id = v_store.id)
     or exists (
       select 1
         from public.buyer_account_selections b
        where b.user_id = v_user
          and b.organization_id = v_store.organization_id
          and b.company_id = v_store.company_id
     )
  then
    return 'https://' || v_domain;
  end if;

  return null;
end;
$fn$;

revoke all on function public.store_return_origin_for_me(text) from public, anon, authenticated;
grant execute on function public.store_return_origin_for_me(text) to authenticated;

comment on function public.store_return_origin_for_me(text) is
  'DOM-07: https://<dominio> de la tienda si está verificado y conectado y la sesión ya es cliente de esa tienda (carrito, dirección o cuenta de empresa elegida por la propia persona); si no, null.';
