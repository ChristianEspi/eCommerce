-- =============================================================================
-- Presentaciones de producto para la lectura de pedidos y el chat de compra
--
-- `order-intake` y `shopping-chat` ofrecen, en la misma fila, las presentaciones
-- (variantes con su SKU) de cada producto encontrado. Hasta hoy las leían de
-- `product_variants` con `service_role`, porque el SKU de la variante no es
-- legible con la sesión del comprador. El alcance lo fijaba solo el
-- `product_id` que salía del buscador de la tienda: correcto, pero la regla
-- vivía en el código de dos funciones y no en la base (lineamiento de
-- `service_role` mínimo, fase 1 del análisis EBIM-LT).
--
-- `public.product_presentations_for_slug` mueve esa regla a la base:
--  · exige sesión, igual que `resolve_order_lines_for_slug`: el SKU no es
--    público y una puerta anónima sería un enumerador del catálogo interno;
--  · la tienda sale del slug (`ebim.active_store_by_slug`), nunca del llamador;
--  · solo productos publicados en ESA tienda (`store_products`, el mismo
--    criterio que `public_product_variants`); un id de otra tienda, un
--    borrador o una publicación futura no devuelven nada, sin error;
--  · solo variantes activas, como antes, y como mucho 20 por producto
--    (`INTAKE_MAX_PRESENTACIONES`) y 100 productos por llamada;
--  · ni precio, ni coste, ni existencia: lo mismo que ya devolvía la lectura.
-- =============================================================================

create or replace function public.product_presentations_for_slug(
  p_store_slug  text,
  p_product_ids uuid[]
)
returns table (
  id         uuid,
  product_id uuid,
  sku        text,
  name       text,
  "position" integer
)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  v_store public.stores%rowtype;
begin
  if ebim.user_id() is null then
    raise exception 'NO_AUTENTICADO: las presentaciones exigen sesion' using errcode = '42501';
  end if;

  v_store := ebim.active_store_by_slug(p_store_slug);

  if p_product_ids is null or cardinality(p_product_ids) = 0 then
    return;
  end if;
  if cardinality(p_product_ids) > 100 then
    raise exception 'PRODUCTOS_EXCESIVOS: como mucho 100 productos por consulta'
      using errcode = '22023';
  end if;

  return query
  select r.id, r.product_id, r.sku, r.name, r.position
  from (
    select pv.id, pv.product_id, pv.sku, pv.name, pv.position,
           row_number() over (partition by pv.product_id order by pv.position, pv.name, pv.id) as n
    from public.product_variants pv
    join public.store_products sp
      on sp.product_id = pv.product_id
     and sp.store_id = v_store.id
    where pv.product_id = any (p_product_ids)
      and pv.is_active
      and sp.status = 'published'
      and sp.published_at is not null
      and sp.published_at <= now()
  ) r
  where r.n <= 20
  order by r.product_id, r.position, r.name;
end;
$fn$;

revoke execute on function public.product_presentations_for_slug(text, uuid[]) from public, anon;
grant  execute on function public.product_presentations_for_slug(text, uuid[]) to authenticated, service_role;

comment on function public.product_presentations_for_slug(text, uuid[]) is
  'Presentaciones (variantes activas con SKU) de productos publicados en la tienda del slug, hasta 20 por producto. Exige sesion; sin precio, coste ni existencia. La usan order-intake y shopping-chat con el JWT del comprador.';
