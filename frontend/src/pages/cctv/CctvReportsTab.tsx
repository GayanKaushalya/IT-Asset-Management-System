import { useMemo, useState } from 'react';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../components/ui/EmptyState';
import { api } from '../../services/client';
import {
  buildQuery,
  downloadTextFile,
  fmtDate,
  humanizeKey,
  reportColumns,
  rowsToCsv,
  str,
  unwrapList,
  type CctvRow,
} from './cctvUtils';
import { scopeParams, type CctvScope } from './useCctv';

/** Report names from the CCTV module design. */
const REPORTS: { id: string; label: string; hint: string }[] = [
  { id: 'inventory', label: 'Company inventory', hint: 'Company-wise CCTV inventory' },
  { id: 'branch', label: 'Branch inventory', hint: 'Branch-wise CCTV inventory' },
  { id: 'recorders', label: 'DVR / NVR register', hint: 'DVR / NVR register' },
  { id: 'cameras', label: 'Camera register', hint: 'Camera register' },
  { id: 'network', label: 'Network device register', hint: 'Network device register' },
  { id: 'status', label: 'Equipment status', hint: 'Equipment status report' },
  { id: 'maintenance', label: 'Maintenance history', hint: 'Maintenance history' },
  { id: 'warranty', label: 'Warranty report', hint: 'Warranty report' },
  { id: 'contacts', label: 'Service contact directory', hint: 'Service contact directory' },
];

const PREVIEW_LIMIT = 200;

export default function CctvReportsTab({ scope }: { scope: CctvScope }) {
  const [type, setType] = useState('inventory');
  const [rows, setRows] = useState<CctvRow[] | null>(null);
  const [loadedType, setLoadedType] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const columns = useMemo(() => (rows ? reportColumns(rows) : []), [rows]);
  const active = REPORTS.find((r) => r.id === type);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const endpoint = type === 'branch' ? 'inventory' : type;
      const res = await api<unknown>(`/api/cctv/reports/${endpoint}${buildQuery(scopeParams(scope))}`);
      setRows(unwrapList(res));
      setLoadedType(type);
    } catch (e) {
      setRows(null);
      setError(e instanceof Error ? e.message : 'Failed to load report');
    } finally {
      setLoading(false);
    }
  }

  function downloadCsv() {
    if (!rows) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const company = scope.company ? `-${scope.company}` : '';
    downloadTextFile(`cctv-${loadedType}${company}-${stamp}.csv`, rowsToCsv(rows, columns));
  }

  return (
    <div className="card asset-list-card">
      <div className="asset-filter-panel">
        <div className="asset-filter-grid cctv-filter-grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) auto' }}>
          <div className="asset-filter-field">
            <span className="asset-filter-label">Report</span>
            <div className="tabs-secondary" style={{ margin: 0 }}>
              {REPORTS.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={`tab-btn${type === r.id ? ' active' : ''}`}
                  title={r.hint}
                  onClick={() => setType(r.id)}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>
          <div className="asset-filter-field" style={{ justifyContent: 'flex-end' }}>
            <span className="asset-filter-label">&nbsp;</span>
            <div className="cctv-actions">
              <button type="button" className="btn btn-primary" disabled={loading} onClick={() => void load()}>
                {loading ? 'Loading…' : 'Load report'}
              </button>
              <button
                type="button"
                className="btn btn-soft"
                disabled={!rows || rows.length === 0}
                onClick={downloadCsv}
              >
                Download CSV
              </button>
            </div>
          </div>
        </div>
        <div className="asset-filter-footer asset-filter-footer--end">
          <p className="asset-filter-count">
            {rows
              ? (
                  <>
                    <strong>{rows.length}</strong> rows
                    {rows.length > PREVIEW_LIMIT ? ` (preview first ${PREVIEW_LIMIT}; CSV has all)` : ''}
                  </>
                )
              : (
                  active?.hint ?? 'Choose a report and press Load report'
                )}
          </p>
        </div>
      </div>

      <div className="asset-table-scroll">
        {loading ? (
          <div style={{ padding: '0.85rem' }}>
            <LoadingSkeleton rows={6} />
          </div>
        ) : error ? (
          <ErrorState title="Unable to load report" description={error} onRetry={() => void load()} />
        ) : rows == null ? (
          <EmptyState title="No report loaded" description="Select a report type and press “Load report”." />
        ) : rows.length === 0 ? (
          <EmptyState title="Report is empty" description="No rows were returned for the selected company." />
        ) : (
          <table className="table asset-data-table">
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c}>{humanizeKey(c)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, PREVIEW_LIMIT).map((r, i) => (
                <tr key={String(r.id ?? i)}>
                  {columns.map((c) => {
                    const v = r[c];
                    const text =
                      v == null || str(v) === ''
                        ? '—'
                        : typeof v === 'object'
                          ? JSON.stringify(v)
                          : /(_date|_expiry|_at)$/.test(c)
                            ? fmtDate(v)
                            : String(v);
                    return <td key={c}>{text}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
