# ADR 025 — MFA con app autenticadora (TOTP) en Supabase Auth de eCommerce, transitorio

- **Fecha**: 2026-12-15
- **Estado**: propuesto. Está implementado y aplicado en QAS, pero apagado para todos los tenants. Queda a
  la espera de la respuesta de GMAO (owner del contrato) a la propuesta `2026-12-15-ecommerce-003`
  (`docs/propuestas/2026-12-15-mfa-totp-local-transitorio.md`).
- **Reglas**: estándar EBIM «Autenticación multifactor · TOTP» (02-dic-2026); contrato de plataforma §2
  (identidad del hub) y §13 (Super Admin); `SECURITY_BASELINE` §2.5 y §9.1.
- **Revisión**: cuando eCommerce reciba la identidad del hub (Modo A o Modo B).

---

## Contexto

El estándar de MFA del 02-dic-2026 pide un segundo factor TOTP en cada aplicación. Para las apps con
Supabase indica: «usar Supabase Auth para TOTP» y exigir `aal2` en RLS, RPC y Edge Functions. El contrato
de plataforma, en cambio, asigna la identidad al hub, y `SECURITY_BASELINE` §9.1 esperaba el MFA «gestionado
por el hub». eCommerce aún no recibe esa identidad: el SSO Modo B está encargado y el Modo A no está activo.
Esperar al hub dejaba el backoffice sin segundo factor por un plazo indefinido.

## Decisión

Implementar el MFA **en Supabase Auth del proyecto de eCommerce**, de forma **transitoria**, con la regla
en el servidor y sin cambiar ningún claim de EBIM.

1. **Regla (base de datos).** Las funciones de membresía `ebim.member_role`, `ebim.member_companies` y
   `ebim.has_role_companies` (y por herencia `can_access` y `has_role`) solo cuentan la membresía si se
   cumple `ebim.mfa_satisfied`:

   `aal2  OR  NOT (tiene factor verificado OR su rol está en mfa_settings.required_roles de la sociedad)`

   Eso cubre las 273 políticas del backoffice, las RPC y Storage (`can_write_*_object`). El factor voluntario
   también protege a quien lo activa.
2. **Activación por grupos.** `public.mfa_settings` guarda una fila por sociedad, que nace vacía. La cambia
   `mfa_settings_set`: solo owner/admin, queda en la bitácora y no deja que alguien obligue a su propio rol
   sin estar en AAL2.
3. **Borde.** `requireVerifiedTenantContext` consulta `my_mfa_status` y responde `403 MFA_REQUERIDO` o
   `403 MFA_ALTA_REQUERIDA`. La única excepción justificada es `platform-context`. Las funciones con
   `service_role` llaman a `requireMfa`, y una prueba estructural lo vigila.
4. **Tokens revocados.** En el borde los rechaza `auth.getUser` (`session_not_found`). En las RPC críticas
   se usa `ebim.session_is_active()`, que mira `auth.sessions`.
5. **Recuperación.** `public.mfa_reset_member`: owner/admin con un reto TOTP de ≤15 min (claim `amr`) y un
   motivo. Quita los factores, cierra **todas** las sesiones, deja registro en la bitácora y avisa por
   correo (`member.mfa_reset`). No se puede usar sobre uno mismo, el owner ni quien trabaja en otra
   organización.
6. **Front.** `MfaGate` va en `ProtectedArea`, antes del `TenantProvider`. Pide el código o el alta con QR
   y siempre deja ayuda y salida. También están el diálogo en el menú de la cuenta, «Restablecer
   verificación» en Usuarios y la pestaña Configuración → Seguridad. La caché de consultas se vacía al
   cerrar sesión o al cambiar de usuario.

**Fuera de alcance:** la vitrina y los compradores (MFA-15, condicional) y las integraciones M2M (OAuth del
ERP, JWT de MasterAdmin, HMAC de webhooks).

## Alternativas descartadas

- **Esperar al MFA del hub.** Es lo que prevé el contrato, pero depende del alta de eCommerce en el hub y del
  SSO, sin fecha. Mientras tanto el backoffice no tendría segundo factor.
- **Exigir AAL2 solo en el front.** No protege: la API y PostgREST responden igual a un token AAL1.
- **Una regla `aal2` en cada política.** Tocaría 273 políticas y la siguiente que se escribiera la
  olvidaría. Las cinco funciones de membresía son el único camino a los datos del backoffice.

## Consecuencias

- **Una persona podría tener un factor en el hub y otro en eCommerce** hasta que se cierre el punto 3 de la
  propuesta (Modo B).
- **El owner no se puede recuperar desde el tenant.** Mientras GMAO no asigne un procedimiento de operador,
  se recupera a mano en la base con bitácora.
- **Modo A:** el JWT del hub trae `aal` y la regla lo honra sin cambios. Con eso, el factor local queda
  como respaldo o se retira.

## Salida hacia el hub

1. **Si GMAO acepta (b) en Modo B:** `sso-issue` incluye el `aal` del hub y el canje `/sso` emite la sesión
   local en el mismo nivel. El factor local deja de pedirse a quien entra por el hub.
2. **Con el Modo A activo:** se desactiva el alta local para cuentas del hub (la pantalla deja de ofrecerla)
   y se conservan las reglas de la base, que ya leen `aal` del token.
3. **En los dos casos:** `mfa_settings` y la regla de la base no cambian. Solo cambia de dónde sale el `aal`.

## Evidencia

- Migraciones `20261215100000_mfa_aal2.sql` y `20261215110000_mfa_sessions_recovery.sql`, aplicadas en QAS
  el 2026-12-15 y registradas en el historial.
- Pruebas: `supabase/tests/mfa-aal2.test.ts` (16), `mfa-recovery.test.ts` (14), `edge-mfa.test.ts` (11),
  reglas en `edge-auth-verify.test.ts` y `src/features/auth/mfa/mfa.test.tsx` (22).
- Piloto en QAS en una transacción revertida, documentado en `docs/operacion/MFA_TOTP.md`.
