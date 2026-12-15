import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded'
import DnsRoundedIcon from '@mui/icons-material/DnsRounded'
import LanguageRoundedIcon from '@mui/icons-material/LanguageRounded'
import LinkRoundedIcon from '@mui/icons-material/LinkRounded'
import MenuBookRoundedIcon from '@mui/icons-material/MenuBookRounded'
import VerifiedUserRoundedIcon from '@mui/icons-material/VerifiedUserRounded'
import { Alert, Box, IconButton, Link, Stack, Tooltip, Typography } from '@mui/material'
import { useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { useI18n } from '@/shared/i18n/i18n-context'
import type { MessageKey } from '@/shared/i18n/messages'
import { formatDateTime } from '@/shared/lib/format'
import { R } from '@/theme/tokens'
import { SectionCard } from '@/shared/ui/SectionCard'
import { StatusChip, type StatusTone } from '@/shared/ui/StatusChip'
import { PrimaryButton, SecondaryButton } from '@/shared/ui/buttons'
import { useFeedback } from '@/shared/ui/feedback-context'
import { ErrorState, LoadingState } from '@/shared/ui/states'
import { commonErrorText } from '@/shared/lib/commonErrors'
import {
  domainPhase,
  isApexDomain,
  relativeHost,
  useClaimDomain,
  useDomainOverview,
  useVerifyDomain,
  type CheckResult,
  type ConnectionCheck,
  type DomainError,
  type DomainPhase,
  type DomainVerifyResult,
} from './customDomain'

/**
 * Configuración › Dominio (2026-12-15).
 *
 * Una guía en tres pasos con el estado real de cada uno:
 *  1. el dominio (se escribe en Tiendas: un solo lugar donde cambia);
 *  2. probar que es del comercio: un TXT con un token del servidor, que
 *     `domain-verify` busca en el DNS público;
 *  3. conectar el sitio: los registros que el hosting asignó a ESE dominio, que
 *     carga el operador. Verificar no es lo mismo que estar en línea, y la
 *     pantalla no lo disfraza: «verificado» y «activo» son dos estados.
 */

const PHASE_TONE: Record<DomainPhase, StatusTone> = {
  no_domain: 'default',
  not_started: 'default',
  pending: 'info',
  failed: 'error',
  verified: 'warning',
  live: 'success',
}

const RESULT_SEVERITY: Record<CheckResult, 'success' | 'warning' | 'error' | 'info'> = {
  ok: 'success',
  txt_missing: 'warning',
  txt_mismatch: 'error',
  dns_unavailable: 'info',
}

const ERROR_KEY: Record<string, MessageKey> = {
  SIN_PERMISO: 'customDomain.error.permission',
  OPERADOR_NO_ES_ACTOR: 'customDomain.error.permission',
  TIENDA_FUERA_DE_SOCIEDAD_ACTIVA: 'customDomain.error.permission',
  MODULO_NO_CONTRATADO: 'customDomain.error.module',
  DOMINIO_NO_DECLARADO: 'customDomain.error.noDomain',
  DOMINIO_SIN_TOKEN: 'customDomain.error.noToken',
  DOMINIO_VERIFICACION_OBSOLETA: 'customDomain.error.stale',
  MFA_REQUERIDO: 'customDomain.error.mfa',
  MFA_ALTA_REQUERIDA: 'customDomain.error.mfa',
}

const PURPOSE_KEY: Record<string, MessageKey> = {
  site: 'customDomain.purpose.site',
  certificate: 'customDomain.purpose.certificate',
}

const CONNECTION_TONE: Record<ConnectionCheck['status'], StatusTone> = {
  ok: 'success',
  missing: 'warning',
  different: 'error',
  unknown: 'default',
}

/** Un valor para copiar tal cual al panel de DNS. */
function CopyValue({ label, value }: { label: string; value: string }) {
  const { t } = useI18n()
  const { notify } = useFeedback()

  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      notify(t('customDomain.copied'))
    } catch {
      notify(t('customDomain.copyFailed'), 'error')
    }
  }

  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography sx={{ fontSize: 12, color: 'var(--muted)', fontWeight: 600 }}>{label}</Typography>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, minWidth: 0 }}>
        <Typography
          component="code"
          sx={{
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            fontSize: 13,
            wordBreak: 'break-all',
            minWidth: 0,
          }}
        >
          {value}
        </Typography>
        <Tooltip title={t('customDomain.record.copy')}>
          <IconButton size="small" onClick={() => void copy()} aria-label={`${t('customDomain.record.copy')}: ${label}`}>
            <ContentCopyRoundedIcon fontSize="inherit" />
          </IconButton>
        </Tooltip>
      </Stack>
    </Box>
  )
}

