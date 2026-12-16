# Evidencia: un token con la firma alterada recibe 401 (EBIM-LT v1.3 · EBIM-STD-DB-001 D-19/D-20)

Hallazgo de riesgo alto «JWT sin verificar la firma», corregido en el commit `bd35f882` (2026-12-10:
`_runtime/verify.ts` valida el token con `auth.getUser` y compara el `sub`; CORS cerrado por defecto).
Esta prueba demuestra que **lo desplegado** en QAS es esa versión.

## Ambientes

| Ambiente | Resultado |
|---|---|
| **QAS** (`ehxlxbhtlmfgneiagdcj`) | **Cumple**: todos los tokens alterados reciben 401 (tabla abajo). |
| **PRD** | **No aplica todavía**: eCommerce no tiene proyecto de producción (ADR 020; `docs/STATE.md`: «No configurar PRD hasta que GMAO edite §14»). Al crearlo, repetir con `scripts/evidencia-token-alterado.mjs` y adjuntar aquí. |

## Versión desplegada (QAS, `supabase functions list`)

| Función | Versión | Desplegada (UTC) | `verify_jwt` |
|---|---|---|---|
| bootstrap-tenant | v38 | 2026-12-16 16:12 | false |
| catalog-product | v41 | 2026-12-16 16:12 | true |
| platform-context | v16 | 2026-12-15 15:53 | true |

Las tres son posteriores a `bd35f882` (2026-12-10 16:50 UTC), y `dev` y `qas` contienen ese commit.

## Método

1. Se abre una sesión real del comprador de prueba `prueba.b2c@miquimica.demo` (enlace mágico generado y
   verificado en servidor) y se toma su token: ES256, emitido por el Auth del proyecto.
2. Con ese token se arman tres variantes:
   - **firma alterada**: se cambia un carácter del medio de la firma;
   - **payload alterado**: se pone otro `sub` y se deja la firma original;
   - **`alg=none`**: el token va sin firma.
3. Cada variante se envía, junto con el control (token válido) y una petición sin token, a tres funciones:
   - `bootstrap-tenant`: tiene `verify_jwt=false`, así que el gateway NO filtra y el 401 solo puede venir de
     `verifyHubToken`. El token válido no se le envía, para no dar de alta un espacio.
   - `platform-context` y `catalog-product`: el gateway filtra y además está `verify.ts`.
4. Se cierra la sesión. En la salida no hay ningún token, solo huellas sha256.

Lectura del control: con el token válido la respuesta es **403 `SIN_PERMISO`**, no 401. La firma se aceptó, y
el rechazo es por permisos, porque el comprador no pertenece a ninguna cuenta. El 401 de las variantes, en
cambio, es por la firma.

## Resultado

Fecha de ejecución: 2026-12-16T17:20:21.261Z
Proyecto: ehxlxbhtlmfgneiagdcj.supabase.co
Usuario de prueba: prueba.b2c@miquimica.demo (sub 1c1d41df-67de-49d6-ab38-819ebf6be4a9)
Token válido: alg ES256, kid a202b00b-e9cc-48f5-80bf-17fd497f5271, iss https://ehxlxbhtlmfgneiagdcj.supabase.co/auth/v1, huella sha256 0459ed60dd12
Firma alterada: huella 467c5ad665b0 · payload alterado: huella fc998cad01c4

| Función | Protección | Caso | HTTP | Respuesta (recortada) |
|---|---|---|---|---|
| bootstrap-tenant | verify_jwt=false (solo verify.ts) | firma alterada (1 carácter) | **401** | `{"error":{"code":"NO_AUTENTICADO","message":"El token no es valido para este proyecto"}}` |
| bootstrap-tenant | verify_jwt=false (solo verify.ts) | payload alterado (otro sub), firma original | **401** | `{"error":{"code":"NO_AUTENTICADO","message":"El token no es valido para este proyecto"}}` |
| bootstrap-tenant | verify_jwt=false (solo verify.ts) | alg=none sin firma | **401** | `{"error":{"code":"NO_AUTENTICADO","message":"El token no es valido para este proyecto"}}` |
| bootstrap-tenant | verify_jwt=false (solo verify.ts) | sin token | **401** | `{"error":{"code":"NO_AUTENTICADO","message":"El alta exige la clave de aprovisionamiento o la sesion del usuar` |
| platform-context | verify_jwt=true + verify.ts | token válido (control) | **403** | `{"error":{"code":"SIN_PERMISO","message":"El token no trae org_id: el usuario no pertenece a ninguna cuenta"` |
| platform-context | verify_jwt=true + verify.ts | firma alterada (1 carácter) | **401** | `{"code":"UNAUTHORIZED_ASYMMETRIC_JWT","message":"Invalid JWT"}` |
| platform-context | verify_jwt=true + verify.ts | payload alterado (otro sub), firma original | **401** | `{"code":"UNAUTHORIZED_ASYMMETRIC_JWT","message":"Invalid JWT"}` |
| platform-context | verify_jwt=true + verify.ts | alg=none sin firma | **401** | `{"code":"UNAUTHORIZED_UNSUPPORTED_TOKEN_ALGORITHM","message":"Unsupported JWT algorithm none"}` |
| platform-context | verify_jwt=true + verify.ts | sin token | **401** | `{"error":{"code":"NO_AUTENTICADO","message":"Falta la cabecera Authorization: Bearer"}}` |
| catalog-product | verify_jwt=true + verify.ts | token válido (control) | **403** | `{"error":{"code":"SIN_PERMISO","message":"El token no trae org_id: el usuario no pertenece a ninguna cuenta"` |
| catalog-product | verify_jwt=true + verify.ts | firma alterada (1 carácter) | **401** | `{"code":"UNAUTHORIZED_ASYMMETRIC_JWT","message":"Invalid JWT"}` |
| catalog-product | verify_jwt=true + verify.ts | payload alterado (otro sub), firma original | **401** | `{"code":"UNAUTHORIZED_ASYMMETRIC_JWT","message":"Invalid JWT"}` |
| catalog-product | verify_jwt=true + verify.ts | alg=none sin firma | **401** | `{"code":"UNAUTHORIZED_UNSUPPORTED_TOKEN_ALGORITHM","message":"Unsupported JWT algorithm none"}` |
| catalog-product | verify_jwt=true + verify.ts | sin token | **401** | `{"error":{"code":"NO_AUTENTICADO","message":"Falta la cabecera Authorization: Bearer"}}` |

`NO_AUTENTICADO · «El token no es valido para este proyecto»` es el mensaje de `verifyHubToken`
(`supabase/functions/_runtime/verify.ts`). `UNAUTHORIZED_ASYMMETRIC_JWT` es el del gateway de Supabase.

Reproducir: `node scripts/evidencia-token-alterado.mjs .env prueba.b2c@miquimica.demo`.
