import { useCallback, useEffect, useMemo, useState } from 'react';
import StatCard, { type StatAccent } from '../../components/ui/StatCard';
import StatusBadge from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../components/ui/EmptyState';
import { api } from '../../services/client';
import type { MetaLocation } from '../../services/metaCache';
import {
  buildQuery,
  dash,
  EQUIPMENT_ENDPOINT,
  EQUIPMENT_TYPE_LABEL,
  fmtDate,
  humanizeKey,
  statusLabel,
  statusTone,
  STATUS_OPTIONS,
  str,
  unwrapList,
  unwrapObject,
  type CctvRow,
  type EquipmentType,
} from './cctvUtils';
import { scopeParams, type CctvScope } from './useCctv';

type Props = {
  scope: CctvScope;
  locations: MetaLocation[];
  /** Jump to a full inventory / warranty / maintenance section with filters. */
  onOpenSection?: (target: OverviewNavigate) => void;
};

export type OverviewNavigate = {
  section: 'recorders' | 'cameras' | 'network' | 'maintenance' | 'warranty';
  typeVal?: string;
  status?: string;
  warrantyFilter?: 'active' | 'expiring_30' | 'expiring_60' | 'expired';
};

type StatKey =
  | 'total_equipment'
  | 'total_dvrs'
  | 'total_nvrs'
  | 'total_cameras'
  | 'total_network'
  | 'total_locations'
  | 'working'
  | 'faulty'
  | 'under_maintenance'
  | 'warranty_expiring'
  | 'total_sim_cameras'
  | 'missing_recording_info'
  | 'low_recording_count'
  | 'total_hdd_tb';

type StatDef = {
  key: StatKey;
  label: string;
  keys: string[];
  accent: StatAccent;
};

const STAT_DEFS: StatDef[] = [
  { key: 'total_equipment', label: 'Total CCTV Equipment', keys: ['total_equipment', 'equipment_total', 'total'], accent: 'primary' },
  { key: 'total_dvrs', label: 'Total DVRs', keys: ['total_dvrs', 'dvrs', 'dvr_count'], accent: 'info' },
  { key: 'total_nvrs', label: 'Total NVRs', keys: ['total_nvrs', 'nvrs', 'nvr_count'], accent: 'info' },
  { key: 'total_cameras', label: 'Total Cameras', keys: ['total_cameras', 'cameras_total', 'cameras', 'camera_count'], accent: 'info' },
  {
    key: 'total_network',
    label: 'Total Network Devices',
    keys: ['total_network_devices', 'network_devices_total', 'network_devices', 'network_count', 'network'],
    accent: 'security',
  },
  { key: 'total_locations', label: 'Total Locations', keys: ['total_locations', 'locations_total', 'locations', 'location_count'], accent: 'neutral' },
  { key: 'working', label: 'Working Equipment', keys: ['working', 'working_count', 'total_working'], accent: 'success' },
  { key: 'faulty', label: 'Faulty Equipment', keys: ['not_working', 'not_working_count', 'total_not_working', 'faulty'], accent: 'danger' },
  {
    key: 'under_maintenance',
    label: 'Under Maintenance',
    keys: ['under_maintenance', 'under_maintenance_count', 'in_maintenance'],
    accent: 'warning',
  },
  {
    key: 'warranty_expiring',
    label: 'Warranty Expiring Soon',
    keys: ['warranty_expiring_30', 'expiring_30', 'expiring_warranty_30', 'warranty_expiring'],
    accent: 'warning',
  },
  { key: 'total_sim_cameras', label: 'SIM Cameras', keys: ['total_sim_cameras', 'sim_cameras', 'sim_camera_count'], accent: 'info' },
  {
    key: 'missing_recording_info',
    label: 'Missing Recording Info',
    keys: ['missing_recording_info', 'recorders_missing_recording', 'missing_recording'],
    accent: 'warning',
  },
  {
    key: 'low_recording_count',
    label: 'Low Recording Duration',
    keys: ['low_recording_count', 'low_recording', 'recorders_low_recording'],
    accent: 'danger',
  },
  {
    key: 'total_hdd_tb',
    label: 'Total HDD Capacity (TB)',
    keys: ['total_hdd_tb', 'hdd_total_tb', 'recorders_with_hdd', 'hdd_recorders'],
    accent: 'neutral',
  },
];