/** Un registro DNS como fila: en móvil, los tres datos uno debajo del otro. */
function RecordRow({
  type,
  host,
  value,
  domain,
  purpose,
  status,
}: {
  type: string
  host: string
  value: string
  domain: string
  purpose?: string
  status?: ConnectionCheck['status']
}) {
  const { t } = useI18n()
  const name = relativeHost(host, domain)
  return (
    <Box
      sx={{
        border: '1px solid var(--border)',
        borderRadius: `${R.md}px`,
        p: 1.5,
        display: 'grid',
        gap: 1.5,
        gridTemplateColumns: { xs: '1fr', md: '90px minmax(0, 1fr) minmax(0, 1.4fr)' },
        alignItems: 'start',
      }}
    >
      <Box>
        <Typography sx={{ fontSize: 12, color: 'var(--muted)', fontWeight: 600 }}>
          {t('customDomain.record.type')}
        </Typography>
        <Typography sx={{ fontWeight: 700 }}>{type}</Typography>
        {purpose && (
          <Typography sx={{ fontSize: 12, color: 'var(--muted)' }}>
            {PURPOSE_KEY[purpose] ? t(PURPOSE_KEY[purpose]) : purpose}
          </Typography>
        )}
        {status && (
          <Box sx={{ mt: 0.75 }}>
            <StatusChip tone={CONNECTION_TONE[status]} label={t(`customDomain.connection.${status}` as MessageKey)} />
          </Box>
        )}
      </Box>
      <Box sx={{ minWidth: 0 }}>
        <CopyValue label={t('customDomain.record.name')} value={name} />
        {name !== host && (
          <Typography sx={{ fontSize: 12, color: 'var(--muted)', mt: 0.5, wordBreak: 'break-all' }}>
            {t('customDomain.record.fqdn').replace('{fqdn}', host)}
          </Typography>
        )}
      </Box>
      <CopyValue label={t('customDomain.record.value')} value={value} />
    </Box>
  )
}

/** El paso hecho se marca a la derecha del título, no cambiando el título. */
function StepDone({ done }: { done: boolean }) {
  const { t } = useI18n()
  return done ? <StatusChip tone="success" label={t('customDomain.step.done')} /> : null
}

