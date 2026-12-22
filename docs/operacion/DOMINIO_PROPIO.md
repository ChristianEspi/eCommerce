# Dominio propio de una tienda

Para el operador de EBIM. El comercio hace su parte en **Configuración › Dominio**. Este documento cubre
lo que queda del lado de la plataforma.

Requisito: la sociedad tiene el módulo de marca blanca (`content.white_label`).

## Qué hace el comercio

1. Escribe su dominio en **Tiendas** (por ejemplo `www.cliente.pe`).
2. En **Configuración › Dominio** pulsa **Generar registro**. La base crea un token.
3. Publica en su DNS un registro `TXT` con nombre `_ebim-verify.<dominio>` y el token como valor.
4. Pulsa **Verificar ahora**. La función `domain-verify` busca el TXT en el DNS público (Cloudflare y Google
   por DNS sobre HTTPS). Si lo encuentra, el dominio queda `verified`.

Desde ese momento `store_slug_for_domain` resuelve el dominio, pero el sitio todavía no se sirve en él.

## Qué hace el operador

```
node scripts/dominio-propio.mjs listar
```

Muestra todos los dominios. Primero aparecen los verificados que faltan conectar.

1. En Amplify, en **Dominios personalizados**, agregar el dominio. Amplify entrega dos registros CNAME:
   uno valida el certificado y el otro apunta al sitio.
2. Cargarlos para que el comercio los vea en su pantalla:

   ```
   node scripts/dominio-propio.mjs registros www.cliente.pe \
     "CNAME:_abc.www.cliente.pe:_xyz.acm-validations.aws:certificate" \
     "CNAME:www.cliente.pe:d111.cloudfront.net:site"
   ```

3. El comercio publica los registros. Con **Comprobar registros** ve cuáles ya están publicados.
4. Cuando Amplify marque el dominio como disponible:

   ```
   node scripts/dominio-propio.mjs conectar www.cliente.pe
   ```

   Esto marca el sitio como conectado. **No** agrega el dominio a las URL permitidas de Supabase Auth
   (cambio del 2026-12-15, revisión de seguridad): el dominio lo controla el comercio, y en esa lista sería
   un `redirect_to` válido para todo el proyecto, con el que podría quedarse con la sesión de un usuario de
   otro tenant pidiendo su recuperación de contraseña. Los correos de cuenta vuelven a la URL de la
   plataforma. `desconectar` retira la entrada si una versión anterior la había agregado.

El script usa `SUPABASE_ACCESS_TOKEN` y `VITE_SUPABASE_URL` del `.env` del ambiente que corresponda.

## Qué se ve en el dominio (2026-12-16)

La tienda ES el sitio: `https://www.cliente.pe/` es la portada, `/cart` el carrito, `/product/<slug>` la ficha.
La app resuelve el dominio antes de montar las rutas (`resolveDomainStore`), sin salto a `/s/<slug>`.

| Ruta en el dominio del comercio | Qué hace |
|---|---|
| `/`, `/cart`, `/checkout`, `/account`, `/product/…`, `/p/…` | La tienda, sin prefijo |
| `/login`, `/recuperar`, `/nueva-clave` | Acceso de los compradores de esa tienda; vuelve a la tienda |
| `/admin`, `/app`, `/onboarding`, `/api` | Llevan a la plataforma (`/admin` → `/app`), conservando la ruta |
| `/s/<la tienda>/…` | Enlaces viejos y correos ya enviados: pasan a la URL limpia |

El panel **no** se sirve en el dominio del comercio: ese DNS lo controla él, y una copia del panel ahí podría
quedarse con contraseñas y códigos de MFA de su personal.

**Configuración obligatoria del despliegue:** `VITE_PLATFORM_URL` = URL de la plataforma (en QAS,
`https://qas.d1bk7wlkgx9eqm.amplifyapp.com`), en Amplify › Variables de entorno, y volver a construir. Sin ella,
`/admin` explica que el panel está en la plataforma pero no puede llevar a él.

## Correos de cuenta desde el dominio (DOM-07, 2026-12-22)

Recuperar la contraseña y confirmar una cuenta nueva desde `https://www.cliente.pe` funcionan así:
1. El enlace del correo va a la **plataforma** (`/nueva-clave?tienda=<slug>` o `/cuenta-confirmada?tienda=<slug>`).
2. La persona termina ahí. La sesión de la plataforma se cierra.
3. Se ofrece **«Volver a <Tienda>»**, que lleva a `https://www.cliente.pe/login` con un aviso.

Ningún token llega al dominio del comercio. Al recuperar la contraseña, la vuelta al dominio solo se ofrece si
la cuenta ya es cliente de esa tienda (`store_return_origin_for_me`).

Requisitos:
- `VITE_PLATFORM_URL` en las variables de Amplify. Sin ella, el formulario lo dice y no envía nada.
- La URL de la plataforma en las URL permitidas de Auth (`<plataforma>/**`). El dominio del comercio **nunca**
  va ahí.

## Sitemap en el dominio (2026-12-22)

`https://www.cliente.pe/sitemap.xml` lo genera la función `storefront-seo` con las URL limpias del dominio.
Llega a ella por **una sola regla de Amplify** para todos los dominios de la app (Amplify no admite reglas
por dominio con ruta). La función reconoce la tienda por el dominio de la visita y **solo** si la base lo
tiene verificado y conectado; con cualquier otro dominio responde 404.

