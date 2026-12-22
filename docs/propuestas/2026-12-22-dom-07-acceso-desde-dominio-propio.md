# Propuesta DOM-07 — Acceso de compradores desde el dominio propio de una tienda

- **Fecha:** 2026-12-22
- **De:** ecommerce
- **Para:** operador de eCommerce (aprobación). No toca el contrato de plataforma: es solo de eCommerce.
- **Estado:** APROBADA por el operador el 2026-12-22 (opción B, regla de vuelta y corrección de Auth de QAS).
  Implementada el mismo día; ver §10.
- **Relacionado:** ADR 026 (§ «Propuesto: login y recuperación desde el dominio»), QA-01 (el dominio del
  comercio fuera de las URL permitidas de Auth), `docs/operacion/DOMINIO_PROPIO.md`

## 1. El problema

En el dominio de un comercio (`https://www.cliente.pe`) el comprador **ya puede entrar con su contraseña**:
el login no redirige a ningún sitio. Lo que no funciona son los **enlaces que llegan por correo**:

| Flujo | Hoy, desde el dominio propio |
|---|---|
| Recuperar la contraseña | El enlace pide volver a `https://www.cliente.pe/nueva-clave`. Ese dominio **no está** en las URL permitidas de Auth (y no debe estar, ver §2), así que Supabase lo ignora y manda al comprador a la URL por defecto del proyecto. Se pierde. |
| Confirmar la cuenta nueva | Igual. En QAS no se nota porque la confirmación está desactivada (`mailer_autoconfirm = true`); en producción sí. |
| Magic link | No se usa en la vitrina. Fuera de alcance. |

## 2. La regla que no se toca

**El dominio del comercio nunca entra en las URL permitidas de Supabase Auth** (decisión de QA-01). El DNS
lo controla el comercio. Si su dominio fuera un `redirect_to` válido, podría pedir la recuperación de la
contraseña de **cualquier** correo y recibir en su dominio los tokens de esa cuenta, incluida la de un comprador
de otra tienda o de otro tenant.

De ahí sale el riesgo principal que esta propuesta tiene que cerrar: **un comercio que pide un flujo de
correo para alguien que no es su cliente**. El comprador recibe un correo legítimo de la plataforma, hace clic
y acaba en una página que controla ese comercio.

## 3. Hallazgos al preparar la propuesta (QAS, 2026-12-22)

1. **La configuración de Auth de QAS apunta a `localhost`:** `site_url = http://localhost:5173` y la lista de
   URL permitidas solo tiene `localhost`. Hoy un correo de recuperación pedido desde la URL de QAS
   (`https://qas.d1bk7wlkgx9eqm.amplifyapp.com`) **también** lleva a `localhost`. Hay que corregirlo con o sin
   DOM-07.
2. El cliente usa el flujo **implícito** (no PKCE): los tokens llegan en el fragmento de la URL de vuelta.
   Eso permite que la **plataforma** termine un flujo que se pidió desde el dominio, porque no depende de un
   verificador guardado en el navegador del origen que lo pidió.
3. El hook propio de correos de Auth (`auth-email-hook`) está desactivado en QAS: los correos salen con las
   plantillas de Supabase.

## 4. Dos opciones

### A. Traspaso de sesión (handoff con código de un solo uso)

La plataforma termina el flujo, emite un código corto y de un solo uso ligado a la tienda, vuelve al dominio y
el dominio lo canjea en una Edge Function por una sesión nueva.

- **A favor:** el comprador queda dentro, sin volver a escribir la contraseña.
- **En contra:**
  - es el diseño con más superficie: dos Edge Functions nuevas, una tabla de códigos con caducidad y un
    mecanismo para crear la sesión en el dominio sin pasar los tokens de la plataforma;
  - entrega al dominio del comercio una sesión **completa** de la cuenta, iniciada por un correo que el
    comercio pudo pedir.

### B. Terminar en la plataforma y volver a entrar en el dominio (RECOMENDADA)

El enlace del correo **siempre** termina en la plataforma. La persona fija su contraseña (o confirma su cuenta)
ahí. Después vuelve al **login** del dominio de la tienda, **sin sesión**, para entrar con la contraseña nueva.