/** Cards that jump straight to the DVR / NVR section instead of opening an inline drill-down. */
const DIRECT_NAV: Partial<Record<StatKey, OverviewNavigate>> = {
  total_sim_cameras: { section: 'recorders', typeVal: 'SIM Camera' },
  missing_recording_info: { section: 'recorders' },
  low_recording_count: { section: 'recorders' },
};

/** Informational only (no records to drill into). */
const STATIC_STATS: StatKey[] = ['total_hdd_tb'];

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

function deviceKind(r: CctvRow): string {
  return str(r.device_type || r.category || r.camera_type || r.equipment_type || r.type).toUpperCase();
}

function matchesRecorderType(r: CctvRow, want: 'DVR' | 'NVR'): boolean {
  const kind = deviceKind(r);
  return kind === want || kind.includes(want);
}

function typeLabel(r: CctvRow): string {
  const eq = str(r.equipment_type).toLowerCase();
  if (eq in EQUIPMENT_TYPE_LABEL) {
    const base = EQUIPMENT_TYPE_LABEL[eq as EquipmentType];
    const detail = str(r.device_type || r.category || r.camera_type);
    return detail ? `${base} · ${detail}` : base;
  }
  return dash(r.device_type || r.category || r.camera_type || r.type);
}

function navigateFor(key: StatKey): OverviewNavigate | null {
  switch (key) {
    case 'total_dvrs':
      return { section: 'recorders', typeVal: 'DVR' };
    case 'total_nvrs':
      return { section: 'recorders', typeVal: 'NVR' };
    case 'total_cameras':
      return { section: 'cameras' };
    case 'total_network':
      return { section: 'network' };
    case 'under_maintenance':
      return { section: 'maintenance', status: 'open' };
    case 'warranty_expiring':
      return { section: 'warranty', warrantyFilter: 'expiring_30' };
    // Combined equipment cards stay on the overview drill-down table.
    default:
      return null;
  }
}

async function fetchList(path: string, params: Record<string, string | number | null>): Promise<CctvRow[]> {
  const res = await api<unknown>(`${path}${buildQuery(params)}`);
  return unwrapList(res);
}

async function loadDrillRows(
  key: StatKey,
  scope: CctvScope,
  locationId: string,
  statusFilter: string,
): Promise<{ title: string; mode: 'equipment' | 'locations' | 'warranty' | 'maintenance'; rows: CctvRow[] }> {
  const base = {
    ...scopeParams(scope),
    location_id: locationId || null,
    status: statusFilter || null,
  };

  if (key === 'total_locations') {
    return { title: 'Locations', mode: 'locations', rows: [] };
  }

  if (key === 'warranty_expiring') {
    const rows = await fetchList('/api/cctv/warranty', { ...base, filter: 'expiring_30', status: null });
    return { title: 'Warranty expiring within 30 days', mode: 'warranty', rows };
  }

  if (key === 'under_maintenance') {
    const rows = await fetchList('/api/cctv/maintenance', {
      ...base,
      status: 'open',
    });
    const openish = rows.filter((r) => {
      const s = str(r.maintenance_status).toLowerCase();
      return !s || s === 'open' || s === 'in_progress';
    });
    return { title: 'Open / in-progress maintenance', mode: 'maintenance', rows: openish.length ? openish : rows };
  }

  const [recorders, cameras, network] = await Promise.all([
    fetchList(EQUIPMENT_ENDPOINT.recorder, base),
    fetchList(EQUIPMENT_ENDPOINT.camera, base),
    fetchList(EQUIPMENT_ENDPOINT.network, base),
  ]);

  const tag = (type: EquipmentType, rows: CctvRow[]): CctvRow[] =>
    rows.map((r) => ({ ...r, equipment_type: r.equipment_type ?? type }));

  let rows = [...tag('recorder', recorders), ...tag('camera', cameras), ...tag('network', network)];
  let title = 'CCTV equipment';

  if (key === 'total_dvrs') {
    rows = tag('recorder', recorders).filter((r) => matchesRecorderType(r, 'DVR') || deviceKind(r) === 'DVR');
    // If category/device_type empty, fall back to all recorders that are not NVR
    if (!rows.length) {
      rows = tag('recorder', recorders).filter((r) => !matchesRecorderType(r, 'NVR') && deviceKind(r) !== 'NVR');
    }
    title = 'DVR records';
  } else if (key === 'total_nvrs') {
    rows = tag('recorder', recorders).filter((r) => matchesRecorderType(r, 'NVR') || deviceKind(r) === 'NVR');
    title = 'NVR records';
  } else if (key === 'total_cameras') {
    rows = tag('camera', cameras);
    title = 'Camera records';
  } else if (key === 'total_network') {
    rows = tag('network', network);
    title = 'Network device records';
  } else if (key === 'working') {
    rows = rows.filter((r) => str(r.operational_status) === 'working');
    title = 'Working equipment';
  } else if (key === 'faulty') {
    rows = rows.filter((r) => str(r.operational_status) === 'not_working');
    title = 'Faulty equipment';
  } else if (key === 'total_sim_cameras') {
    rows = tag('recorder', recorders).filter((r) => deviceKind(r).includes('SIM') || r.is_sim_camera === true);
    title = 'SIM cameras';
  } else if (key === 'missing_recording_info') {
    rows = tag('recorder', recorders).filter((r) => r.recording_duration_days == null && !str(r.recording_duration));
    title = 'Recorders missing recording info';
  } else if (key === 'low_recording_count') {
    rows = tag('recorder', recorders);
    title = 'Recorders (recording duration)';
  } else if (key === 'total_equipment') {
    rows = rows.filter((r) => str(r.operational_status) !== 'decommissioned');
    title = 'All CCTV equipment';
  }

  if (scope.companyId != null) {
    rows = rows.filter((r) => r.company_id == null || Number(r.company_id) === scope.companyId);
  }
  if (locationId) {
    rows = rows.filter((r) => r.location_id == null || String(r.location_id) === locationId);
  }

  return { title, mode: 'equipment', rows };
}

