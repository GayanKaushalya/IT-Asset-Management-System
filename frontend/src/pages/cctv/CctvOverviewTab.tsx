import { useCallback, useEffect, useMemo, useState } from 'react';
import StatCard, { type StatAccent } from '../../components/ui/StatCard';
import { ErrorState, LoadingSkeleton } from '../../components/ui/EmptyState';
import { DataTableShell } from '../../components/ui/DataTable';
import { api } from '../../services/client';
import type { MetaLocation } from '../../services/metaCache';
import {
  buildQuery,
  dash,
  fmtDate,
  humanizeKey,
  STATUS_OPTIONS,
  unwrapList,
  unwrapObject,
  type CctvRow,
} from './cctvUtils';
import { scopeParams, type CctvScope } from './useCctv';

type Props = {
  scope: CctvScope;
  locations: MetaLocation[];
};

type StatDef = { label: string; keys: string[]; accent: StatAccent; meta?: string };

const STAT_DEFS: StatDef[] = [
  { label: 'Total CCTV equipment', keys: ['total_equipment', 'equipment_total', 'total'], accent: 'primary' },
  { label: 'DVRs', keys: ['total_dvrs', 'dvrs', 'dvr_count'], accent: 'info' },
  { label: 'NVRs', keys: ['total_nvrs', 'nvrs', 'nvr_count'], accent: 'info' },
  { label: 'Recorders', keys: ['total_recorders', 'recorders_total', 'recorders', 'recorder_count'], accent: 'primary' },
  { label: 'Cameras', keys: ['total_cameras', 'cameras_total', 'cameras', 'camera_count'], accent: 'info' },
  {
    label: 'Network devices',
    keys: ['total_network_devices', 'network_devices_total', 'network_devices', 'network_count', 'network'],
    accent: 'security',
  },
  { label: 'Locations', keys: ['total_locations', 'locations_total', 'locations', 'location_count'], accent: 'neutral' },
  { label: 'Working', keys: ['working', 'working_count', 'total_working'], accent: 'success' },
  { label: 'Faulty / not working', keys: ['not_working', 'not_working_count', 'total_not_working', 'faulty'], accent: 'danger' },
  {
    label: 'Under maintenance',
    keys: ['under_maintenance', 'under_maintenance_count', 'in_maintenance'],
    accent: 'warning',
  },
  {
    label: 'Warranty expiring (30d)',
    keys: ['warranty_expiring_30', 'expiring_30', 'expiring_warranty_30', 'warranty_expiring'],
    accent: 'warning',
  },
  { label: 'Warranty expired', keys: ['warranty_expired', 'expired_warranty', 'expired'], accent: 'danger' },
  { label: 'Service contacts', keys: ['total_contacts', 'contacts_total', 'contacts', 'contact_count'], accent: 'primary' },
];

function pickNumber(src: Record<string, unknown>, keys: string[]): number | null {
  for (const k of keys) {
    const v = src[k];
    if (v == null) continue;
    if (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)))) {
      return Number(v);
    }
    if (typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      const n = o.total ?? o.count;
      if (n != null && !Number.isNaN(Number(n))) return Number(n);
    }
  }
  return null;
}

function pickRows(src: Record<string, unknown>, keys: string[]): CctvRow[] {
  for (const k of keys) {
    if (Array.isArray(src[k])) return unwrapList(src[k]);
  }
  return [];
}

function MiniTable({ title, rows, columns }: { title: string; rows: CctvRow[]; columns: string[] }) {
  if (!rows.length) return null;
  const cols = columns.filter((c) => rows.some((r) => r[c] != null));
  const shown = cols.length ? cols : Object.keys(rows[0]).slice(0, 6);
  return (
    <div className="card list-card" style={{ minWidth: 0 }}>
      <div className="list-card-toolbar">
        <strong style={{ fontSize: '0.9rem' }}>{title}</strong>
      </div>
      <div className="asset-table-scroll" style={{ maxHeight: '18rem' }}>
        <table className="table">
          <thead>
            <tr>
              {shown.map((c) => (
                <th key={c}>{humanizeKey(c)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 25).map((r, i) => (
              <tr key={String(r.id ?? i)}>
                {shown.map((c) => (
                  <td key={c}>{/date|expiry/i.test(c) ? fmtDate(r[c]) : dash(r[c])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function CctvOverviewTab({ scope, locations }: Props) {
  const [locationId, setLocationId] = useState('');
  const [status, setStatus] = useState('');
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const locationChoices = useMemo(
    () => (scope.companyId ? locations.filter((l) => Number(l.company_id) === scope.companyId) : locations),
    [locations, scope.companyId],
  );

  const qs = buildQuery({ ...scopeParams(scope), location_id: locationId, status });

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api<unknown>(`/api/cctv/overview${qs}`);
      setData(unwrapObject<Record<string, unknown>>(res));
    } catch (e) {
      setData(null);
      setError(e instanceof Error ? e.message : 'Failed to load overview');
    } finally {
      setLoading(false);
    }
  }, [qs]);

  useEffect(() => {
    void load();
  }, [load]);

  const stats = useMemo(() => {
    if (!data) return {};
    const nested = (data.stats ?? data.totals ?? data.summary ?? data.counts) as Record<string, unknown> | undefined;
    return { ...data, ...(nested && typeof nested === 'object' ? nested : {}) } as Record<string, unknown>;
  }, [data]);

  const cards = STAT_DEFS.map((d) => ({ ...d, value: pickNumber(stats, d.keys) })).filter((d) => d.value != null);
  const byLocation = pickRows(stats, ['by_location', 'locations', 'sites']);
  const expiring = pickRows(stats, ['expiring_warranty', 'warranty_expiring_list', 'expiring_soon']);
  const recentMaint = pickRows(stats, ['recent_maintenance', 'open_maintenance_list', 'maintenance']);

  return (
    <>
      <div className="asset-filter-panel">
        <div className="asset-filter-grid cctv-filter-grid">
          <label className="asset-filter-field">
            <span className="asset-filter-label">Location</span>
            <select className="asset-filter-control" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">All locations</option>
              {locationChoices.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          <label className="asset-filter-field">
            <span className="asset-filter-label">Status</span>
            <select className="asset-filter-control" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              {STATUS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {loading ? (
        <LoadingSkeleton cards={8} rows={4} />
      ) : error ? (
        <ErrorState title="Unable to load CCTV overview" description={error} onRetry={() => void load()} />
      ) : (
        <div style={{ display: 'grid', gap: '0.9rem', minHeight: 0, overflow: 'auto' }}>
          {cards.length ? (
            <div className="stat-grid">
              {cards.map((c) => (
                <StatCard key={c.label} label={c.label} value={(c.value ?? 0).toLocaleString()} accent={c.accent} />
              ))}
            </div>
          ) : (
            <DataTableShell>
              <p style={{ margin: 0, padding: '1rem', color: 'var(--muted)' }}>
                No summary figures were returned for the selected filters.
              </p>
            </DataTableShell>
          )}
          <div className="cctv-overview-grid">
            <MiniTable
              title="By location"
              rows={byLocation}
              columns={['site_name', 'location_name', 'name', 'recorders', 'cameras', 'network_devices', 'total']}
            />
            <MiniTable
              title="Warranty expiring soon"
              rows={expiring}
              columns={['asset_tag', 'equipment_type', 'type', 'site_name', 'warranty_expiry']}
            />
            <MiniTable
              title="Recent maintenance"
              rows={recentMaint}
              columns={['asset_tag', 'equipment_type', 'problem', 'reported_date', 'maintenance_status']}
            />
          </div>
        </div>
      )}
    </>
  );
}