- **A favor:**
  - ningún token de Auth llega nunca al dominio del comercio;
  - no hacen falta funciones ni tablas nuevas de sesión;
  - es casi todo frontend más una función SQL pequeña.
- **En contra:** el comprador escribe su contraseña una vez más. Es lo mismo que hace cualquier sitio después
  de cambiar la contraseña.

## 5. Diseño detallado de la opción B

### 5.1 Pedir el correo desde el dominio

Cuando la app corre en un dominio propio (`domainStoreSlug() !== null`):

- **Recuperar:** `redirectTo = <VITE_PLATFORM_URL>/nueva-clave?tienda=<slug>&returnTo=<ruta interna>`.
- **Crear cuenta:** `emailRedirectTo = <VITE_PLATFORM_URL>/cuenta-confirmada?tienda=<slug>&returnTo=<ruta interna>`.
- **Sin `VITE_PLATFORM_URL`:** el formulario lo dice con un mensaje claro y no envía nada. Hoy envía un enlace
  que se pierde.

En la URL de la plataforma no cambia nada.

### 5.2 Terminar en la plataforma

En `/nueva-clave` y en `/cuenta-confirmada` con `?tienda=`:

1. Se muestran el nombre y el logo de la tienda, leídos de la vista pública por slug.
2. La persona fija su contraseña nueva, o ve «Cuenta confirmada».
3. Con la sesión todavía abierta, se llama a una función nueva,
   `public.store_return_origin_for_me(p_store_slug)`. Es `SECURITY DEFINER`, usa `auth.uid()` y tiene
   `EXECUTE` solo para `authenticated`. Devuelve `https://<dominio>` **solo si se cumplen las dos condiciones**:
   - la tienda tiene el dominio verificado y conectado (la misma regla de `store_public_origin`);
   - la cuenta **ya es cliente de esa tienda**: vínculo activo en `business_account_users` o un pedido o
     dirección de consumidor en esa tienda. Al implementar se fija la lista exacta de vínculos.

   En cualquier otro caso devuelve `null`.
4. Se cierra la sesión **solo en la plataforma** (`signOut({ scope: 'local' })`). Así no queda una sesión
   olvidada en un origen que la persona no está usando.
5. Si hay origen, se muestra **«Volver a <Tienda> (www.cliente.pe)»**. Es un botón y no una redirección
   automática: quien pulsa sabe a qué dominio va. Lleva a `https://<dominio>/login?clave=actualizada` (o
   `?cuenta=confirmada`) con el `returnTo` interno.
6. Si no hay origen, el botón lleva a la tienda en la plataforma (`/s/<slug>`), y DOM-08 la mandará a su dominio
   si corresponde.

### 5.3 Volver al dominio

`/login` en el dominio muestra un aviso según el parámetro:
- con `?clave=actualizada`: «Tu contraseña se actualizó. Entra con la nueva»;
- con `?cuenta=confirmada`: «Tu cuenta está confirmada».

El correo **no** viaja en la URL.

### 5.4 Por qué cierra el riesgo de §2

| Ataque | Por qué no funciona |
|---|---|
| El comercio pide la recuperación de un correo ajeno desde su dominio | El enlace termina en la plataforma. Los tokens nunca salen de ahí. |
| La víctima no es cliente de esa tienda | `store_return_origin_for_me` devuelve `null`: no se ofrece volver al dominio del comercio. La víctima se queda en la plataforma y nunca escribe su contraseña nueva en una página del comercio. |
| Se manipula `?tienda=` para mandar a otro dominio | El destino sale de la **base**, por slug, solo con el dominio verificado y conectado, y solo si la persona ya es cliente. El parámetro elige la tienda, nunca el dominio. |
| Se manipula `returnTo` | Se mantiene la validación actual de ruta interna (`internalPathOr`). |

Riesgo residual, igual al de hoy: un comprador que **ya es cliente** de una tienda confía en el dominio de esa
tienda cada vez que escribe ahí su contraseña. DOM-07 no lo agranda.

## 6. Requisitos previos (configuración, no código)

