import { useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState, ErrorState, LoadingSkeleton } from '../components/ui/EmptyState';
import { DataTableShell } from '../components/ui/DataTable';
import { useToast } from '../components/ui/Toast';
import { api, downloadAuthenticated } from '../services/client';

type ColumnDef = { key: string; label: string; default?: boolean };
type StatusDef = { id: string; label: string };
type DatasetDef = {
  id: string;
  label: string;
  hint: string;
  filters: string[];
  statuses: StatusDef[];
  columns: ColumnDef[];
};
type CompanyDef = { id: number; code: string; name: string; short_name?: string };
type LocationDef = { id: number; company_id: number; name: string; company_code: string };
type Catalog = {
  datasets: DatasetDef[];
  companies: CompanyDef[];
  locations: LocationDef[];
};
type Preview = {
  dataset: string;
  title: string;
  columns: { key: string; label: string }[];
  total: number;
  shown: number;
  rows: Record<string, string>[];
};

type Prefs = {
  dataset: string;
  company: string;
  status: string;
  locationId: string;
  currentUser: string;
  q: string;
  fromDate: string;
  toDate: string;
  columns: string[];
};

const PREFS_KEY = 'itams.settings.customReport';

const PRESETS: { id: string; label: string; prefs: Partial<Prefs> }[] = [
  {
    id: 'isp-phones',
    label: 'ISP phones + SIM numbers',
    prefs: {
      dataset: 'mobile_phone',
      company: 'ISP',
      status: 'all',
      columns: ['asset_tag', 'brand', 'model', 'phone_number', 'imei_number', 'status', 'current_user', 'location_name'],
    },
  },
  {
    id: 'isp-sims',
    label: 'ISP SIM cards',
    prefs: {
      dataset: 'sim',
      company: 'ISP',
      status: 'all',
      columns: ['asset_tag', 'phone_number', 'status', 'current_user', 'location_name'],
    },
  },
  {
    id: 'assigned-laptops',
    label: 'Assigned laptops',
    prefs: {
      dataset: 'laptop',
      company: 'ALL',
      status: 'deployed',
      columns: ['asset_tag', 'company', 'brand', 'model', 'status', 'current_user', 'location_name'],
    },
  },
  {
    id: 'invoice-payments',
    label: 'Invoice payments',
    prefs: {
      dataset: 'expenditure',
      company: 'ALL',
      status: 'all',
      columns: ['expense_date', 'invoice_no', 'company', 'supplier_name', 'total_lkr', 'amount_paid_lkr', 'pending_lkr', 'status'],
    },
  },
];

function companyLabel(code: string): string {
  if (code === 'IT') return 'ITL';
  if (code === 'SIM') return 'SIM pool';
  return code;
}

function defaultColumns(dataset: DatasetDef | undefined): string[] {
  if (!dataset) return [];
  return dataset.columns.filter((c) => c.default).map((c) => c.key);
}

