# ADR 026 — Dominio propio por tienda: verificación, conexión y ciclo de vida

- **Fecha**: 2026-12-15
- **Estado**: aceptado para QAS. La conexión automática con Amplify (DOM-05) y el login desde el dominio
  (DOM-07) quedan propuestos.
- **Reglas**: CLAUDE.md (tenant del servidor, `service_role` solo en el borde); contrato §11 (despliegue); CORS
  cerrado por defecto (D-19); revisión de seguridad QA-01 del 2026-12-15.
- **Migraciones**: `20260828140200_white_label`, `20261207160000_store_domain`,
  `20261215150000_custom_domain_verification`, `20261215180000_custom_domain_hardening`.

---

## Contexto

Un comercio con el módulo de marca blanca (`content.white_label`) quiere que su tienda abra en su propio
dominio (`www.cliente.pe`) y no en la URL de la plataforma. Para que sea seguro hay que cumplir tres cosas:
- probar que el dominio es suyo;
- que el hosting lo sirva con HTTPS;
- que nada de la plataforma confíe en un dominio que el comercio controla más allá de lo necesario.

## Estados

```
none ──claim──► pending ──TXT ok──► verified ──conectar──► verified + connected
  ▲                │                    │                        │
  └─ cambiar dominio / quitar módulo ───┴────────────────────────┤
                   └── TXT mal ──► failed ◄── 7 días sin los registros de conexión (re-verificación)
```

- **none.** El dominio está escrito en `stores.domain`, o no hay dominio.
- **pending.** El servidor generó el token (`store_domain_claim`). El comercio debe publicar un TXT
  `_ebim-verify.<dominio>` con ese valor.
- **verified.** `domain-verify` encontró el TXT por DNS sobre HTTPS (Cloudflare y Google). Solo
  `store_domain_record_check`, que es exclusivo del servidor, pasa una tienda a este estado.
- **connected.** El operador dio de alta el dominio en Amplify, cargó los registros que este asignó y marcó
  el sitio como conectado. Solo entonces el dominio:
  - abre la vitrina (`store_slug_for_domain`);
  - vale para CORS (`store_origin_allowed`);
  - aparece en el sitemap (`store_public_origin`) y en los correos (`store_domain`).
- **failed.** La verificación no encontró el TXT, o la re-verificación diaria no encontró los registros de
  conexión durante 7 días seguidos.

Cambiar el dominio, retirar el módulo o pedir un token nuevo reinicia la verificación, los registros y la
conexión. Lo hacen los triggers que ya existían.

## Decisiones

1. **La propiedad se prueba con un TXT y no con el CNAME.** El TXT es el único registro que el comercio
   puede publicar sin depender del hosting. Una vez verificado, el TXT puede borrarse: el dominio no se degrada
   por eso.
2. **«Conectar» es un paso aparte.** Amplify asigna a cada dominio sus propios registros (destino y validación
   del certificado), así que no hay un destino único que la guía pueda escribir de antemano. Hoy lo hace el
   operador con `scripts/dominio-propio.mjs`. Hacerlo automático por la API de Amplify (DOM-05) depende de un
   usuario IAM de mínimo privilegio (DOM-02).
3. **El dominio del comercio NO entra en las URL permitidas de Supabase Auth** (QA-01). El comercio controla
   el DNS. En esa lista, su dominio sería un `redirect_to` válido para todo el proyecto: podría pedir la
   recuperación de contraseña de un usuario de otro tenant y quedarse con su sesión. Por eso los correos de
   cuenta vuelven a la URL de la plataforma.
4. **Lista negra y reservas.**
   - Nadie puede declarar un dominio de la plataforma (`ebim.pe`, `amplifyapp.com`, `supabase.co/.in`,
     `cloudfront.net`, `localhost`).
   - Un dominio que otro comercio ya **verificó** no se puede tomar.
   - Un dominio **pendiente** queda reservado 7 días. Después se libera para quien lo pida, con registro en la
     bitácora de ambos tenants. Así nadie bloquea indefinidamente el dominio de otro.
5. **CORS solo para verificado y conectado.** Las funciones de la vitrina aceptan, además de
   `EBIM_STOREFRONT_ORIGINS`, el origen `https://<dominio>` de una tienda activa con el dominio verificado y
   conectado. Cualquier otro origen sigue sin `Allow-Origin`.
6. **El sitemap y los correos salen de la base, no de la petición.** Antes, el sitemap usaba `x-forwarded-host`,
   que manda quien quiera, y con 6 h de caché eso permitía dejar cacheado un dominio ajeno.
7. **Re-verificación diaria.** Se comprueban los registros de conexión de los dominios conectados. Si se pierden,
   se avisa al owner y a los admins. A los 7 días el dominio pasa a `failed` y se avisa. Si vuelven, también se
   avisa. Un resolvedor que no responde no cuenta como pérdida.
8. **Límite de frecuencia atómico.** Cada comprobación desde la pantalla pide turno con un UPDATE condicional
   (`store_domain_take_check_slot`).

## Propuesto: login y recuperación desde el dominio (DOM-07)

En una tienda servida en su dominio, el inicio de sesión con contraseña funciona: no hay redirección. Lo que no
puede volver al dominio son los **enlaces de correo de Auth**: recuperar la contraseña, confirmar la cuenta y el
magic link. Se propone un handoff:
1. El `redirect_to` siempre apunta al dominio de la **plataforma** (`/auth/handoff?store=<slug>`).
2. La plataforma completa el flujo y emite un código de un solo uso, de vida corta, ligado a la tienda.
3. El navegador vuelve a `https://<dominio>/auth/continue?code=…`, que canjea el código contra una Edge
   Function y crea la sesión en ese origen.

Así el dominio del comercio nunca recibe tokens de Auth directamente, y un comercio no puede pedir el flujo de
un usuario ajeno para su dominio. Falta su diseño detallado y la aprobación.

*2026-12-22:* **aprobada e implementada** la opción B. Diseño detallado en `docs/propuestas/2026-12-22-dom-07-acceso-desde-dominio-propio.md`. Recomienda
otra variante, sin traspaso de sesión: el flujo termina en la plataforma y la persona vuelve a entrar en el
dominio, que solo se ofrece si ya es cliente de esa tienda.

## Consecuencias

- Mientras no exista el handoff, los correos de cuenta de una tienda con dominio propio abren en la URL de la
  plataforma.
- La conexión depende del operador hasta tener las credenciales de AWS.
- La re-verificación necesita en Vault el secreto `domain_reverify_url` (la URL de la función) y reutiliza
  `integration_worker_key`.
