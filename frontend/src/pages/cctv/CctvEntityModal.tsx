import { useEffect, useMemo, useState } from 'react';
import { Modal } from '../../components/ui/Modal';
import { api } from '../../services/client';
import type { MetaCompany, MetaLocation } from '../../services/metaCache';
import type { EntityConfig, FieldDef } from './cctvEntities';
import { EQUIPMENT_ENDPOINT, str, type CctvRow, type EquipmentType } from './cctvUtils';
import { useCctvList } from './useCctv';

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

  useEffect(() => {
    if (!open) return;
    setValues(initialValues(config, row, defaultCompanyId));
    setError('');
    setBusy(false);
  }, [open, config, row, mode, defaultCompanyId]);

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
      const payload = buildPayload(config, values, mode);
      if (mode === 'create') {
        await api(config.path, { method: 'POST', body: JSON.stringify(payload) });
      } else if (row?.id != null) {
        await api(`${config.path}/${row.id}`, { method: 'PUT', body: JSON.stringify(payload) });
      }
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

  return (
    <Modal
      open={open}
      title={title}
      eyebrow={eyebrow}
      wide
      onClose={onClose}
      footer={
        readOnly ? (
          <>
            <button type="button" className="btn btn-soft" onClick={onClose}>
              Close
            </button>
            {canManage ? (
              <button type="button" className="btn btn-primary" onClick={onEdit}>
                Edit
              </button>
            ) : null}
          </>
        ) : (
          <>
            <button type="button" className="btn btn-soft" disabled={busy} onClick={onClose}>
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
      </form>
      <style>{`
        .cctv-form-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .cctv-form-grid > .field.span-2 { grid-column: span 2; }
        .cctv-form-grid textarea.input { resize: vertical; min-height: 4.2rem; }
        @media (max-width: 640px) {
          .cctv-form-grid { grid-template-columns: 1fr; }
          .cctv-form-grid > .field.span-2 { grid-column: auto; }
        }
      `}</style>
    </Modal>
  );
}
