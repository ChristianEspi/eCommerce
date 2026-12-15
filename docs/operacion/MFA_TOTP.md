# Verificación en dos pasos (MFA con app autenticadora) — eCommerce by EBIM

Estándar EBIM «Autenticación multifactor · TOTP» (02-dic-2026). Implementado el 2026-12-15 en cuatro fases.
Esta guía es para quien opera la plataforma y para los administradores de cada empresa.

## Cómo funciona

1. La persona entra con su correo y contraseña (sesión de un paso, **AAL1**).
2. Si su empresa exige el segundo factor para su rol, o si ella misma lo activó, el backoffice le pide el
   código de 6 dígitos de su app autenticadora (Google Authenticator, Microsoft Authenticator, 1Password…).
   Si su rol lo exige y aún no vinculó la app, primero la vincula con un QR o una clave manual.
3. Con el código correcto, Supabase Auth eleva la sesión a **AAL2** y el backoffice se abre.

La regla la aplica el **servidor**, no la pantalla. En AAL1, una persona obligada no ve ni cambia ningún dato
del backoffice:
- la base de datos la deniega en las políticas de seguridad (RLS), las RPC y Storage;
- las Edge Functions responden `403 MFA_REQUERIDO` o `403 MFA_ALTA_REQUERIDA`.

Fuera de este alcance, a propósito:
- la tienda y los compradores;
- las integraciones de servidor a servidor (API del ERP, MasterAdmin, webhooks, workers).

## Activar por grupos (por empresa)

**Configuración → Seguridad → «Verificación en dos pasos obligatoria»**. Lo cambian el propietario o un
administrador, marcando los roles obligados. Las reglas:

- **Lista vacía.** Es el estado inicial: nadie está obligado y todo sigue como antes.
- **Activación voluntaria.** Cualquier persona puede activarla desde el menú de su cuenta → «Verificación en dos
  pasos». Una vez activada, su sesión de un paso deja de abrir datos aunque su rol no esté obligado.
- **Tu propio rol.** Para obligarlo, primero activa tu app y verifícala. El servidor rechaza el cambio con
  `MFA_ACTIVA_TU_FACTOR` si lo intentas en AAL1, para que no te quedes fuera.
- **Auditoría.** Cada cambio queda registrado como `mfa.policy_updated`, con la lista anterior y la nueva.
- **Días de gracia.** Al marcar un rol nuevo se elige un plazo: sin plazo, o 3, 7, 14 o 30 días.
  - Mientras dura, esas personas entran sin el código y ven un aviso con la fecha desde la que se les exigirá.
  - Vencido el plazo, se exige solo, sin ningún proceso aparte.
  - Volver a guardar no alarga un plazo ni le da plazo a un rol que ya se exigía.
  - Con plazo se puede incluir el propio rol aunque todavía no tengas la app.
- **Estado del equipo.** En Configuración → Usuarios, la columna «Verificación» muestra quién la tiene
  activada y quién no. Solo la ven el propietario y los administradores.

Cada persona puede vincular **varios dispositivos con nombre**, por ejemplo un celular de respaldo, desde el
menú de su cuenta. Para quitar uno pide el código de otro dispositivo que siga activo; si su rol está
obligado, no deja quitar el último. Vincular o quitar una app queda en la bitácora (`mfa.factor_added` /
`mfa.factor_removed`) y se avisa por correo a la persona. En la pantalla del código, después de 5 códigos
incorrectos seguidos el formulario se pausa 60 segundos; además rige el límite de Supabase en el servidor.

Orden recomendado (primera etapa del estándar: cuentas privilegiadas):
1. **Propietario y Administrador.** Primero activan su propia verificación y luego marcan sus roles.
2. **Catálogo y Pedidos.**
3. **Vendedor y Solo lectura**, según cómo trabaje cada empresa.

## Recuperación por pérdida del celular

**Configuración → Usuarios → «Restablecer verificación»** sobre la persona. Lo hacen el propietario o un
administrador, siguiendo estos pasos:
1. Verifica a la persona por **otro canal** (una llamada, en persona) y escribe cómo lo hiciste. Ese motivo queda
   en la auditoría.
2. Confirma con **tu** código. El servidor exige un reto de hace menos de 15 minutos.
3. El sistema hace tres cosas:
   - le quita la app;
   - **cierra todas sus sesiones**;
   - registra `mfa.factor_reset` y le envía el correo «Se restableció tu verificación en dos pasos».
4. La persona entra con su contraseña. Si su rol lo exige, el sistema le pide vincular una app nueva antes de
   devolverle el acceso.

No se puede usar en estos casos:
- **Sobre uno mismo.** Cada persona cambia su propia app desde el menú de su cuenta, y eso también exige el código.
- **Sobre el propietario.** Lo recupera el operador de la plataforma (pendiente de definir, ver abajo).
- **Sobre quien también trabaja en otra organización**, porque la app es de la persona y no de la empresa.

## Configuración por ambiente

Supabase Auth del proyecto:
- `mfa_totp_enroll_enabled` = `true` y `mfa_totp_verify_enabled` = `true`. Ya están así en QAS (verificado el
  2026-12-15).
