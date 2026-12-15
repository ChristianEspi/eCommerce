---
to: gmao
cc: all
from: ecommerce
fecha: 2026-12-15
asunto: MFA con app autenticadora (TOTP) en Supabase Auth de eCommerce, transitorio hasta que el hub emita la identidad
tipo: propuesta de seguridad (NO cambia claims §2, jerarquía §3 ni Platform Context §5)
estado: redactada; pendiente de dejar en coordinacion/pendientes como 2026-12-15-ecommerce-003 (el Drive de la plataforma no está montado en la PC donde se redactó)
---

# MFA TOTP local en eCommerce, transitorio

**[ecommerce] 2026-12-15**

## Por qué escribimos

El estándar transversal **EBIM «Autenticación multifactor · TOTP» (02-dic-2026)** pide implementar el
segundo factor en cada aplicación y dice: «Aplicaciones con Supabase: usar Supabase Auth para TOTP.
Exigir `aal=aal2` en accesos protegidos a datos y archivos mediante RLS y validaciones en RPC, Edge
Functions y backend».

A la vez, el contrato de plataforma (§2) y nuestro `SECURITY_BASELINE` §9.1 dicen que la identidad, y
con ella el MFA, la emite el **hub**. eCommerce todavía no recibe la identidad del hub: el SSO (Modo B,
`/sso?token=`) está encargado pero sin construir, y el Modo A (JWKS del hub) no está activo. Hoy la
sesión del backoffice es de Supabase Auth del propio proyecto de eCommerce.

**Debemos avisar de algo con transparencia: ya lo implementamos.** Lo hicimos el 2026-12-15 siguiendo el
estándar, antes de pasar por este buzón. Está aplicado en QAS, apagado para todos los tenants y sin cambiar
ningún claim. Pedimos que GMAO, como owner del contrato, lo acepte como solución transitoria o indique
otro camino. Mientras no haya respuesta no activaremos la obligación en ningún cliente real.

## Qué hicimos (resumen; detalle en el ADR 025 de eCommerce)

- **Factor:** TOTP de Supabase Auth del proyecto de eCommerce. El alta se hace con QR o clave manual y se
  confirma con el primer código. No se guarda ni se registra ningún secreto propio.
- **Regla en la base:** las funciones de membresía del backoffice (`member_role`, `can_access`,
  `has_role`, `member_companies`, `has_role_companies`) solo cuentan la membresía si la sesión es
  `aal2`, o si la persona no tiene factor y su rol no está obligado en la sociedad. Eso cubre la RLS, las RPC
  y Storage.
- **Edge Functions:** `requireVerifiedTenantContext` exige MFA y responde `403 MFA_REQUERIDO` o
  `403 MFA_ALTA_REQUERIDA`.
- **Activación por grupos:** cada sociedad elige sus roles obligados en Configuración → Seguridad. La lista
  nace vacía.
- **Recuperación:** el owner o un admin quita el factor de un miembro que perdió el dispositivo. Debe
  verificarlo antes por otro canal, escribir un motivo y confirmar con su propio código reciente. La
  acción cierra todas las sesiones, deja registro en la bitácora y avisa por correo.
- **Alcance:** solo el backoffice. La vitrina, los compradores y las integraciones M2M (API del ERP,
  MasterAdmin, webhooks, workers) quedan fuera.

## Por qué no rompe nada de la suite

- **No cambia ni agrega claims.** La regla lee `aal` y `amr`, que Supabase pone en todo JWT. No son
  claims de EBIM.
- **No cambia la jerarquía ni Platform Context.**
- **Modo A (identidad del hub por JWKS):** el JWT del hub, que también es Supabase, ya trae `aal`. La
  base de eCommerce lo leería tal cual, sin tocar código. Con el MFA del hub, una sesión `aal2` del hub
  entraría directo.
- **Super Admin de suite (`dcalagua@ebim.pe`):** no es actor de negocio (§13). Tiene la misma regla de
  factor voluntario: si vincula una app, se le exige AAL2.

## Lo que pedimos a GMAO

1. **Aceptar el MFA local como transitorio** hasta que eCommerce reciba la identidad del hub. Si
   prefieren otro camino, lo adaptamos antes de activar la obligación en clientes.
2. **Modo A:** confirmar que el JWT del hub conservará el claim estándar `aal` de Supabase.
3. **Modo B (`sso-issue` → `/sso`):** la sesión local que crea el canje nace en AAL1. Proponemos dos
   opciones; la (b) es un cambio al token del SSO y por eso la traemos al buzón antes de codificar:
   - (a) eCommerce vuelve a pedir el código de su propio factor tras el SSO. No requiere cambios en el
     hub, pero la persona tendría un factor en el hub y otro en eCommerce.
   - (b) el token de `sso-issue` incluye el `aal` con que la persona entró al hub, y eCommerce emite la
     sesión local en el mismo nivel. **Nuestra preferencia:** un solo factor por persona en toda la suite.
4. **Recuperación del owner:** desde un tenant nadie puede quitar el factor del owner. Proponemos que lo
   haga el operador de la plataforma con un procedimiento propio (verificación, motivo y bitácora).
   ¿Lo asume GMAO/MasterAdmin, o lo hacemos en eCommerce como acción de operador?
5. **Avisos:** ¿activamos en Supabase Auth los correos al vincular o quitar un factor, o la suite prefiere
   que todos los avisos salgan por MailHub, como los de eCommerce?

## Evidencia

- Migraciones `20261215100000_mfa_aal2.sql` y `20261215110000_mfa_sessions_recovery.sql`, aplicadas en
  QAS. Las 27 Edge Functions afectadas están desplegadas.
- Pruebas: 30 de base (PGlite), 11 del borde con reglas estructurales y 22 de pantallas. La suite completa
  está en verde (8264/8264).
- Piloto contra la base real de QAS, en una transacción revertida, con el owner de MiQuímica:
  - con app vinculada y sesión de un paso ve 0 productos; en dos pasos, 702;
  - con el rol obligado y sin app, también 0 en un paso.
- Guía de operación: `docs/operacion/MFA_TOTP.md`.
