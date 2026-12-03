import { useMemo, useState } from 'react';
import { ConfirmDialog } from '../../components/ui/Modal';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../components/ui/EmptyState';
import { DataTableShell } from '../../components/ui/DataTable';
import { api } from '../../services/client';
import type { MetaCompany, MetaLocation } from '../../services/metaCache';
import CctvEntityModal, { type EntityModalMode } from './CctvEntityModal';
import type { EntityConfig } from './cctvEntities';
import { humanizeKey, isDecommissioned, str, type CctvRow } from './cctvUtils';
import { scopeParams, useCctvList, useStableParams, type CctvScope } from './useCctv';

type Props = {
  config: EntityConfig;
  scope: CctvScope;
  companies: MetaCompany[];
  locations: MetaLocation[];
  canManage: boolean;
};

function haystack(r: CctvRow): string {
  return Object.entries(r)
    .filter(([, v]) => v != null && typeof v !== 'object')
    .map(([, v]) => String(v))
    .join(' ')
    .toLowerCase();
}

export default function CctvInventoryTab({ config, scope, companies, locations, canManage }: Props) {
  const [q, setQ] = useState('');
  const [locationId, setLocationId] = useState('');
  const [status, setStatus] = useState('');
  const [typeVal, setTypeVal] = useState('');

  const [modal, setModal] = useState<{ mode: EntityModalMode; row: CctvRow | null } | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'decommission' | 'delete'; row: CctvRow } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');

  const statusKey = config.statusKey;
  const typeKey = config.typeFilter?.key;

  const params = useStableParams({
    ...scopeParams(scope),
    location_id: locationId || null,
    status: status || null,
    ...(typeKey && typeVal ? { [typeKey]: typeVal } : {}),
  });
  const { rows, loading, error, reload } = useCctvList(config.path, params);

  const locationChoices = useMemo(
    () => (scope.companyId ? locations.filter((l) => Number(l.company_id) === scope.companyId) : locations),
    [locations, scope.companyId],
  );

  /** Client-side guard so filters still work if the API ignores a param. */
  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (scope.companyId != null && r.company_id != null && Number(r.company_id) !== scope.companyId) return false;
      if (locationId && r.location_id != null && String(r.location_id) !== locationId) return false;
      if (status && statusKey && r[statusKey] != null && str(r[statusKey]) !== status) return false;
      if (typeKey && typeVal && r[typeKey] != null && str(r[typeKey]).toLowerCase() !== typeVal.toLowerCase())
        return false;
      return !term || haystack(r).includes(term);
    });
  }, [rows, q, locationId, status, typeVal, statusKey, typeKey, scope.companyId]);

  async function runConfirm() {
    if (!confirm || confirm.row.id == null) return;
    setBusy(true);
    setActionError('');
    try {
      const url = `${config.path}/${confirm.row.id}`;
      if (confirm.kind === 'delete') {
        await api(url, { method: 'DELETE' });
      } else {
        // Send current editable values + decommission flags so a strict PUT validator still passes.
        const body: Record<string, unknown> = {};
        for (const f of config.fields) {
          if (f.createOnly) continue;
          const v = confirm.row[f.key];
          if (v != null && String(v) !== '') body[f.key] = v;
        }
        body.operational_status = 'decommissioned';
        body.is_active = false;
        await api(url, { method: 'PUT', body: JSON.stringify(body) });
      }
      setConfirm(null);
      await reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Action failed');
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="asset-filter-panel">
        <div className="asset-filter-grid cctv-filter-grid">
          <label className="asset-filter-field">
            <span className="asset-filter-label">Search</span>
            <input
              className="asset-filter-control"
              placeholder={config.searchPlaceholder}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          <label className="asset-filter-field">
            <span className="asset-filter-label">Location</span>
            <select
              className="asset-filter-control"
              value={locationId}
              onChange={(e) => setLocationId(e.target.value)}
            >
              <option value="">All locations</option>
              {locationChoices.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          {config.statusOptions ? (
            <label className="asset-filter-field">
              <span className="asset-filter-label">Status</span>
              <select className="asset-filter-control" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">All statuses</option>
                {config.statusOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {config.typeFilter ? (
            <label className="asset-filter-field">
              <span className="asset-filter-label">{config.typeFilter.label}</span>
              <select className="asset-filter-control" value={typeVal} onChange={(e) => setTypeVal(e.target.value)}>
                <option value="">All</option>
                {config.typeFilter.options.map((o) => (
                  <option key={o} value={o}>
                    {humanizeKey(o)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      </div>

      {actionError ? <p className="error-text">{actionError}</p> : null}

      <DataTableShell
        toolbar={
          <div className="cctv-toolbar">
            <p style={{ margin: 0, color: 'var(--muted)', fontSize: '0.82rem', flex: 1 }}>
              {config.plural} · {filtered.length} row{filtered.length === 1 ? '' : 's'}
            </p>
            {canManage ? (
              <button type="button" className="btn btn-primary" onClick={() => setModal({ mode: 'create', row: null })}>
                + Add {config.singular.toLowerCase()}
              </button>
            ) : null}
          </div>
        }
      >
        {loading ? (
          <div style={{ padding: '0.85rem' }}>
            <LoadingSkeleton rows={6} />
          </div>
        ) : error ? (
          <ErrorState title={`Unable to load ${config.plural.toLowerCase()}`} description={error} onRetry={() => void reload()} />
        ) : filtered.length === 0 ? (
          <EmptyState
            title={`No ${config.plural.toLowerCase()}`}
            description={rows.length ? 'No records match the current filters.' : 'Nothing has been registered yet.'}
            action={
              canManage && rows.length === 0 ? (
                <button type="button" className="btn btn-primary" onClick={() => setModal({ mode: 'create', row: null })}>
                  + Add {config.singular.toLowerCase()}
                </button>
              ) : undefined
            }
          />
        ) : (
          <table className="table">
            <thead>
              <tr>
                {config.columns.map((c) => (
                  <th key={c.key}>{c.label}</th>
                ))}
                <th style={{ width: '1%' }} aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {filtered.map((r, i) => {
                const decom = config.equipmentType ? isDecommissioned(r) : false;
                return (
                  <tr key={String(r.id ?? i)} className={decom ? 'cctv-row-muted' : undefined}>
                    {config.columns.map((c) => (
                      <td key={c.key}>{c.render ? c.render(r) : str(r[c.key]) || '—'}</td>
                    ))}
                    <td>
                      <div className="cctv-actions">
                        <button
                          type="button"
                          className="btn btn-soft cctv-btn-sm"
                          onClick={() => setModal({ mode: 'view', row: r })}
                        >
                          View
                        </button>
                        {canManage ? (
                          <button
                            type="button"
                            className="btn btn-soft cctv-btn-sm"
                            onClick={() => setModal({ mode: 'edit', row: r })}
                          >
                            Edit
                          </button>
                        ) : null}
                        {canManage && config.equipmentType && !decom ? (
                          <button
                            type="button"
                            className="btn btn-danger cctv-btn-sm"
                            onClick={() => setConfirm({ kind: 'decommission', row: r })}
                          >
                            Decommission
                          </button>
                        ) : null}
                        {canManage && config.canDelete ? (
                          <button
                            type="button"
                            className="btn btn-danger cctv-btn-sm"
                            onClick={() => setConfirm({ kind: 'delete', row: r })}
                          >
                            Delete
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </DataTableShell>

      <CctvEntityModal
        open={!!modal}
        mode={modal?.mode ?? 'view'}
        config={config}
        row={modal?.row ?? null}
        companies={companies}
        locations={locations}
        defaultCompanyId={scope.companyId}
        canManage={canManage}
        onClose={() => setModal(null)}
        onEdit={() => setModal((m) => (m ? { ...m, mode: 'edit' } : m))}
        onSaved={() => {
          setModal(null);
          void reload();
        }}
      />

      <ConfirmDialog
        open={!!confirm}
        danger
        busy={busy}
        title={confirm?.kind === 'delete' ? `Delete ${config.singular.toLowerCase()}?` : 'Decommission equipment?'}
        message={
          confirm?.kind === 'delete'
            ? 'This record will be permanently removed.'
            : `${str(confirm?.row.asset_tag) || 'This item'} will be marked as decommissioned and inactive. History is kept.`
        }
        confirmLabel={confirm?.kind === 'delete' ? 'Delete' : 'Decommission'}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void runConfirm()}
      />
    </>
  );
}