Regla, **una vez por app de Amplify** (no por comercio), en Amplify › Hosting › **Reescrituras y
redirecciones** › Administrar › Agregar regla, **por encima** de la regla de la SPA (`</^[^.]+$|…/>` →
`/index.html`):

| Dirección de origen | Dirección de destino | Tipo |
|---|---|---|
| `/sitemap.xml` | `https://<ref>.supabase.co/functions/v1/storefront-seo/sitemap.xml` | `200 (Rewrite)` |

`<ref>` es el proyecto Supabase del ambiente (QAS: `ehxlxbhtlmfgneiagdcj`). La función es pública
(`verify_jwt = false`, D-18 · contenido público): Google no manda clave.

**Comprobar:** `curl -s https://www.cliente.pe/sitemap.xml | head` debe traer `<loc>https://www.cliente.pe/…`.
Si da 404, Amplify no está pasando el dominio de la visita a la función: en los logs de `storefront-seo`
aparece `sitemap_dominio_sin_tienda` con lo que sí llegó.

Ojo con las cabeceras (probado en QAS el 2026-12-22): la pasarela de Supabase **descarta**
`X-Forwarded-Host` antes de la función, y **deja pasar** `Forwarded: host=…`. Si Amplify solo manda la
primera, la regla no alcanza y queda Search Console.

**Search Console:** el comercio verifica su dominio en Google Search Console y entrega
`https://www.cliente.pe/sitemap.xml`. El `robots.txt` del dominio es el estático de la app, común a todas las
tiendas, así que no puede anunciar el sitemap de cada una.

## Pendiente

- **Alta automática en Amplify (DOM-05).** Depende de un usuario IAM de mínimo privilegio (DOM-02).

## Reglas que hace cumplir la base

- Solo el servidor pasa un dominio a `verified`: `store_domain_record_check` no tiene EXECUTE para
  `anon` ni `authenticated`.
- La comprobación se descarta si el dominio o el token cambiaron mientras se hacía, y pide turno atómico
  (`store_domain_take_check_slot`, un intento cada 10 s por tienda).
- Un dominio verificado no se degrada si después se borra el TXT.
- **Lista negra:** nadie declara un dominio de la plataforma (`ebim.pe`, `amplifyapp.com`, `supabase.co`,
  `supabase.in`, `cloudfront.net`, `localhost`) → `TIENDA_DOMINIO_RESERVADO`.
  - **Excepción para pruebas, solo QAS/DEV.** Si `ebim.platform_config` tiene
    `test_domain_suffixes = ["ebim.pe"]`, se permiten SUBDOMINIOS de prueba (`tienda1-test.ebim.pe`), nunca
    `ebim.pe` mismo. Los dominios del hosting siguen bloqueados aunque se configuren.
  - **QAS** la tiene cargada desde el 2026-12-15. **En producción NO se carga**: la tabla nace vacía y vacía
    significa todo bloqueado. Para quitarla: `delete from ebim.platform_config where key = 'test_domain_suffixes'`.
- **Reservas:**
  - un dominio que otro comercio ya verificó → `DOMINIO_EN_USO`;
  - uno pendiente de otro con menos de 7 días → `DOMINIO_EN_VERIFICACION`, con la fecha en que se libera;
  - uno pendiente con más de 7 días se libera para quien lo pide (`store.domain_released` y
    `store.domain_claimed_released` en la bitácora de ambos).
- Cambiar el dominio en Tiendas, o retirar el módulo, reinicia la verificación, los registros y la conexión.
- No se puede conectar un dominio sin verificar.
- **Verificado y conectado:**
  - abre la vitrina;
  - vale para CORS de las funciones de la vitrina;
  - aparece en el sitemap y en los enlaces de los correos de la tienda;
  - es el **canonical** y el `og:url` de todas las páginas de la tienda;
  - quien abre la tienda en la URL de la plataforma es **llevado a la misma página en el dominio**. Es una
    redirección en el navegador, porque el hosting estático no puede dar un 301 por tienda.
  - Para ver la tienda en la URL de la plataforma sin que redirija: `?sin_redireccion=1`. La vista previa del
    taller de diseño nunca redirige.
- **Re-verificación diaria** (`domain-reverify`, 08:00 UTC): comprueba los registros de conexión.
  - Perdidos → aviso `store.domain_lost`.
  - 7 días perdidos → `failed` y aviso `store.domain_disabled`.
  - Vuelven → aviso `store.domain_restored`.
- Todo queda en la bitácora: `store.domain_verified`, `store.domain_records_set`, `store.domain_connected` y los
  de arriba.

## Despliegue

1. Migraciones `20261215150000_custom_domain_verification` y `20261215180000_custom_domain_hardening`.
2. Funciones:
   - `domain-verify` (`verify_jwt = true`, exige MFA si la sociedad lo pide);
   - `domain-reverify` (`verify_jwt = false`, clave de trabajador);
   - las de la vitrina, por la CORS: `checkout`, `create-order`, `invoice-pdf`, `order-intake`,
     `shopping-assistant` y `shopping-chat`;
   - `storefront-seo` y `notifications-dispatch`.
3. En Vault, `domain_reverify_url` = `https://<proyecto>.supabase.co/functions/v1/domain-reverify`. La clave
   `integration_worker_key` ya existe.
4. La aplicación.

Guía para el comercio: [DOMINIO_PROPIO_COMERCIO.md](DOMINIO_PROPIO_COMERCIO.md).
