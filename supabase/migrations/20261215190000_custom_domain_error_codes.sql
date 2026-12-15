-- =============================================================================
-- Dominio propio · códigos de error compatibles (2026-12-15).
--
-- 20261215180000 (ya aplicada en QAS) hizo que el trigger `ebim.guard_store_domain`
-- respondiera con códigos nuevos (`DOMINIO_EN_USO`, `DOMINIO_EN_VERIFICACION`,
-- `DOMINIO_RESERVADO`). Pero el contrato de `create_store` / `update_store` ya
-- decía que un dominio repetido es `TIENDA_DOMINIO_DUPLICADO`, y el front lo
-- traduce (`storesAdmin.error.domainTaken`). La suite completa lo detectó
-- (`store-management.test.ts`).
--
-- Se conserva el código del contrato y la explicación va en el mensaje:
--   · verificado por otro    → TIENDA_DOMINIO_DUPLICADO: … ya lo verificó
--   · pendiente reciente     → TIENDA_DOMINIO_DUPLICADO: … quedará libre el DD/MM/AAAA
--   · dominio de plataforma  → TIENDA_DOMINIO_RESERVADO (código nuevo, con su texto)
-- La lógica no cambia: lista negra, reserva de 7 días y liberación con bitácora.
-- errcode 22023 y no 23505: `create_store` captura unique_violation y la traduce por
-- nombre de restricción; sin restricción la confundía con TIENDA_SLUG_DUPLICADO.
-- =============================================================================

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
    raise exception 'TIENDA_DOMINIO_RESERVADO: ese dominio pertenece a la plataforma y no se puede usar como propio'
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
      raise exception 'TIENDA_DOMINIO_DUPLICADO: otro comercio ya verificó ese dominio' using errcode = '22023';
    end if;
    if coalesce(v_other.domain_set_at, now()) > now() - interval '7 days' then
      raise exception 'TIENDA_DOMINIO_DUPLICADO: otro comercio lo está verificando; si es tuyo, quedará libre el %',
        to_char(coalesce(v_other.domain_set_at, now()) + interval '7 days', 'DD/MM/YYYY')
        using errcode = '22023';
    end if;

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