export default function CctvOverviewTab({ scope, locations, onOpenSection }: Props) {
  const [locationId, setLocationId] = useState('');
  const [status, setStatus] = useState('');
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [activeKey, setActiveKey] = useState<StatKey | null>(null);
  const [drillTitle, setDrillTitle] = useState('');
  const [drillMode, setDrillMode] = useState<'equipment' | 'locations' | 'warranty' | 'maintenance'>('equipment');
  const [drillRows, setDrillRows] = useState<CctvRow[]>([]);
  const [drillLoading, setDrillLoading] = useState(false);
  const [drillError, setDrillError] = useState('');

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

  // Clear drill-down when company / filters change so counts stay honest.
  useEffect(() => {
    setActiveKey(null);
    setDrillRows([]);
    setDrillError('');
  }, [scope.company, scope.companyId, locationId, status]);

  const stats = useMemo(() => {
    if (!data) return {};
    const nested = (data.stats ?? data.totals ?? data.summary ?? data.counts) as Record<string, unknown> | undefined;
    return { ...data, ...(nested && typeof nested === 'object' ? nested : {}) } as Record<string, unknown>;
  }, [data]);

  const cards = STAT_DEFS.map((d) => ({ ...d, value: pickNumber(stats, d.keys) })).filter((d) => d.value != null);
  const byLocation = pickRows(stats, ['by_location', 'locations', 'sites']);
  const expiring = pickRows(stats, ['expiring_warranty', 'warranty_expiring_list', 'expiring_soon']);
  const recentMaint = pickRows(stats, ['recent_maintenance', 'open_maintenance_list', 'maintenance']);

  async function openStat(key: StatKey) {
    const next = activeKey === key ? null : key;
    setActiveKey(next);
    setDrillError('');
    if (!next) {
      setDrillRows([]);
      setDrillTitle('');
      return;
    }

    if (next === 'total_locations') {
      setDrillMode('locations');
      setDrillTitle('By location');
      setDrillRows(byLocation);
      setDrillLoading(false);
      return;
    }

    setDrillLoading(true);
    try {
      const result = await loadDrillRows(next, scope, locationId, status);
      setDrillMode(result.mode);
      setDrillTitle(result.title);
      setDrillRows(result.rows);
    } catch (e) {
      setDrillRows([]);
      setDrillError(e instanceof Error ? e.message : 'Failed to load records');
    } finally {
      setDrillLoading(false);
    }
  }

  function openFullList() {
    if (!activeKey || !onOpenSection) return;
    const target = navigateFor(activeKey);
    if (target) {
      if (locationId) {
        /* location stays company-scoped via company tab; inventory tabs have their own location filter */
      }
      onOpenSection({
        ...target,
        status: target.status ?? (status || undefined),
      });
    }
  }

  const showDrill = activeKey != null;

  return (
    <div className="card asset-list-card">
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
        <div className="asset-filter-footer asset-filter-footer--end">
          <p className="asset-filter-count">Click a summary card to list matching records</p>
        </div>
      </div>

      {loading ? (
        <div style={{ padding: '0.85rem' }}>
          <LoadingSkeleton cards={8} rows={4} />
        </div>
      ) : error ? (
        <ErrorState title="Unable to load CCTV overview" description={error} onRetry={() => void load()} />
      ) : (
        <div style={{ display: 'grid', gap: '0.9rem', minHeight: 0, overflow: 'auto', padding: '0.85rem' }}>
          {cards.length ? (
            <div className="stat-grid">
              {cards.map((c) => (
                <StatCard
                  key={c.key}
                  label={c.label}
                  value={(c.value ?? 0).toLocaleString(undefined, { maximumFractionDigits: 1 })}
                  accent={c.accent}
                  active={activeKey === c.key}
                  title={DIRECT_NAV[c.key] && onOpenSection ? `Open ${c.label.toLowerCase()} in DVR / NVR` : undefined}
                  onClick={
                    STATIC_STATS.includes(c.key)
                      ? undefined
                      : () => {
                          const direct = DIRECT_NAV[c.key];
                          if (direct && onOpenSection) {
                            onOpenSection({ ...direct, status: status || undefined });
                          } else {
                            void openStat(c.key);
                          }
                        }
                  }
                />
              ))}
            </div>
          ) : (
            <p style={{ margin: 0, color: 'var(--muted)' }}>No summary figures were returned for the selected filters.</p>
          )}

          {showDrill ? (
            <div className="card list-card" style={{ minWidth: 0 }}>
              <div className="list-card-toolbar" style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: '0.9rem', flex: 1 }}>
                  {drillTitle}
                  {!drillLoading ? ` · ${drillRows.length}` : ''}
                </strong>
                {onOpenSection && activeKey && navigateFor(activeKey) ? (
                  <button type="button" className="btn btn-soft cctv-btn-sm" onClick={openFullList}>
                    Open full list
                  </button>
                ) : null}
                <button type="button" className="btn btn-soft cctv-btn-sm" onClick={() => void openStat(activeKey)}>
                  Close
                </button>
              </div>
              <div className="asset-table-scroll" style={{ maxHeight: '28rem' }}>
                {drillLoading ? (
                  <div style={{ padding: '0.85rem' }}>
                    <LoadingSkeleton rows={6} />
                  </div>
                ) : drillError ? (
                  <ErrorState title="Unable to load records" description={drillError} onRetry={() => activeKey && void openStat(activeKey)} />
                ) : drillMode === 'locations' ? (
                  drillRows.length === 0 ? (
                    <EmptyState title="No locations" description="No location breakdown for the current filters." />
                  ) : (
                    <table className="table asset-data-table">
                      <thead>
                        <tr>
                          <th>Site</th>
                          <th>Location</th>
                          <th>Recorders</th>
                          <th>Cameras</th>
                          <th>Network</th>
                          <th>Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {drillRows.map((r, i) => {
                          const rec = Number(r.recorders ?? 0);
                          const cam = Number(r.cameras ?? 0);
                          const net = Number(r.network ?? r.network_devices ?? 0);
                          return (
                            <tr key={String(r.id ?? `${str(r.site_name)}-${i}`)}>
                              <td>
                                <strong>{dash(r.site_name ?? r.name)}</strong>
                              </td>
                              <td>{dash(r.location_name)}</td>
                              <td>{rec}</td>
                              <td>{cam}</td>
                              <td>{net}</td>
                              <td>{Number(r.total ?? rec + cam + net)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )
                ) : drillMode === 'maintenance' ? (
                  drillRows.length === 0 ? (
                    <EmptyState title="No maintenance records" description="Nothing is currently under maintenance." />
                  ) : (
                    <table className="table asset-data-table">
                      <thead>
                        <tr>
                          <th>Equipment</th>
                          <th>Problem</th>
                          <th>Reported</th>
                          <th>Technician</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {drillRows.map((r, i) => (
                          <tr key={String(r.id ?? i)}>
                            <td>
                              <div>{dash(r.asset_tag)}</div>
                              <div style={{ color: 'var(--muted)', fontSize: '0.8rem' }}>{dash(r.equipment_type)}</div>
                            </td>
                            <td>{dash(r.problem)}</td>
                            <td>{fmtDate(r.reported_date)}</td>
                            <td>{dash(r.assigned_technician || r.service_provider)}</td>
                            <td>
                              <StatusBadge
                                tone={statusTone(r.maintenance_status)}
                                label={statusLabel(r.maintenance_status)}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )
                ) : drillRows.length === 0 ? (
                  <EmptyState title="No records" description="No equipment matches this summary card." />
                ) : (
                  <table className="table asset-data-table">
                    <thead>
                      <tr>
                        <th>Asset tag</th>
                        <th>Type</th>
                        <th>Site</th>
                        <th>Brand / Model</th>
                        <th>S/N</th>
                        <th>IP</th>
                        <th>Warranty</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {drillRows.map((r, i) => (
                        <tr key={`${str(r.equipment_type)}-${String(r.id ?? i)}`}>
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
                          <td>{dash(r.ip_address)}</td>
                          <td>{fmtDate(r.warranty_expiry)}</td>
                          <td>
                            {r.operational_status ? (
                              <StatusBadge tone={statusTone(r.operational_status)} label={statusLabel(r.operational_status)} />
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          ) : (
            <div className="cctv-overview-grid">
              {byLocation.length ? (
                <div className="card list-card" style={{ minWidth: 0 }}>
                  <div className="list-card-toolbar">
                    <strong style={{ fontSize: '0.9rem' }}>By location</strong>
                  </div>
                  <div className="asset-table-scroll" style={{ maxHeight: '18rem' }}>
                    <table className="table">
                      <thead>
                        <tr>
                          {['site_name', 'location_name', 'recorders', 'cameras', 'network']
                            .filter((c) => byLocation.some((r) => r[c] != null))
                            .map((c) => (
                              <th key={c}>{humanizeKey(c)}</th>
                            ))}
                        </tr>
                      </thead>
                      <tbody>
                        {byLocation.slice(0, 25).map((r, i) => (
                          <tr key={String(r.id ?? i)}>
                            {['site_name', 'location_name', 'recorders', 'cameras', 'network']
                              .filter((c) => byLocation.some((row) => row[c] != null))
                              .map((c) => (
                                <td key={c}>{dash(r[c])}</td>
                              ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}
              {expiring.length ? (
                <div className="card list-card" style={{ minWidth: 0 }}>
                  <div className="list-card-toolbar">
                    <strong style={{ fontSize: '0.9rem' }}>Warranty expiring soon</strong>
                  </div>
                  <div className="asset-table-scroll" style={{ maxHeight: '18rem' }}>
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Asset tag</th>
                          <th>Type</th>
                          <th>Site</th>
                          <th>Warranty</th>
                        </tr>
                      </thead>
                      <tbody>
                        {expiring.slice(0, 25).map((r, i) => (
                          <tr key={String(r.id ?? i)}>
                            <td>{dash(r.asset_tag)}</td>
                            <td>{dash(r.equipment_type ?? r.type)}</td>
                            <td>{dash(r.site_name)}</td>
                            <td>{fmtDate(r.warranty_expiry)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}
              {recentMaint.length ? (
                <div className="card list-card" style={{ minWidth: 0 }}>
                  <div className="list-card-toolbar">
                    <strong style={{ fontSize: '0.9rem' }}>Recent maintenance</strong>
                  </div>
                  <div className="asset-table-scroll" style={{ maxHeight: '18rem' }}>
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Asset tag</th>
                          <th>Problem</th>
                          <th>Reported</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recentMaint.slice(0, 25).map((r, i) => (
                          <tr key={String(r.id ?? i)}>
                            <td>{dash(r.asset_tag)}</td>
                            <td>{dash(r.problem)}</td>
                            <td>{fmtDate(r.reported_date)}</td>
                            <td>{dash(r.maintenance_status)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
