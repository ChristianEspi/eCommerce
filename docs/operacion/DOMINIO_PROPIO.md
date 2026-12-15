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

   Esto marca el sitio como conectado y agrega `https://www.cliente.pe/**` a las URL permitidas de
   Supabase Auth.

El script usa `SUPABASE_ACCESS_TOKEN` y `VITE_SUPABASE_URL` del `.env` del ambiente que corresponda.

## Reglas que hace cumplir la base

- Solo el servidor pasa un dominio a `verified`: `store_domain_record_check` no tiene EXECUTE para
  `anon` ni `authenticated`.
- La comprobación se descarta si el dominio o el token cambiaron mientras se hacía.
- Un dominio verificado no se degrada si después se borra el TXT.
- Cambiar el dominio en Tiendas, o retirar el módulo, reinicia la verificación, los registros y la conexión.
- No se puede conectar un dominio sin verificar.
- Todo queda en la bitácora: `store.domain_verified`, `store.domain_records_set`, `store.domain_connected`.

## Despliegue

1. Migración `20261215150000_custom_domain_verification`.
2. Función `domain-verify` (`verify_jwt = true`, exige MFA si la sociedad lo pide).
3. La aplicación.

Los enlaces de los correos siguen usando la dirección general de la plataforma.