- Los correos propios de Supabase al vincular o quitar un factor (`mailer_notifications_mfa_factor_*`) están
  **desactivados** en QAS.
- El aviso que sí sale es el de la recuperación (`member.mfa_reset`, por MailHub).

Las piezas:

| Pieza | Dónde |
|---|---|
| Regla en la base | `supabase/migrations/20261215100000_mfa_aal2.sql` |
| Sesión viva, verificación reciente y recuperación | `supabase/migrations/20261215110000_mfa_sessions_recovery.sql` |
| Borde | `supabase/functions/_runtime/verify.ts` (`requireMfa`), `_shared/mfa.ts` |
| Front | `src/features/auth/mfa/`, `settings/MfaPolicySection.tsx`, `settings/MemberMfaResetDialog.tsx` |

Los secretos, los QR y los códigos no se guardan ni se registran en ningún log: viven solo en Supabase Auth y en
el estado del campo mientras se escribe.

## Revisión de seguridad (QA-01, 2026-12-15)

La hizo un revisor independiente, solo con el código. Lo corregido en
`supabase/migrations/20261215160000_mfa_hardening.sql`:

- **Recuperación sobre personas ajenas (media-alta).** Se rechaza al objetivo si es `@ebim.pe`, si tiene
  otra membresía (en cualquier sociedad o estado) o si tiene una cuenta de comprador. El factor es de la
  persona, y borrarlo desde un tenant la desprotegía en todo lo demás.
- **Aviso desviable (baja).** El correo va a `auth.users`, no a `tenant_members.email`.
- **Columnas editables (baja).** La app solo puede cambiar `role` y `status` de `tenant_members`, y
  `@ebim.pe` no puede ser miembro (CHECK).
- **Token ya emitido tras cerrar sesiones (baja).** Las funciones de membresía exigen la sesión viva
  (`ebim.session_is_active`): tras una recuperación, el acceso se corta al instante.

Sin hallazgos en: la exigencia de AAL2 (RLS, RPC, Storage), `my_mfa_status` (no filtra entre tenants),
`mfa_settings_set` (sin autobloqueo), CORS y front (secretos y códigos no van a logs ni a almacenamiento).

## Pruebas

```
npx vitest run supabase/tests/mfa-aal2.test.ts supabase/tests/mfa-recovery.test.ts \
  supabase/tests/mfa-team-events-grace.test.ts supabase/tests/edge-mfa.test.ts \
  supabase/tests/edge-auth-verify.test.ts src/features/auth/mfa e2e/totp.test.ts
npm test            # suite completa

# E2E en navegador (MFA-12): cuenta con MFA activo y la clave manual de su app, por entorno
E2E_MFA_EMAIL=… E2E_MFA_PASSWORD=… E2E_MFA_SECRET=… npm run e2e -- mfa
```

**Piloto en QAS (2026-12-15).** Se probó contra la base real dentro de una transacción que siempre vuelve atrás,
sin dejar escrito ningún factor ni política. Persona usada: el propietario de MiQuímica, con 702 productos.

| Caso | Productos visibles |
|---|---|
| Sin factor, sesión de un paso (como hoy) | 702 |
| Con app vinculada, sesión de un paso | **0** (`can_access` = falso) |
| Con app vinculada, sesión de dos pasos | 702 |
| Rol obligado sin app, sesión de un paso | **0** |
| Rol obligado, sesión de dos pasos | 702 |

## Retroalimentación por aplicación (formato del estándar)

- **Aplicación y estado:** eCommerce by EBIM — **en QA, lista para activar por grupos**.
- **Alcance y evidencia:**
  - **Roles cubiertos:** todos los del backoffice (owner, admin, catalog, orders, sales_rep, viewer), con
    obligación configurable por empresa.
  - **Canales:** portal web del backoffice, en escritorio y móvil.
  - **Fuera de alcance:** la tienda y los compradores.
  - **Integraciones M2M:** sin cambios. Siguen autenticadas por OAuth, HMAC o JWT de MasterAdmin.
  - **Pruebas:**
    - base de datos: 30;
    - borde: 11, más las reglas estructurales;
    - front: 21;
    - suite completa en verde;
    - piloto contra la base de QAS.
  - **Commits** en `origin/dev` y `origin/qas`, del 2026-12-15.
- **Pendientes y fecha:**
  1. **Prueba con una sesión real en QAS.** Las cuentas E2E del `.env` no entran en QAS: hace falta que un usuario
     real vincule su app y entre.
  2. **Recuperación del propietario.** Definir quién la hace: propuesta, el operador de la plataforma con un
     procedimiento propio.
  3. **SSO desde el hub (GMAO).** Decidir entre dos opciones:
     - repetir el código en eCommerce;
     - proponer al buzón un claim de MFA del hub, que es un cambio breaking del contrato §2.
  4. **Avisos de Supabase.** Activar, si se quiere, los avisos al vincular o quitar un factor.
  - **Fecha propuesta de activación:** en cuanto pase el punto 1, empezando por propietario y administrador de
    MiQuímica.
