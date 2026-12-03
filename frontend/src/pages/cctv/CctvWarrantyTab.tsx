import { useMemo, useState } from 'react';
import StatusBadge from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../components/ui/EmptyState';
import { DataTableShell } from '../../components/ui/DataTable';
import {
  daysUntil,
  dash,
  EQUIPMENT_TYPE_LABEL,
  fmtDate,
  statusLabel,
  statusTone,
  str,
  type CctvRow,
  type EquipmentType,
} from './cctvUtils';
import { scopeParams, useCctvList, useStableParams, type CctvScope } from './useCctv';

type Filter = 'active' | 'expiring_30' | 'expiring_60' | 'expired';

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'active', label: 'Active' },
  { id: 'expiring_30', label: 'Expiring in 30 days' },
  { id: 'expiring_60', label: 'Expiring in 60 days' },
  { id: 'expired', label: 'Expired' },
];

function typeLabel(r: CctvRow): string {
  const t = str(r.equipment_type ?? r.type).toLowerCase();
  return t in EQUIPMENT_TYPE_LABEL ? EQUIPMENT_TYPE_LABEL[t as EquipmentType] : dash(t);
}

export default function CctvWarrantyTab({ scope }: { scope: CctvScope }) {
  const [filter, setFilter] = useState<Filter>('active');
  const [q, setQ] = useState('');
  const params = useStableParams({ ...scopeParams(scope), filter });
  const { rows, loading, error, reload } = useCctvList('/api/cctv/warranty', params);

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (scope.companyId != null && r.company_id != null && Number(r.company_id) !== scope.companyId) return false;
      if (!term) return true;
      return [r.asset_tag, r.site_name, r.brand, r.model, r.serial_number, r.equipment_type, r.type]
        .map(str)
        .join(' ')
        .toLowerCase()
        .includes(term);
    });
  }, [rows, q, scope.companyId]);

  return (
    <>
      <div className="asset-filter-panel">
        <div className="asset-filter-grid cctv-filter-grid">
          <label className="asset-filter-field">
            <span className="asset-filter-label">Search</span>
            <input
              className="asset-filter-control"
              placeholder="Search tag, site, model, serial…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          <div className="asset-filter-field">
            <span className="asset-filter-label">Warranty</span>
            <div className="tabs-secondary" style={{ margin: 0 }}>
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={`tab-btn${filter === f.id ? ' active' : ''}`}
                  onClick={() => setFilter(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <DataTableShell
        toolbar={
          <p style={{ margin: 0, color: 'var(--muted)', fontSize: '0.82rem' }}>
            Equipment warranty · {filtered.length} item{filtered.length === 1 ? '' : 's'}
          </p>
        }
      >
        {loading ? (
          <div style={{ padding: '0.85rem' }}>
            <LoadingSkeleton rows={6} />
          </div>
        ) : error ? (
          <ErrorState title="Unable to load warranty data" description={error} onRetry={() => void reload()} />
        ) : filtered.length === 0 ? (
          <EmptyState title="No equipment" description="No equipment matches this warranty filter." />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Asset tag</th>
                <th>Type</th>
                <th>Site</th>
                <th>Brand / Model</th>
                <th>S/N</th>
                <th>Warranty expiry</th>
                <th>Warranty</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r, i) => {
                const days = daysUntil(r.warranty_expiry);
                const tone = days == null ? 'neutral' : days < 0 ? 'danger' : days <= 30 ? 'warning' : days <= 60 ? 'info' : 'success';
                const label =
                  days == null ? 'No date' : days < 0 ? `Expired ${Math.abs(days)}d ago` : days === 0 ? 'Expires today' : `${days}d left`;
                return (
                  <tr key={`${str(r.equipment_type ?? r.type)}-${String(r.id ?? i)}`}>
                    <td>
                      <span className="cctv-sn">{dash(r.asset_tag)}</span>
                    </td>
                    <td>{typeLabel(r)}</td>
                    <td>
                      <strong>{dash(r.site_name ?? r.location_name)}</strong>
                    </td>
                    <td>
                      <div>{dash(r.brand)}</div>
                      <div style={{ color: 'var(--muted)', fontSize: '0.8rem' }}>{dash(r.model)}</div>
                    </td>
                    <td>
                      <span className="cctv-sn" title={str(r.serial_number)}>
                        {dash(r.serial_number)}
                      </span>
                    </td>
                    <td>{fmtDate(r.warranty_expiry)}</td>
                    <td>
                      <StatusBadge tone={tone} label={label} />
                    </td>
                    <td>
                      {r.operational_status ? (
                        <StatusBadge tone={statusTone(r.operational_status)} label={statusLabel(r.operational_status)} />
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </DataTableShell>
    </>
  );
}
