import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import { api, downloadAuthenticated } from '../../services/client';
import { buildQuery, str, unwrapObject } from './cctvUtils';
import { scopeParams, type CctvScope } from './useCctv';

type Props = {
  scope: CctvScope;
  /** Display name of the active company tab (e.g. "ITL"). */
  companyLabel: string;
  canManage: boolean;
};

type ImportRow = Record<string, string>;

type ImportIssue = { row: number; message: string };

type ImportSummary = {
  created: number;
  updated: number;
  skipped: number;
  errors: ImportIssue[];
  warnings: ImportIssue[];
  dry_run?: boolean;
  total?: number;
};

const MAX_ROWS = 2000;
const PREVIEW_ROWS = 20;
const SECRET_COLUMNS = new Set(['password', 'verification']);

/** Header aliases that count as a location / site for client-side validation. */
const LOCATION_KEYS = ['location', 'location_name', 'site_name'];

function normalizeHeader(h: string): string {
  return h
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** Minimal RFC-4180 style parser (quoted fields, escaped quotes, CRLF/LF, custom delimiter). */
function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function detectDelimiter(fileName: string, text: string): string {
  if (/\.tsv$/i.test(fileName)) return '\t';
  const firstLine = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  const tabs = (firstLine.match(/\t/g) ?? []).length;
  const commas = (firstLine.match(/,/g) ?? []).length;
  return tabs > commas ? '\t' : ',';
}

function parseImportFile(fileName: string, text: string): { columns: string[]; rows: ImportRow[] } {
  const grid = parseDelimited(text, detectDelimiter(fileName, text));
  if (!grid.length) return { columns: [], rows: [] };

  // Map headers. A blank header (the unlabeled spreadsheet "2.8MM" column) is kept as additional_specification.
  const used = new Set<string>();
  const headers = grid[0].map((raw) => {
    const n = normalizeHeader(raw);
    if (n) used.add(n);
    return n;
  });
  const blankTarget = used.has('additional_specification') ? null : 'additional_specification';
  let blankClaimed = false;
  const columns = headers.map((h, idx) => {
    if (h) return h;
    if (blankTarget && !blankClaimed) {
      blankClaimed = true;
      return blankTarget;
    }
    return `column_${idx + 1}`;
  });

  const rows: ImportRow[] = [];
  for (const cells of grid.slice(1)) {
    if (cells.every((c) => c.trim() === '')) continue;
    const r: ImportRow = {};
    columns.forEach((c, idx) => {
      const v = (cells[idx] ?? '').trim();
      if (c.startsWith('column_') && v === '') return;
      r[c] = v;
    });
    rows.push(r);
  }
  return { columns: columns.filter((c) => !c.startsWith('column_') || rows.some((r) => r[c])), rows };
}

function hasLocation(r: ImportRow): boolean {
  return LOCATION_KEYS.some((k) => (r[k] ?? '').trim() !== '');
}

function IssueList({ title, items, tone }: { title: string; items: ImportIssue[]; tone: 'danger' | 'warning' }) {
  if (!items.length) return null;
  return (
    <div className={`cctv-import-issues cctv-import-issues--${tone}`}>
      <strong>
        {title} ({items.length})
      </strong>
      <ul>
        {items.slice(0, 100).map((it, i) => (
          <li key={`${it.row}-${i}`}>
            <span className="cctv-import-issue-row">Row {it.row}</span> {it.message}
          </li>
        ))}
      </ul>
      {items.length > 100 ? <p className="cctv-import-hint">Showing first 100 of {items.length}.</p> : null}
    </div>
  );
}

export default function CctvImportTab({ scope, companyLabel, canManage }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [columns, setColumns] = useState<string[]>([]);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [parseError, setParseError] = useState('');
  const [busy, setBusy] = useState<'' | 'template' | 'export' | 'dry' | 'import'>('');
  const [actionError, setActionError] = useState('');
  const [dryRun, setDryRun] = useState<ImportSummary | null>(null);
  const [result, setResult] = useState<ImportSummary | null>(null);

  const invalidRows = useMemo(
    () => rows.map((r, i) => (hasLocation(r) ? 0 : i + 1)).filter(Boolean),
    [rows],
  );
  const previewColumns = useMemo(() => columns.filter((c) => !SECRET_COLUMNS.has(c)), [columns]);
  const hiddenSecretCols = columns.filter((c) => SECRET_COLUMNS.has(c));
  const tooMany = rows.length > MAX_ROWS;
  const canRun = rows.length > 0 && invalidRows.length === 0 && !tooMany && busy === '';

  function resetResults() {
    setDryRun(null);
    setResult(null);
    setActionError('');
  }

  function clearFile() {
    setFileName('');
    setColumns([]);
    setRows([]);
    setParseError('');
    resetResults();
    if (fileRef.current) fileRef.current.value = '';
  }

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    resetResults();
    setParseError('');
    if (!file) return;
    setFileName(file.name);
    try {
      const parsed = parseImportFile(file.name, await file.text());
      if (!parsed.rows.length) {
        setColumns([]);
        setRows([]);
        setParseError('No data rows found. The first line must be the header row.');
        return;
      }
      setColumns(parsed.columns);
      setRows(parsed.rows);
    } catch (err) {
      setColumns([]);
      setRows([]);
      setParseError(err instanceof Error ? err.message : 'Could not read the file');
    }
  }

  async function downloadTemplate() {
    setBusy('template');
    setActionError('');
    try {
      await downloadAuthenticated('/api/cctv/import-template', 'cctv-import-template.csv');
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Template download failed');
    } finally {
      setBusy('');
    }
  }

  async function exportScope() {
    setBusy('export');
    setActionError('');
    try {
      const qs = buildQuery(scopeParams(scope));
      await downloadAuthenticated(`/api/cctv/export${qs}`, `cctv-recorders-${scope.company || 'all'}.csv`);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Export failed');
    } finally {
      setBusy('');
    }
  }

  async function submit(dry: boolean) {
    if (!canRun) return;
    setBusy(dry ? 'dry' : 'import');
    setActionError('');
    try {
      const res = await api<unknown>('/api/cctv/import', {
        method: 'POST',
        body: JSON.stringify({ rows, dry_run: dry }),
      });
      const summary = unwrapObject<ImportSummary>(res);
      const normalized: ImportSummary = {
        ...summary,
        created: Number(summary.created ?? 0),
        updated: Number(summary.updated ?? 0),
        skipped: Number(summary.skipped ?? 0),
        errors: Array.isArray(summary.errors) ? summary.errors : [],
        warnings: Array.isArray(summary.warnings) ? summary.warnings : [],
      };
      if (dry) {
        setDryRun(normalized);
        setResult(null);
      } else {
        setResult(normalized);
        setDryRun(null);
      }
    } catch (e) {
      setActionError(e instanceof Error ? e.message : dry ? 'Dry run failed' : 'Import failed');
    } finally {
      setBusy('');
    }
  }

  const summary = result ?? dryRun;
  const isDry = summary != null && summary === dryRun;
  const confirmable = dryRun != null && dryRun.created + dryRun.updated > 0 && canRun;

  return (
    <div className="card asset-list-card">
      <div className="asset-filter-panel">
        <div className="asset-filter-footer">
          <p className="asset-filter-count">
            Export or import DVR / NVR records. Passwords are <strong>never</strong> exported.
          </p>
          <div className="cctv-import-actions">
            <button
              type="button"
              className="btn btn-soft"
              disabled={busy !== ''}
              onClick={() => void downloadTemplate()}
            >
              {busy === 'template' ? 'Downloading…' : 'Download CSV template'}
            </button>
            <button type="button" className="btn btn-soft" disabled={busy !== ''} onClick={() => void exportScope()}>
              {busy === 'export' ? 'Exporting…' : `Export ${companyLabel} (CSV)`}
            </button>
          </div>
        </div>
      </div>

      <div className="cctv-import-body">
        {actionError ? <p className="error-text">{actionError}</p> : null}

        {canManage ? (
          <section className="cctv-import-section" aria-label="Import recorders">
            <h3 className="cctv-import-title">Import DVR / NVR records</h3>
            <p className="cctv-import-hint">
              Upload a <code>.csv</code> or <code>.tsv</code> file (up to {MAX_ROWS.toLocaleString()} rows). Each row needs a{' '}
              <strong>location</strong> or <strong>site_name</strong>. An unlabeled spreadsheet column (such as{' '}
              <code>2.8MM</code>) is kept in <code>additional_specification</code>. Run a dry run first, then confirm the
              import.
            </p>

            <div className="cctv-import-file">
              <input
                ref={fileRef}
                type="file"
                accept=".csv,.tsv,text/csv,text/tab-separated-values"
                className="input"
                disabled={busy !== ''}
                onChange={(e) => void onFile(e)}
                aria-label="Choose CSV file"
              />
              {fileName ? (
                <button type="button" className="btn btn-soft cctv-btn-sm" disabled={busy !== ''} onClick={clearFile}>
                  Clear
                </button>
              ) : null}
            </div>

            {parseError ? <p className="error-text">{parseError}</p> : null}

            {rows.length > 0 ? (
              <>
                <p className="cctv-import-meta">
                  <strong>{fileName}</strong> · {rows.length.toLocaleString()} row{rows.length === 1 ? '' : 's'} ·{' '}
                  {columns.length} column{columns.length === 1 ? '' : 's'}
                  {hiddenSecretCols.length ? ` · ${hiddenSecretCols.join(' / ')} hidden in preview` : ''}
                </p>
                {tooMany ? (
                  <p className="error-text">Too many rows ({rows.length}). Split the file into batches of {MAX_ROWS}.</p>
                ) : null}
                {invalidRows.length ? (
                  <p className="error-text">
                    {invalidRows.length} row{invalidRows.length === 1 ? ' is' : 's are'} missing a location / site
                    (row {invalidRows.slice(0, 10).join(', ')}
                    {invalidRows.length > 10 ? '…' : ''}). Fix the file and choose it again.
                  </p>
                ) : null}

                <div className="asset-table-scroll cctv-import-preview">
                  <table className="table asset-data-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        {previewColumns.map((c) => (
                          <th key={c}>{c}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.slice(0, PREVIEW_ROWS).map((r, i) => (
                        <tr key={i} className={hasLocation(r) ? undefined : 'cctv-import-row-bad'}>
                          <td>{i + 1}</td>
                          {previewColumns.map((c) => (
                            <td key={c} title={str(r[c])}>
                              {str(r[c]) || '—'}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {rows.length > PREVIEW_ROWS ? (
                  <p className="cctv-import-hint">
                    Showing the first {PREVIEW_ROWS} of {rows.length.toLocaleString()} rows.
                  </p>
                ) : null}

                <div className="cctv-import-actions">
                  <button type="button" className="btn btn-soft" disabled={!canRun} onClick={() => void submit(true)}>
                    {busy === 'dry' ? 'Checking…' : 'Dry run (validate only)'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!confirmable}
                    title={dryRun ? undefined : 'Run a dry run first'}
                    onClick={() => void submit(false)}
                  >
                    {busy === 'import' ? 'Importing…' : 'Confirm import'}
                  </button>
                </div>
              </>
            ) : null}

            {summary ? (
              <div className="cctv-import-summary" role="status">
                <h4 className="cctv-import-title">{isDry ? 'Dry run result (nothing saved yet)' : 'Import complete'}</h4>
                <div className="cctv-import-counts">
                  <span>
                    <strong>{summary.created}</strong> created
                  </span>
                  <span>
                    <strong>{summary.updated}</strong> updated
                  </span>
                  <span>
                    <strong>{summary.skipped}</strong> skipped
                  </span>
                  <span>
                    <strong>{summary.errors.length}</strong> error{summary.errors.length === 1 ? '' : 's'}
                  </span>
                  <span>
                    <strong>{summary.warnings.length}</strong> warning{summary.warnings.length === 1 ? '' : 's'}
                  </span>
                </div>
                <IssueList title="Errors" items={summary.errors} tone="danger" />
                <IssueList title="Warnings" items={summary.warnings} tone="warning" />
                {isDry && summary.errors.length > 0 ? (
                  <p className="cctv-import-hint">Rows with errors will be skipped when you confirm the import.</p>
                ) : null}
                <p className="cctv-import-hint">Row numbers count data rows (the header line is not counted).</p>
              </div>
            ) : null}
          </section>
        ) : (
          <p className="cctv-import-hint">You have view-only access. Importing requires CCTV management permission.</p>
        )}
      </div>

      <style>{`
        .cctv-import-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
        .cctv-import-body { display: grid; gap: 0.8rem; padding: 0.85rem; min-height: 0; overflow: auto; }
        .cctv-import-section { display: grid; gap: 0.7rem; }
        .cctv-import-title { margin: 0; font-size: 0.95rem; color: var(--heading); }
        .cctv-import-hint { margin: 0; font-size: 0.8rem; color: var(--muted); }
        .cctv-import-hint code { font-size: 0.78rem; }
        .cctv-import-meta { margin: 0; font-size: 0.85rem; }
        .cctv-import-file { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; }
        .cctv-import-file .input { max-width: 28rem; }
        .cctv-import-preview { max-height: 22rem; }
        .cctv-import-preview td { max-width: 14rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .cctv-import-row-bad td { background: var(--danger-soft, rgba(220, 38, 38, 0.08)); }
        .cctv-import-summary {
          display: grid;
          gap: 0.6rem;
          border: 1px solid var(--border);
          border-radius: 10px;
          padding: 0.8rem 0.9rem;
          background: var(--bg-elevated, var(--card));
        }
        .cctv-import-counts { display: flex; flex-wrap: wrap; gap: 0.4rem 1.2rem; font-size: 0.88rem; }
        .cctv-import-issues { font-size: 0.82rem; }
        .cctv-import-issues ul { margin: 0.3rem 0 0; padding-left: 1.1rem; max-height: 12rem; overflow: auto; }
        .cctv-import-issues--danger strong { color: var(--danger); }
        .cctv-import-issues--warning strong { color: var(--warning, #b45309); }
        .cctv-import-issue-row { font-weight: 650; margin-right: 0.35rem; }
      `}</style>
    </div>
  );
}
