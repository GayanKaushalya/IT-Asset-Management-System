import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '../../components/ui/Modal';
import { useAuth } from '../../auth/AuthContext';
import { canAccessCctvCredentials } from '../../auth/permissions';
import { api } from '../../services/client';
import type { MetaCompany, MetaLocation } from '../../services/metaCache';
import type { EntityConfig, FieldDef } from './cctvEntities';
import CctvQrModal from './CctvQrModal';
import { EQUIPMENT_ENDPOINT, str, unwrapObject, type CctvRow, type EquipmentType } from './cctvUtils';
import { useCctvList } from './useCctv';

type CredentialMeta = {
  username?: string | null;
  has_password?: boolean;
  has_verification?: boolean;
};

type RevealedSecrets = { password: string | null; verification: string | null };

/** Revealed secrets are hidden again automatically after this long. */
const REVEAL_TIMEOUT_MS = 30_000;
const MASK = '••••••••';

function recordId(res: unknown): number | null {
  const o = unwrapObject<Record<string, unknown>>(res);
  const raw = o.id ?? (res as Record<string, unknown> | null)?.id;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export type EntityModalMode = 'view' | 'edit' | 'create';

type Props = {
  open: boolean;
  mode: EntityModalMode;
  config: EntityConfig;
  row: CctvRow | null;
  companies: MetaCompany[];
  locations: MetaLocation[];
  /** Pre-selected company when creating. */
  defaultCompanyId?: number | null;
  canManage: boolean;
  onClose: () => void;
  onEdit: () => void;
  onSaved: () => void;
};

const NO_PARAMS = {};

function initialValues(config: EntityConfig, row: CctvRow | null, defaultCompanyId?: number | null) {
  const v: Record<string, string> = {};
  for (const f of config.fields) {
    let raw = row ? str(row[f.key]) : (config.defaults?.[f.key] ?? '');
    if (f.type === 'date' && raw.length > 10) raw = raw.slice(0, 10);
    v[f.key] = raw;
  }
  if (!row && defaultCompanyId && 'company_id' in v && !v.company_id) v.company_id = String(defaultCompanyId);
  return v;
}

function lookupLabel(r: CctvRow): string {
  const parts = [str(r.asset_tag), [str(r.brand), str(r.model)].filter(Boolean).join(' '), str(r.site_name)].filter(Boolean);
  return parts.join(' · ') || `#${str(r.id)}`;
}

function buildPayload(config: EntityConfig, values: Record<string, string>, mode: EntityModalMode) {
  const out: Record<string, unknown> = {};
  for (const f of config.fields) {
    if (f.createOnly && mode === 'edit') continue;
    const raw = (values[f.key] ?? '').trim();
    if (raw === '') {
      // blank asset tag on create → let backend generate; elsewhere explicit null clears the value
      if (f.key === 'asset_tag') continue;
      if (mode === 'edit') out[f.key] = null;
      continue;
    }
    const numeric =
      f.type === 'number' ||
      f.type === 'company' ||
      f.type === 'location' ||
      f.type === 'lookup_recorder' ||
      f.type === 'lookup_network' ||
      f.type === 'lookup_equipment';
    out[f.key] = numeric ? Number(raw) : raw;
  }
  return out;
}

export default function CctvEntityModal({
  open,
  mode,
  config,
  row,
  companies,
  locations,
  defaultCompanyId,
  canManage,
  onClose,
  onEdit,
  onSaved,
}: Props) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [qrOpen, setQrOpen] = useState(false);
  const { user } = useAuth();
  const canCreds = canAccessCctvCredentials(user);
  const isRecorder = config.id === 'recorders';

  // Device-access (credentials) state — recorders only. Passwords never live in `values`.
  const [credMeta, setCredMeta] = useState<CredentialMeta | null>(null);
  const [credLoading, setCredLoading] = useState(false);
  const [credError, setCredError] = useState('');
  const [credUsername, setCredUsername] = useState('');
  const [credPassword, setCredPassword] = useState('');
  const [credVerification, setCredVerification] = useState('');
  const [revealed, setRevealed] = useState<RevealedSecrets | null>(null);
  const [revealBusy, setRevealBusy] = useState(false);
  const revealTimer = useRef<number | null>(null);
  /** Set when the recorder row was saved but the credentials step failed (avoids duplicate create on retry). */
  const [savedRecorderId, setSavedRecorderId] = useState<number | null>(null);

  const hideSecrets = useCallback(() => {
    if (revealTimer.current != null) {
      window.clearTimeout(revealTimer.current);
      revealTimer.current = null;
    }
    setRevealed(null);
  }, []);

  useEffect(() => {
    if (!open) {
      setQrOpen(false);
      return;
    }
    setValues(initialValues(config, row, defaultCompanyId));
    setError('');
    setBusy(false);
    setQrOpen(false);
    setCredPassword('');
    setCredVerification('');
    setCredUsername(row ? str(row.username) : '');
    setCredError('');
    setSavedRecorderId(null);
    hideSecrets();
  }, [open, config, row, mode, defaultCompanyId, hideSecrets]);

  // Load credential metadata (username / has_password) when viewing or editing an existing recorder.
  const recorderId = row?.id != null ? Number(row.id) : null;
  useEffect(() => {
    if (!open || !isRecorder || mode === 'create' || recorderId == null) {
      setCredMeta(null);
      return;
    }
    let alive = true;
    setCredLoading(true);
    setCredMeta(null);
    api<unknown>(`/api/cctv/recorders/${recorderId}/credentials`)
      .then((res) => {
        if (!alive) return;
        const meta = unwrapObject<CredentialMeta>(res);
        setCredMeta(meta);
        if (meta.username) setCredUsername(String(meta.username));
      })
      .catch((e) => {
        if (alive) setCredError(e instanceof Error ? e.message : 'Unable to load device access');
      })
      .finally(() => {
        if (alive) setCredLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, isRecorder, mode, recorderId]);

  // Never leave revealed secrets around after the modal closes.
  useEffect(() => {
    if (!open) hideSecrets();
    return () => {
      if (revealTimer.current != null) window.clearTimeout(revealTimer.current);
    };
  }, [open, hideSecrets]);

  async function reveal() {
    if (recorderId == null) return;
    setRevealBusy(true);
    setCredError('');
    try {
      const res = await api<unknown>(`/api/cctv/recorders/${recorderId}/credentials/reveal`, { method: 'POST' });
      const o = unwrapObject<Record<string, unknown>>(res);
      setRevealed({
        password: o.password != null ? String(o.password) : null,
        verification: o.verification != null ? String(o.verification) : null,
      });
      if (o.username) setCredUsername(String(o.username));
      if (revealTimer.current != null) window.clearTimeout(revealTimer.current);
      revealTimer.current = window.setTimeout(hideSecrets, REVEAL_TIMEOUT_MS);
    } catch (e) {
      setCredError(e instanceof Error ? e.message : 'Unable to reveal credentials');
    } finally {
      setRevealBusy(false);
    }
  }

  const readOnly = mode === 'view';

  const needsRecorders = open && config.fields.some((f) => f.type === 'lookup_recorder');
  const needsNetwork = open && config.fields.some((f) => f.type === 'lookup_network');
  const needsEquipment = open && config.fields.some((f) => f.type === 'lookup_equipment');
  const recorders = useCctvList(EQUIPMENT_ENDPOINT.recorder, NO_PARAMS, needsRecorders);
  const networks = useCctvList(EQUIPMENT_ENDPOINT.network, NO_PARAMS, needsNetwork);
  const eqType = (values.equipment_type || 'recorder') as EquipmentType;
  const equipment = useCctvList(
    EQUIPMENT_ENDPOINT[eqType] ?? EQUIPMENT_ENDPOINT.recorder,
    NO_PARAMS,
    needsEquipment,
  );

  const companyId = values.company_id ? Number(values.company_id) : null;
  const locationChoices = useMemo(
    () => (companyId ? locations.filter((l) => Number(l.company_id) === companyId) : locations),
    [locations, companyId],
  );

  function set(key: string, value: string) {
    setValues((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'company_id') {
        const loc = locations.find((l) => String(l.id) === prev.location_id);
        if (loc && value && String(loc.company_id) !== value) next.location_id = '';
      }
      if (key === 'equipment_type') next.equipment_id = '';
      return next;
    });
  }

  async function save() {
    for (const f of config.fields) {
      if (f.required && !(values[f.key] ?? '').trim()) {
        setError(`${f.label} is required`);
        return;
      }
    }
    setBusy(true);
    setError('');
    try {
      // Main recorder body never contains password / verification.
      const payload = buildPayload(config, values, mode);
      let targetId: number | null = savedRecorderId ?? (row?.id != null ? Number(row.id) : null);
      if (savedRecorderId == null) {
        if (mode === 'create') {
          const res = await api<unknown>(config.path, { method: 'POST', body: JSON.stringify(payload) });
          targetId = recordId(res);
        } else if (row?.id != null) {
          await api(`${config.path}/${row.id}`, { method: 'PUT', body: JSON.stringify(payload) });
        }
      }

      if (isRecorder && canCreds && targetId != null) {
        const username = credUsername.trim();
        const usernameChanged = username !== str(credMeta?.username ?? row?.username);
        const hasSecret = credPassword !== '' || credVerification !== '';
        if (hasSecret || usernameChanged) {
          const body: Record<string, string> = {};
          if (username !== '' || usernameChanged) body.username = username;
          if (credPassword !== '') body.password = credPassword;
          if (credVerification !== '') body.verification = credVerification;
          try {
            await api(`/api/cctv/recorders/${targetId}/credentials`, { method: 'PUT', body: JSON.stringify(body) });
          } catch (e) {
            setSavedRecorderId(targetId);
            setError(
              `Recorder saved, but device access could not be saved: ${e instanceof Error ? e.message : 'unknown error'}`,
            );
            return;
          }
        }
      }
      setCredPassword('');
      setCredVerification('');
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  }

  function renderControl(f: FieldDef) {
    const value = values[f.key] ?? '';
    const disabled = readOnly || (f.createOnly && mode === 'edit') || busy;
    const common = {
      className: 'input',
      disabled,
      value,
      id: `cctv-f-${f.key}`,
    };

    // View mode: show identifiers in full (wrapping) instead of a clipped input.
    if (readOnly && (f.key === 'serial_number' || f.key === 'imei' || f.key === 'mac_address')) {
      return (
        <div className="input cctv-readonly-wrap" id={common.id} title={value}>
          {value || '—'}
        </div>
      );
    }

    switch (f.type) {
      case 'textarea':
        return (
          <textarea
            {...common}
            rows={3}
            placeholder={f.placeholder}
            onChange={(e) => set(f.key, e.target.value)}
          />
        );
      case 'select':
        return (
          <select {...common} onChange={(e) => set(f.key, e.target.value)}>
            {!f.required && !f.options?.some((o) => o.value === value) ? <option value="">—</option> : null}
            {f.required && !value ? <option value="">Select…</option> : null}
            {(f.options ?? []).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        );
      case 'company':
        return (
          <select {...common} onChange={(e) => set(f.key, e.target.value)}>
            <option value="">—</option>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.short_name || c.name}
              </option>
            ))}
          </select>
        );
      case 'location':
        return (
          <select {...common} onChange={(e) => set(f.key, e.target.value)}>
            <option value="">—</option>
            {locationChoices.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        );
      case 'lookup_recorder':
      case 'lookup_network':
      case 'lookup_equipment': {
        const src = f.type === 'lookup_recorder' ? recorders : f.type === 'lookup_network' ? networks : equipment;
        return (
          <select {...common} onChange={(e) => set(f.key, e.target.value)}>
            <option value="">{src.loading ? 'Loading…' : f.required ? 'Select…' : '—'}</option>
            {src.rows.map((r) => (
              <option key={String(r.id)} value={String(r.id)}>
                {lookupLabel(r)}
              </option>
            ))}
          </select>
        );
      }
      case 'date':
        return <input {...common} type="date" onChange={(e) => set(f.key, e.target.value)} />;
      case 'number':
        return (
          <input
            {...common}
            type="number"
            min={0}
            step="any"
            placeholder={f.placeholder}
            onChange={(e) => set(f.key, e.target.value)}
          />
        );
      default:
        return (
          <input
            {...common}
            type="text"
            placeholder={f.placeholder}
            onChange={(e) => set(f.key, e.target.value)}
          />
        );
    }
  }

  const title =
    mode === 'create' ? `Add ${config.singular.toLowerCase()}` : mode === 'edit' ? `Edit ${config.singular.toLowerCase()}` : config.singular;
  const eyebrow = row ? str(row.asset_tag) || str(row.site_name) || undefined : 'CCTV';

  // If the recorder row was saved but credentials failed, closing should still refresh the list.
  function handleClose() {
    if (qrOpen) {
      setQrOpen(false);
      return;
    }
    if (savedRecorderId != null) onSaved();
    else onClose();
  }

  const hasPassword = credMeta?.has_password ?? (row ? row.has_password === true || row.has_credentials === true : false);
  const hasVerification = credMeta?.has_verification ?? false;

  function renderDeviceAccess() {
    if (readOnly) {
      const username = str(credMeta?.username) || str(row?.username);
      return (
        <section className="cctv-access" aria-label="Device access">
          <h4 className="cctv-access-title">Device access</h4>
          {credError ? <p className="error-text">{credError}</p> : null}
          <dl className="cctv-access-grid">
            <div>
              <dt>Username</dt>
              <dd>{credLoading ? 'Loading…' : username || '—'}</dd>
            </div>
            <div>
              <dt>Password</dt>
              <dd>
                {revealed ? (
                  <code className="cctv-secret">{revealed.password || '—'}</code>
                ) : hasPassword ? (
                  <span aria-label="Password hidden">{MASK}</span>
                ) : (
                  '—'
                )}
              </dd>
            </div>
            {hasVerification || revealed ? (
              <div>
                <dt>Verification code</dt>
                <dd>
                  {revealed ? (
                    <code className="cctv-secret">{revealed.verification || '—'}</code>
                  ) : (
                    <span aria-label="Verification hidden">{MASK}</span>
                  )}
                </dd>
              </div>
            ) : null}
          </dl>
          {canCreds && (hasPassword || hasVerification) ? (
            <div className="cctv-access-actions">
              {revealed ? (
                <button type="button" className="btn btn-soft cctv-btn-sm" onClick={hideSecrets}>
                  Hide
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-soft cctv-btn-sm"
                  disabled={revealBusy}
                  onClick={() => void reveal()}
                >
                  {revealBusy ? 'Revealing…' : 'Reveal'}
                </button>
              )}
              {revealed ? (
                <span className="cctv-access-note">Hidden automatically in {REVEAL_TIMEOUT_MS / 1000}s. Access is logged.</span>
              ) : null}
            </div>
          ) : null}
        </section>
      );
    }

    // Edit / create
    if (!canCreds) return null;
    return (
      <section className="cctv-access" aria-label="Device access">
        <h4 className="cctv-access-title">Device access</h4>
        {credError ? <p className="error-text">{credError}</p> : null}
        <div className="asset-form-grid cctv-form-grid">
          <label className="field" htmlFor="cctv-cred-username">
            <span>Login username</span>
            <input
              id="cctv-cred-username"
              className="input"
              type="text"
              autoComplete="off"
              disabled={busy}
              value={credUsername}
              onChange={(e) => setCredUsername(e.target.value)}
            />
          </label>
          <span aria-hidden />
          <label className="field" htmlFor="cctv-cred-password">
            <span>Password</span>
            <input
              id="cctv-cred-password"
              className="input"
              type="password"
              autoComplete="new-password"
              disabled={busy}
              placeholder={hasPassword ? 'Leave blank to keep current' : 'Optional'}
              value={credPassword}
              onChange={(e) => setCredPassword(e.target.value)}
            />
          </label>
          <label className="field" htmlFor="cctv-cred-verification">
            <span>Verification code</span>
            <input
              id="cctv-cred-verification"
              className="input"
              type="password"
              autoComplete="new-password"
              disabled={busy}
              placeholder={hasVerification ? 'Leave blank to keep current' : 'Optional'}
              value={credVerification}
              onChange={(e) => setCredVerification(e.target.value)}
            />
          </label>
        </div>
        <p className="cctv-access-note">Passwords are stored encrypted and are never shown in this form.</p>
      </section>
    );
  }

  return (
    <>
      <Modal
        open={open}
        title={title}
        eyebrow={eyebrow}
        wide
        onClose={handleClose}
        footer={
          readOnly ? (
            <>
              <button type="button" className="btn btn-soft" onClick={onClose}>
                Close
              </button>
              {isRecorder && row?.id != null ? (
                <button type="button" className="btn btn-soft" onClick={() => setQrOpen(true)}>
                  QR code
                </button>
              ) : null}
              {canManage ? (
                <button type="button" className="btn btn-primary" onClick={onEdit}>
                  Edit
                </button>
              ) : null}
            </>
          ) : (
            <>
              <button type="button" className="btn btn-soft" disabled={busy} onClick={handleClose}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>
                {busy ? 'Saving…' : mode === 'create' ? 'Create' : 'Save changes'}
              </button>
            </>
          )
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!readOnly) void save();
          }}
        >
          {error ? <p className="error-text">{error}</p> : null}
          <div className="asset-form-grid cctv-form-grid">
            {config.fields.map((f) => (
              <label key={f.key} className={`field${f.full ? ' span-2' : ''}`} htmlFor={`cctv-f-${f.key}`}>
                <span>
                  {f.label}
                  {f.required && !readOnly ? ' *' : ''}
                </span>
                {renderControl(f)}
              </label>
            ))}
          </div>
          {isRecorder ? renderDeviceAccess() : null}
        </form>
        <style>{`
          .cctv-readonly-wrap {
            white-space: normal;
            overflow-wrap: anywhere;
            word-break: break-all;
            height: auto;
            min-height: 2.1rem;
            font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
            font-size: 0.85rem;
            background: var(--neutral-soft);
          }
          .cctv-access {
            margin-top: 1rem;
            padding-top: 0.85rem;
            border-top: 1px solid var(--border);
          }
          .cctv-access-title {
            margin: 0 0 0.6rem;
            font-size: 0.78rem;
            font-weight: 700;
            letter-spacing: 0.06em;
            text-transform: uppercase;
            color: var(--muted);
          }
          .cctv-access-grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
            gap: 0.65rem 1rem;
            margin: 0;
          }
          .cctv-access-grid dt { font-size: 0.74rem; color: var(--muted); font-weight: 600; margin-bottom: 0.15rem; }
          .cctv-access-grid dd { margin: 0; overflow-wrap: anywhere; word-break: break-all; }
          .cctv-secret {
            font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
            background: var(--neutral-soft);
            border-radius: 6px;
            padding: 0.12rem 0.4rem;
          }
          .cctv-access-actions { display: flex; align-items: center; gap: 0.65rem; margin-top: 0.7rem; }
          .cctv-access-note { margin: 0.5rem 0 0; font-size: 0.76rem; color: var(--muted); }
          .cctv-access-actions .cctv-access-note { margin: 0; }
          .cctv-form-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .cctv-form-grid > .field.span-2 { grid-column: span 2; }
          .cctv-form-grid textarea.input { resize: vertical; min-height: 4.2rem; }
          @media (max-width: 640px) {
            .cctv-form-grid { grid-template-columns: 1fr; }
            .cctv-form-grid > .field.span-2 { grid-column: auto; }
          }
        `}</style>
      </Modal>
      {isRecorder ? (
        <CctvQrModal open={qrOpen} type="recorder" row={row} onClose={() => setQrOpen(false)} />
      ) : null}
    </>
  );
}