export function DomainSection({ storeId, canManage }: { storeId: string | null; canManage: boolean }) {
  const { t, locale } = useI18n()
  const overview = useDomainOverview(canManage ? storeId : null)
  const claim = useClaimDomain(storeId)
  const verify = useVerifyDomain(storeId)
  const [lastVerify, setLastVerify] = useState<DomainVerifyResult | null>(null)

  // Lo propio del dominio con su texto; lo común (sin conexión, sesión,
  // servidor, código desconocido) con el texto compartido, que dice qué hacer.
  const errorText = (e: DomainError | null) => {
    if (!e) return null
    const own = ERROR_KEY[e.code]
    return own ? t(own) : commonErrorText(e.code, t)
  }

  if (overview.isPending) return <LoadingState />
  if (overview.isError) return <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />

  const o = overview.data
  const phase = domainPhase(o)
  const domain = o.domain ?? ''
  const verified = o.status === 'verified'
  const live = phase === 'live'
  const connection = lastVerify?.connection ?? []
  const statusOf = (host: string) =>
    connection.find((c) => c.host.toLowerCase() === host.toLowerCase())?.status

  async function onVerify() {
    try {
      const result = await verify.mutateAsync()
      setLastVerify(result)
    } catch {
      // El error se pinta debajo del botón (`verify.error`).
    }
  }

  const summary = t(`customDomain.summary.${phase}` as MessageKey).replace('{domain}', domain)

  return (
    <Stack spacing={2.5}>
      <SectionCard
        icon={<LanguageRoundedIcon />}
        title={t('customDomain.title')}
        subtitle={t('customDomain.subtitle')}
        padded
      >
        <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ gap: 1.5, alignItems: { sm: 'center' } }}>
          <StatusChip tone={PHASE_TONE[phase]} label={t(`customDomain.phase.${phase}` as MessageKey)} />
          <Typography sx={{ fontSize: 14 }}>{summary}</Typography>
        </Stack>
      </SectionCard>

      {/* Paso 1 · el dominio */}
      <SectionCard
        icon={<LinkRoundedIcon />}
        title={`1. ${t('customDomain.step1.title')}`}
        meta={<StepDone done={Boolean(o.domain)} />}
        subtitle={t('customDomain.step1.help')}
        padded
      >
        <Stack spacing={1.5}>
          {o.domain ? (
            <Typography sx={{ fontWeight: 700, fontSize: 18, wordBreak: 'break-all' }}>{o.domain}</Typography>
          ) : (
            <Alert severity="info">{t('customDomain.step1.empty')}</Alert>
          )}
          <Box>
            <Link component={RouterLink} to="/app/stores" sx={{ color: 'var(--accent-deep)', fontWeight: 600 }}>
              {o.domain ? t('customDomain.step1.edit') : t('customDomain.step1.add')}
            </Link>
          </Box>
          {o.domain && o.store_status !== 'active' && (
            <Alert severity="warning">{t('customDomain.step1.storeInactive')}</Alert>
          )}
          {o.domain && isApexDomain(o.domain) && (
            <Alert severity="warning">{t('customDomain.step1.apex')}</Alert>
          )}
        </Stack>
      </SectionCard>

      {/* Paso 2 · propiedad */}
      <SectionCard
        icon={<VerifiedUserRoundedIcon />}
        title={`2. ${t('customDomain.step2.title')}`}
        meta={<StepDone done={verified} />}
        subtitle={t('customDomain.step2.help')}
        padded
      >
        {!o.domain ? (
          <Typography sx={{ color: 'var(--muted)', fontSize: 14 }}>{t('customDomain.step2.locked')}</Typography>
        ) : verified ? (
          <Alert severity="success">
            {t('customDomain.step2.verifiedAt').replace('{when}', o.verified_at ? formatDateTime(o.verified_at, locale) : '—')}
          </Alert>
        ) : !o.token ? (
          <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
            <Typography sx={{ fontSize: 14 }}>{t('customDomain.step2.generateHelp')}</Typography>
            <PrimaryButton onClick={() => claim.mutate()} disabled={claim.isPending}>
              {t('customDomain.step2.generate')}
            </PrimaryButton>
            {claim.error && <Alert severity="error">{errorText(claim.error)}</Alert>}
          </Stack>
        ) : (
          <Stack spacing={1.5}>
            <RecordRow
              type="TXT"
              host={o.verification_host ?? `_ebim-verify.${domain}`}
              value={o.token}
              domain={domain}
            />
            <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ gap: 1, alignItems: { sm: 'center' } }}>
              <PrimaryButton onClick={() => void onVerify()} disabled={verify.isPending}>
                {verify.isPending ? t('customDomain.step2.verifying') : t('customDomain.step2.verify')}
              </PrimaryButton>
              {o.checked_at && (
                <Typography sx={{ fontSize: 13, color: 'var(--muted)' }}>
                  {t('customDomain.step2.lastCheck').replace('{when}', formatDateTime(o.checked_at, locale))}
                </Typography>
              )}
            </Stack>
            {lastVerify?.throttled && <Alert severity="info">{t('customDomain.result.throttled')}</Alert>}
            {o.check_result && !lastVerify?.throttled && (
              <Alert severity={RESULT_SEVERITY[o.check_result]}>
                {t(`customDomain.result.${o.check_result}` as MessageKey)}
              </Alert>
            )}
            {verify.error && <Alert severity="error">{errorText(verify.error)}</Alert>}
          </Stack>
        )}
      </SectionCard>

      {/* Paso 3 · conexión del sitio */}
      <SectionCard
        icon={<DnsRoundedIcon />}
        title={`3. ${t('customDomain.step3.title')}`}
        meta={<StepDone done={live} />}
        subtitle={t('customDomain.step3.help')}
        padded
      >
        {!verified ? (
          <Typography sx={{ color: 'var(--muted)', fontSize: 14 }}>{t('customDomain.step3.locked')}</Typography>
        ) : live ? (
          <Alert severity="success">
            {t('customDomain.step3.live')}{' '}
            <Link href={`https://${domain}`} target="_blank" rel="noopener noreferrer" sx={{ fontWeight: 700 }}>
              https://{domain}
            </Link>
          </Alert>
        ) : o.dns_records.length === 0 ? (
          <Alert severity="info">{t('customDomain.step3.waiting')}</Alert>
        ) : (
          <Stack spacing={1.5}>
            {o.dns_records.map((r) => (
              <RecordRow
                key={`${r.type}-${r.host}`}
                type={r.type}
                host={r.host}
                value={r.value}
                domain={domain}
                purpose={r.purpose}
                status={statusOf(r.host)}
              />
            ))}
            <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ gap: 1, alignItems: { sm: 'center' } }}>
              <SecondaryButton onClick={() => void onVerify()} disabled={verify.isPending}>
                {t('customDomain.step3.check')}
              </SecondaryButton>
              <Typography sx={{ fontSize: 13, color: 'var(--muted)' }}>{t('customDomain.step3.after')}</Typography>
            </Stack>
          </Stack>
        )}
      </SectionCard>

      {/* Guía */}
      <SectionCard
        icon={<MenuBookRoundedIcon />}
        title={t('customDomain.guide.title')}
        subtitle={t('customDomain.guide.subtitle')}
        padded
      >
        <Box component="ol" sx={{ m: 0, pl: 2.5, display: 'grid', gap: 1, fontSize: 14 }}>
          {([1, 2, 3, 4, 5] as const).map((n) => (
            <li key={n}>{t(`customDomain.guide.step${n}` as MessageKey)}</li>
          ))}
        </Box>
        <Typography sx={{ fontWeight: 700, mt: 2, mb: 1, fontSize: 14 }}>{t('customDomain.guide.tipsTitle')}</Typography>
        <Box component="ul" sx={{ m: 0, pl: 2.5, display: 'grid', gap: 1, fontSize: 14, color: 'var(--muted)' }}>
          {(['propagation', 'proxy', 'apex', 'conflict', 'keep'] as const).map((k) => (
            <li key={k}>{t(`customDomain.guide.tip.${k}` as MessageKey)}</li>
          ))}
        </Box>
      </SectionCard>
    </Stack>
  )
}