function readPrefs(): Partial<Prefs> {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<Prefs>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function queryFrom(prefs: Prefs): string {
  const params = new URLSearchParams();
  params.set('dataset', prefs.dataset);
  if (prefs.company) params.set('company', prefs.company);
  if (prefs.status) params.set('status', prefs.status);
  if (prefs.locationId) params.set('location_id', prefs.locationId);
  if (prefs.currentUser.trim()) params.set('current_user', prefs.currentUser.trim());
  if (prefs.q.trim()) params.set('q', prefs.q.trim());
  if (prefs.fromDate) params.set('from_date', prefs.fromDate);
  if (prefs.toDate) params.set('to_date', prefs.toDate);
  if (prefs.columns.length) params.set('columns', prefs.columns.join(','));
  return params.toString();
}

export default function CustomReportsPanel() {
  const toast = useToast();
  const stored = useMemo(() => readPrefs(), []);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [catalogError, setCatalogError] = useState('');
  const [dataset, setDataset] = useState(stored.dataset || 'mobile_phone');
  const [company, setCompany] = useState(stored.company || 'ALL');
  const [status, setStatus] = useState(stored.status || 'all');
  const [locationId, setLocationId] = useState(stored.locationId || '');
  const [currentUser, setCurrentUser] = useState(stored.currentUser || '');
  const [q, setQ] = useState(stored.q || '');
  const [fromDate, setFromDate] = useState(stored.fromDate || '');
  const [toDate, setToDate] = useState(stored.toDate || '');
  const [columns, setColumns] = useState<string[]>(stored.columns || []);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [running, setRunning] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [runError, setRunError] = useState('');
  const datasetReady = useRef(false);
  const keepPresetColumns = useRef(false);

  const active = catalog?.datasets.find((d) => d.id === dataset);

  useEffect(() => {
    let cancelled = false;
    setLoadingCatalog(true);
    api<{ data: Catalog }>('/api/reports/custom/catalog')
      .then((res) => {
        if (cancelled) return;
        setCatalog(res.data);
        setCatalogError('');
      })
      .catch((e) => {
        if (cancelled) return;
        setCatalogError(e instanceof Error ? e.message : 'Could not load report options');
      })
      .finally(() => {
        if (!cancelled) setLoadingCatalog(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    const allowed = new Set(active.columns.map((c) => c.key));
    if (!datasetReady.current) {
      datasetReady.current = true;
      setColumns((prev) => {
        const kept = prev.filter((key) => allowed.has(key));
        return kept.length ? kept : defaultColumns(active);
      });
    } else if (keepPresetColumns.current) {
      keepPresetColumns.current = false;
    } else {
      setColumns(defaultColumns(active));
      setPreview(null);
    }
    if (!active.statuses.some((s) => s.id === status)) {
      setStatus('all');
    }
  }, [active?.id]);

  const prefs: Prefs = {
    dataset,
    company,
    status,
    locationId,
    currentUser,
    q,
    fromDate,
    toDate,
    columns,
  };

  const locations = useMemo(() => {
    const rows = catalog?.locations ?? [];
    if (!company || company === 'ALL') return rows;
    return rows.filter((l) => l.company_code === company);
  }, [catalog, company]);

  function persist(next: Prefs) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      /* ignore quota / private mode */
    }
  }

  function applyPreset(preset: (typeof PRESETS)[number]) {
    const nextDataset = preset.prefs.dataset || dataset;
    const def = catalog?.datasets.find((d) => d.id === nextDataset);
    if (nextDataset !== dataset) keepPresetColumns.current = true;
    setDataset(nextDataset);
    setCompany(preset.prefs.company || 'ALL');
    setStatus(preset.prefs.status || 'all');
    setLocationId('');
    setCurrentUser('');
    setQ('');
    setFromDate('');
    setToDate('');
    setColumns(preset.prefs.columns || defaultColumns(def));
    setPreview(null);
    setRunError('');
  }

  function toggleColumn(key: string) {
    setColumns((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  async function runPreview() {
    if (!columns.length) {
      toast.error('Select at least one column');
      return;
    }
    setRunning(true);
    setRunError('');
    persist(prefs);
    try {
      const res = await api<{ data: Preview }>(`/api/reports/custom?${queryFrom(prefs)}`);
      setPreview(res.data);
    } catch (e) {
      setPreview(null);
      setRunError(e instanceof Error ? e.message : 'Could not build the report');
    } finally {
      setRunning(false);
    }
  }

  async function exportExcel() {
    if (!columns.length) {
      toast.error('Select at least one column');
      return;
    }
    setExporting(true);
    persist(prefs);
    try {
      await downloadAuthenticated(
        `/api/reports/custom/export?${queryFrom(prefs)}`,
        `itams-${dataset}-${new Date().toISOString().slice(0, 10)}.xls`,
      );
      toast.success('Excel report downloaded');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  }

  if (loadingCatalog) return <LoadingSkeleton rows={6} />;
  if (catalogError) return <ErrorState description={catalogError} onRetry={() => window.location.reload()} />;
  if (!catalog || !active) return <ErrorState description="Report options are unavailable." />;

  const showCompany = catalog.companies.length > 1;
  const showLocation = active.filters.includes('location');
  const showCurrentUser = active.filters.includes('current_user');
  const showDates = active.filters.includes('dates');

  return (
    <div className="custom-report">
      <section className="card custom-report-card">
        <h3>Custom report</h3>
        <p className="custom-report-lead">
          Choose the data, filters, and columns you need, then preview or download Excel.
        </p>

        <div className="custom-report-presets">
          {PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="btn btn-soft"
              onClick={() => applyPreset(preset)}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="form-grid custom-report-filters">
          <label>
            Report type
            <select className="select" value={dataset} onChange={(e) => setDataset(e.target.value)}>
              {catalog.datasets.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
          {showCompany ? (
            <label>
              Company
              <select className="select" value={company} onChange={(e) => { setCompany(e.target.value); setLocationId(''); }}>
                <option value="ALL">All companies</option>
                {catalog.companies.map((c) => (
                  <option key={c.id} value={c.code}>
                    {companyLabel(c.code)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label>
            Status
            <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
              {active.statuses.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          {showLocation ? (
            <label>
              Location
              <select className="select" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
                <option value="">All locations</option>
                {locations.map((l) => (
                  <option key={l.id} value={String(l.id)}>
                    {company === 'ALL' ? `${companyLabel(l.company_code)} · ${l.name}` : l.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {showCurrentUser ? (
            <label>
              Current user
              <input
                className="input"
                value={currentUser}
                onChange={(e) => setCurrentUser(e.target.value)}
                placeholder="Name contains…"
              />
            </label>
          ) : null}
          <label>
            Search
            <input
              className="input"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Tag, number, name…"
            />
          </label>
          {showDates ? (
            <>
              <label>
                From date
                <input className="input" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
              </label>
              <label>
                To date
                <input className="input" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
              </label>
            </>
          ) : null}
        </div>

        <p className="custom-report-hint">{active.hint}</p>

        <div className="custom-report-columns">
          <div className="custom-report-columns-head">
            <strong>Columns</strong>
            <button
              type="button"
              className="btn btn-soft"
              onClick={() => setColumns(defaultColumns(active))}
            >
              Reset columns
            </button>
          </div>
          <div className="custom-report-column-list">
            {active.columns.map((col) => (
              <label key={col.key} className="custom-report-column">
                <input
                  type="checkbox"
                  checked={columns.includes(col.key)}
                  onChange={() => toggleColumn(col.key)}
                />
                {col.label}
              </label>
            ))}
          </div>
        </div>

        <div className="custom-report-actions">
          <button type="button" className="btn btn-primary" disabled={running} onClick={() => void runPreview()}>
            {running ? 'Building…' : 'Preview report'}
          </button>
          <button type="button" className="btn btn-soft" disabled={exporting} onClick={() => void exportExcel()}>
            {exporting ? 'Preparing Excel…' : 'Download Excel'}
          </button>
        </div>
      </section>

      {runError ? <ErrorState description={runError} onRetry={() => void runPreview()} /> : null}

      {preview ? (
        <section className="card custom-report-card">
          <div className="custom-report-preview-head">
            <h3>{preview.title}</h3>
            <span>
              {preview.total} row{preview.total === 1 ? '' : 's'}
              {preview.shown < preview.total ? ` · showing first ${preview.shown}` : ''}
            </span>
          </div>
          {preview.rows.length === 0 ? (
            <EmptyState title="No rows match these filters" description="Change the company, status, or search and preview again." />
          ) : (
            <DataTableShell>
              <table>
                <thead>
                  <tr>
                    {preview.columns.map((c) => (
                      <th key={c.key}>{c.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row, idx) => (
                    <tr key={`${row[preview.columns[0]?.key] ?? 'row'}-${idx}`}>
                      {preview.columns.map((c) => (
                        <td key={c.key}>{row[c.key] || '—'}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableShell>
          )}
        </section>
      ) : null}
    </div>
  );
}
