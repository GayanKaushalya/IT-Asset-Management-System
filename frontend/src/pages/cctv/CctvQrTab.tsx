import { useMemo, useState } from 'react';
import StatusBadge from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../components/ui/EmptyState';
import { DataTableShell } from '../../components/ui/DataTable';
import CctvQrModal from './CctvQrModal';
import {
  dash,
  EQUIPMENT_ENDPOINT,
  EQUIPMENT_TYPE_LABEL,
  isDecommissioned,
  statusLabel,
  statusTone,
  str,
  type CctvRow,
  type EquipmentType,
} from './cctvUtils';
import { scopeParams, useCctvList, useStableParams, type CctvScope } from './useCctv';

type Item = { type: EquipmentType; row: CctvRow };

const TYPES: EquipmentType[] = ['recorder', 'camera', 'network'];

export default function CctvQrTab({ scope }: { scope: CctvScope }) {
  const [q, setQ] = useState('');
  const [typeFilter, setTypeFilter] = useState<EquipmentType | ''>('');
  const [selected, setSelected] = useState<Item | null>(null);

  const params = useStableParams({ ...scopeParams(scope) });
  const recorders = useCctvList(EQUIPMENT_ENDPOINT.recorder, params);
  const cameras = useCctvList(EQUIPMENT_ENDPOINT.camera, params);
  const network = useCctvList(EQUIPMENT_ENDPOINT.network, params);

  const loading = recorders.loading || cameras.loading || network.loading;
  const error = recorders.error || cameras.error || network.error;

  const items = useMemo<Item[]>(() => {
    const all: Item[] = [
      ...recorders.rows.map((row) => ({ type: 'recorder' as const, row })),
      ...cameras.rows.map((row) => ({ type: 'camera' as const, row })),
      ...network.rows.map((row) => ({ type: 'network' as const, row })),
    ];
    const term = q.trim().toLowerCase();
    return all.filter(({ type, row }) => {
      if (typeFilter && type !== typeFilter) return false;
      if (scope.companyId != null && row.company_id != null && Number(row.company_id) !== scope.companyId) return false;
      if (!term) return true;
      return [row.asset_tag, row.site_name, row.brand, row.model, row.serial_number, row.ip_address]
        .map(str)
        .join(' ')
        .toLowerCase()
        .includes(term);
    });
  }, [recorders.rows, cameras.rows, network.rows, q, typeFilter, scope.companyId]);

  function reloadAll() {
    void recorders.reload();
    void cameras.reload();
    void network.reload();
  }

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
            <span className="asset-filter-label">Equipment</span>
            <div className="tabs-secondary" style={{ margin: 0 }}>
              <button type="button" className={`tab-btn${typeFilter === '' ? ' active' : ''}`} onClick={() => setTypeFilter('')}>
                All
              </button>
              {TYPES.map((t) => (
                <button
                  key={t}
                  type="button"
                  className={`tab-btn${typeFilter === t ? ' active' : ''}`}
                  onClick={() => setTypeFilter(t)}
                >
                  {EQUIPMENT_TYPE_LABEL[t]}s
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <DataTableShell
        toolbar={
          <p style={{ margin: 0, color: 'var(--muted)', fontSize: '0.82rem' }}>
            Generate printable QR labels · {items.length} item{items.length === 1 ? '' : 's'}
          </p>
        }
      >
        {loading ? (
          <div style={{ padding: '0.85rem' }}>
            <LoadingSkeleton rows={6} />
          </div>
        ) : error ? (
          <ErrorState title="Unable to load equipment" description={error} onRetry={reloadAll} />
        ) : items.length === 0 ? (
          <EmptyState title="No equipment" description="No equipment matches the current filters." />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Asset tag</th>
                <th>Type</th>
                <th>Site</th>
                <th>Brand / Model</th>
                <th>S/N</th>
                <th>Status</th>
                <th style={{ width: '1%' }} aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {items.map(({ type, row }) => (
                <tr key={`${type}-${String(row.id)}`} className={isDecommissioned(row) ? 'cctv-row-muted' : undefined}>
                  <td>
                    <span className="cctv-sn">{dash(row.asset_tag)}</span>
                  </td>
                  <td>{EQUIPMENT_TYPE_LABEL[type]}</td>
                  <td>
                    <strong>{dash(row.site_name ?? row.location_name)}</strong>
                  </td>
                  <td>
                    <div>{dash(row.brand)}</div>
                    <div style={{ color: 'var(--muted)', fontSize: '0.8rem' }}>{dash(row.model)}</div>
                  </td>
                  <td>
                    <span className="cctv-sn" title={str(row.serial_number)}>
                      {dash(row.serial_number)}
                    </span>
                  </td>
                  <td>
                    <StatusBadge tone={statusTone(row.operational_status)} label={statusLabel(row.operational_status)} />
                  </td>
                  <td>
                    <button type="button" className="btn btn-soft cctv-btn-sm" onClick={() => setSelected({ type, row })}>
                      QR code
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </DataTableShell>

      <CctvQrModal
        open={!!selected}
        type={selected?.type ?? null}
        row={selected?.row ?? null}
        onClose={() => setSelected(null)}
      />
    </>
  );
}