1. **Auth de QAS:**
   - `site_url` = `https://qas.d1bk7wlkgx9eqm.amplifyapp.com`;
   - URL permitidas = `https://qas.d1bk7wlkgx9eqm.amplifyapp.com/**`, más `localhost` para desarrollo.

   Lo puedo aplicar por la Management API con tu orden. Es independiente de DOM-07, pero sin esto nada de
   recuperación funciona en QAS.
2. **`VITE_PLATFORM_URL`** en las variables de Amplify de cada app que sirva dominios propios. Ya hace falta para
   `/admin`.

## 7. Pruebas

- **SQL** (`store_return_origin_for_me`):
  - sin sesión → error;
  - tienda sin dominio conectado → `null`;
  - cuenta sin vínculo con la tienda → `null`;
  - cliente B2B activo → origen;
  - cliente B2B suspendido → `null`;
  - otra tienda del mismo tenant → `null`;
  - consumidor con pedido → origen.
- **Unitarias:**
  - `authApi` arma `redirectTo` hacia la plataforma en el dominio, y no cambia en la plataforma;
  - sin `VITE_PLATFORM_URL` no envía nada.
- **Pantallas:**
  - `/nueva-clave?tienda=` muestra la tienda y el botón solo cuando hay origen;
  - cierra la sesión local después de cambiar la contraseña;
  - el aviso aparece en `/login` del dominio.
- **E2E** (amplía `e2e/dominio-propio.e2e.ts`): pedir la recuperación en el dominio genera un `redirectTo` hacia la
  plataforma. Se intercepta la llamada a Auth y no se envía ningún correo real.

## 8. Esfuerzo y entrega

Alrededor de un día de trabajo:
- una migración (función + pruebas);
- cambios en `authApi`, `ResetPasswordPage`, una página `cuenta-confirmada` y el aviso en `LoginPage`;
- textos ES/EN;
- E2E y documentación (ADR 026 y guía).

Sin Edge Functions nuevas. Despliegue: migración en QAS, después el front.

## 9. Qué se pide aprobar

1. **Opción B** (terminar en la plataforma y volver a entrar en el dominio). La opción A queda descartada por
   ahora; se puede retomar si la fricción de volver a entrar resulta un problema real.
2. **Regla de vuelta:** solo se ofrece volver al dominio si la cuenta ya es cliente de esa tienda. Si no, la
   persona se queda en la plataforma.
3. **Corregir la configuración de Auth de QAS** (§6.1) por la Management API.

## 10. Implementación (2026-12-22)

- Auth de QAS corregido por la Management API: `site_url` = URL de QAS y URL permitidas =
  `https://qas.d1bk7wlkgx9eqm.amplifyapp.com/**` más `localhost`.
- **Ajuste a §5.2, regla de vuelta.** El vínculo B2B (`business_account_users`) **no** cuenta: lo da de alta el
  comercio, incluso como `active`, para cualquier correo que ya tenga cuenta. Si contara, un comercio podría
  «vincular» a un ajeno y saltarse la regla. Cuentan solo filas que escribe la propia persona desde su sesión:
  - un carrito suyo en esa tienda;
  - una dirección de consumidor en esa tienda;
  - haber elegido una cuenta de empresa de esa sociedad (`buyer_account_selections`).

  Los pedidos tampoco cuentan: tienen `customer_email` y no `user_id`, y el comercio puede crearlos.
- **Ajuste a §5.2, cuenta confirmada.** Usa `store_public_origin`, sin la regla de cliente. La cuenta se creó en
  esa tienda y su contraseña la eligió quien la creó. Volver a ese dominio no expone una contraseña nueva, como
  sí pasaría en la recuperación.
- **Código:**
  - migración `20261222100000_store_return_origin_for_me.sql`;
  - `src/features/auth/storeReturn.ts` (armado de enlaces), `StoreReturnPanel.tsx` y `AccountConfirmedPage.tsx`
    (ruta de plataforma `/cuenta-confirmada`);
  - cambios en `authApi.ts`, `ResetPasswordPage.tsx` y `LoginPage.tsx`.
- **Pruebas:**
  - `supabase/tests/store-return-origin.test.ts` (10);
  - `src/features/auth/store-return.test.tsx` (14);
  - `e2e/dominio-propio.e2e.ts`: recuperar en el dominio manda el enlace a la plataforma con `?tienda=`.
