-- =============================================================================
-- Dominio propio · subdominios de prueba de la plataforma solo en QAS/DEV
-- (2026-12-15, a pedido del operador).
--
-- La lista negra (20261215180000) bloquea `ebim.pe` en todos los ambientes. Para
-- probar el dominio propio en QAS hace falta un dominio cuyo DNS controle EBIM,
-- y el natural es un subdominio de `ebim.pe` (`tienda1-test.ebim.pe`).
--
-- Se resuelve con CONFIGURACIÓN, no con código por ambiente:
--   · `ebim.platform_config` nace VACÍA con esta migración, que es la misma en
--     todos los ambientes → en producción todo sigue bloqueado sin que nadie
--     tenga que acordarse de nada (seguro por defecto).
--   · En QAS/DEV el operador carga `test_domain_suffixes = ["ebim.pe"]`: se
--     permiten SUBDOMINIOS de ese sufijo, nunca el sufijo mismo.
--   · Los dominios del hosting (amplifyapp.com, supabase.co/.in, cloudfront.net,
--     localhost) siguen bloqueados SIEMPRE, aunque alguien los ponga en la tabla.
--
-- Cómo cargarlo (solo QAS/DEV, Management API o editor SQL):
--   insert into ebim.platform_config (key, value, note)
--   values ('test_domain_suffixes', '["ebim.pe"]', 'Subdominios de prueba del dominio propio')
--   on conflict (key) do update set value = excluded.value, note = excluded.note, updated_at = now();
-- =============================================================================

create table if not exists ebim.platform_config (
  key        text        primary key,
  value      jsonb       not null,
  note       text,
  updated_at timestamptz not null default now(),
  constraint platform_config_key_fmt check (key ~ '^[a-z][a-z0-9_]{2,60}$')
);
alter table ebim.platform_config enable row level security;
alter table ebim.platform_config force row level security;
revoke all on ebim.platform_config from public, anon, authenticated;
grant all on ebim.platform_config to service_role;

comment on table ebim.platform_config is
  'Ajustes de la PLATAFORMA por ambiente (no de un tenant). Vacía = comportamiento de producción. Solo servidor y operador.';

-- Antes era IMMUTABLE; ahora lee la configuración del ambiente, así que es STABLE.
create or replace function ebim.domain_is_reserved(p_domain text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  with d as (select lower(btrim(coalesce(p_domain, ''))) as name)
  select case
    -- Hosting: bloqueado siempre, en cualquier ambiente.
    when d.name ~ '(^|\.)(amplifyapp\.com|supabase\.co|supabase\.in|cloudfront\.net|localhost)$' then true
    -- Subdominio de un sufijo de prueba configurado en ESTE ambiente (QAS/DEV).
    when exists (
      select 1
        from ebim.platform_config c,
             jsonb_array_elements_text(case when jsonb_typeof(c.value) = 'array' then c.value else '[]'::jsonb end) s(suffix)
       where c.key = 'test_domain_suffixes'
         and lower(s.suffix) !~ '(^|\.)(amplifyapp\.com|supabase\.co|supabase\.in|cloudfront\.net|localhost)$'
         and d.name like '%.' || lower(s.suffix)
    ) then false
    -- Dominios de la plataforma: bloqueados.
    else d.name ~ '(^|\.)ebim\.pe$'
  end
  from d;
$fn$;
revoke all on function ebim.domain_is_reserved(text) from public, anon, authenticated;
comment on function ebim.domain_is_reserved(text) is
  'Dominios que ningún comercio puede declarar. ebim.pe se libera para subdominios de prueba solo si ebim.platform_config.test_domain_suffixes lo dice (QAS/DEV).';
