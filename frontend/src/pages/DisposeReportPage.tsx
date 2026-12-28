import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import ActionsMenu from '../components/ActionsMenu';
import PageHeader, { LiveRepositoryBadge } from '../components/ui/PageHeader';
import { EmptyState, ErrorState, LoadingSkeleton } from '../components/ui/EmptyState';
import { Modal } from '../components/ui/Modal';
import PaginationBar from '../components/ui/PaginationBar';
import { useAuth } from '../auth/AuthContext';
import { canManageAssets } from '../auth/permissions';
import { api } from '../services/client';
import { getOrgMeta, type MetaCompany, type MetaLocation } from '../services/metaCache';

type CompanyTab = 'IT' | 'IMS' | 'ISP' | 'FOTON' | '';

type DisposalRow = {
  id: number;
  company_id?: number | null;
  company_code?: string | null;
  company_name?: string | null;
  location_name?: string | null;
  asset_category: string;
  asset_id?: number | null;
  asset_tag?: string | null;
  brand?: string | null;
  model?: string | null;
  serial_number?: string | null;
  previous_holder?: string | null;
  dispose_reason?: string | null;
  dispose_notes?: string | null;
  disposed_on?: string | null;
  is_replacement?: boolean;
  replaced_by_asset_tag?: string | null;
  old_specs?: Record<string, unknown> | null;
  new_specs?: Record<string, unknown> | null;
  created_by_name?: string | null;
};

type FormState = {
  asset_category: string;
  asset_id: string;
  asset_tag: string;
  company_id: string;
  location_id: string;
  brand: string;
  model: string;
  serial_number: string;
  previous_holder: string;
  dispose_reason: string;
  dispose_notes: string;
  disposed_on: string;
  is_replacement: boolean;
  replaced_by_asset_tag: string;
};

const COMPANY_TABS: { id: CompanyTab; label: string }[] = [
  { id: '', label: 'All' },
  { id: 'IT', label: 'ITL' },
  { id: 'IMS', label: 'IMS' },
  { id: 'ISP', label: 'ISP' },
  { id: 'FOTON', label: 'Foton' },
];

const CATEGORIES = [
  { id: '', label: 'All types' },
  { id: 'laptop', label: 'Laptop' },
  { id: 'mobile_phone', label: 'Mobile phone' },
  { id: 'pc', label: 'PC' },
  { id: 'other', label: 'Other' },
  { id: 'printer', label: 'Printer' },
];

const REASONS = [
  { id: '', label: 'All reasons' },
  { id: 'disposed', label: 'Disposed' },
  { id: 'hardware_replaced', label: 'PC replaced (higher specs)' },
  { id: 'replaced', label: 'Replaced' },
  { id: 'scrap', label: 'Scrap' },
  { id: 'upgrade', label: 'Upgrade' },
  { id: 'other', label: 'Other' },
];

const emptyForm = (): FormState => ({
  asset_category: 'pc',
  asset_id: '',
  asset_tag: '',
  company_id: '',
  location_id: '',
  brand: '',
  model: '',
  serial_number: '',
  previous_holder: '',
  dispose_reason: 'disposed',
  dispose_notes: '',
  disposed_on: new Date().toISOString().slice(0, 10),
  is_replacement: false,
  replaced_by_asset_tag: '',
});

function dash(v: unknown): string {
  if (v == null || String(v).trim() === '') return '—';
  return String(v);
}

function catLabel(c: string): string {
  if (c === 'mobile_phone') return 'Mobile phone';
  if (c === 'laptop') return 'Laptop';
  if (c === 'pc') return 'PC';
  if (c === 'other') return 'Other';
  if (c === 'printer') return 'Printer';
  return c.replace(/_/g, ' ');
}

function reasonTypeLabel(r: string | null | undefined, isReplacement?: boolean): string {
  if (r === 'hardware_replaced') return 'PC replaced';
  if (r === 'replaced' || isReplacement) return 'Replaced';
  if (r === 'scrap') return 'Scrap';
  if (r === 'upgrade') return 'Upgrade';
  if (r === 'disposed') return 'Disposed';
  return r ? r.replace(/_/g, ' ') : 'Disposed';
}

/** Prefer free-text why (notes / replace reason); omit when it only repeats the type label. */
function reasonDetail(row: {
  dispose_reason?: string | null;
  dispose_notes?: string | null;
  is_replacement?: boolean;
}): string {
  const notes = String(row.dispose_notes ?? '').trim();
  if (!notes) return '';
  const type = reasonTypeLabel(row.dispose_reason, row.is_replacement).toLowerCase();
  if (notes.toLowerCase() === type || notes.toLowerCase() === String(row.dispose_reason ?? '').toLowerCase()) {
    return '';
  }
  return notes;
}

function assetPath(category: string): string {
  if (category === 'mobile_phone') return '/assets/mobile-phones';
  if (category === 'laptop') return '/assets/laptop';
  if (category === 'pc') return '/assets/all';
  if (category === 'other' || category === 'printer') return '/assets/others';
  return '/assets/all';
}

function specsLine(specs: Record<string, unknown> | null | undefined): string {
  if (!specs || typeof specs !== 'object') return '';
  const bits = [
    specs.brand,
    specs.model,
    specs.cpu,
    specs.ram_gb != null ? `${specs.ram_gb}GB RAM` : null,
    specs.ssd_gb != null ? `${specs.ssd_gb}GB SSD` : null,
    specs.hdd_gb != null ? `${specs.hdd_gb}GB HDD` : null,
    specs.serial_number ? `SN ${specs.serial_number}` : null,
  ]
    .map((x) => (x == null || String(x).trim() === '' ? '' : String(x)))
    .filter(Boolean);
  return bits.join(' · ');
}

export default function DisposeReportPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const canEdit = canManageAssets(user);

  const [companyTab, setCompanyTab] = useState<CompanyTab>('');
  const [category, setCategory] = useState('');
  const [reason, setReason] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [perPage] = useState(20);

  const [rows, setRows] = useState<DisposalRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [companies, setCompanies] = useState<MetaCompany[]>([]);
  const [locations, setLocations] = useState<MetaLocation[]>([]);

  const [modal, setModal] = useState<'create' | 'edit' | null>(null);
  const [editing, setEditing] = useState<DisposalRow | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<DisposalRow | null>(null);
  const [restoreOnDelete, setRestoreOnDelete] = useState(false);

  useEffect(() => {
    void getOrgMeta()
      .then((m) => {
        setCompanies(m.companies);
        setLocations(m.locations);
      })
      .catch(() => undefined);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (companyTab) params.set('company', companyTab);
      if (category) params.set('category', category);
      if (reason) params.set('reason', reason);
      if (q.trim()) params.set('q', q.trim());
      params.set('page', String(page));
      params.set('per_page', String(perPage));
      const res = await api<{ data?: DisposalRow[]; meta?: { total?: number } }>(
        `/api/reports/disposals?${params.toString()}`,
      );
      setRows(Array.isArray(res.data) ? res.data : []);
      setTotal(Number(res.meta?.total ?? 0));
    } catch (e) {
      setRows([]);
      setTotal(0);
      setError(e instanceof Error ? e.message : 'Failed to load dispose report');
    } finally {
      setLoading(false);
    }
  }, [companyTab, category, reason, q, page, perPage]);

  useEffect(() => {
    void load();
  }, [load]);

  const pages = Math.max(1, Math.ceil(total / perPage));
  const companyLocations = useMemo(() => {
    const cid = form.company_id ? Number(form.company_id) : null;
    if (!cid) return locations;
    return locations.filter((l) => Number(l.company_id) === cid);
  }, [locations, form.company_id]);

  function openCreate() {
    const match = companies.find((c) => {
      const code = String(c.code ?? '').toUpperCase();
      return companyTab ? code === companyTab || (companyTab === 'IT' && code === 'ITL') : false;
    });
    setForm({
      ...emptyForm(),
      company_id: match ? String(match.id) : '',
      asset_category: category || 'pc',
      dispose_reason: reason === 'hardware_replaced' ? 'hardware_replaced' : 'disposed',
      is_replacement: reason === 'hardware_replaced',
    });
    setEditing(null);
    setFormError('');
    setModal('create');
  }

  function openEdit(row: DisposalRow) {
    setEditing(row);
    setForm({
      asset_category: row.asset_category || 'pc',
      asset_id: row.asset_id != null ? String(row.asset_id) : '',
      asset_tag: row.asset_tag ?? '',
      company_id: row.company_id != null ? String(row.company_id) : '',
      location_id: '',
      brand: row.brand ?? '',
      model: row.model ?? '',
      serial_number: row.serial_number ?? '',
      previous_holder: row.previous_holder ?? '',
      dispose_reason: row.dispose_reason ?? 'disposed',
      dispose_notes: row.dispose_notes ?? '',
      disposed_on: (row.disposed_on ?? '').slice(0, 10),
      is_replacement: !!row.is_replacement,
      replaced_by_asset_tag: row.replaced_by_asset_tag ?? '',
    });
    setFormError('');
    setModal('edit');
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!canEdit) return;
    setBusy(true);
    setFormError('');
    try {
      const body: Record<string, unknown> = {
        asset_category: form.asset_category,
        asset_tag: form.asset_tag.trim() || null,
        brand: form.brand.trim() || null,
        model: form.model.trim() || null,
        serial_number: form.serial_number.trim() || null,
        previous_holder: form.previous_holder.trim() || null,
        dispose_reason: form.dispose_reason || 'disposed',
        dispose_notes: form.dispose_notes.trim() || null,
        disposed_on: form.disposed_on || null,
        is_replacement: form.is_replacement || form.dispose_reason === 'hardware_replaced',
        replaced_by_asset_tag: form.replaced_by_asset_tag.trim() || null,
      };
      if (modal === 'create') {
        if (form.asset_id.trim()) body.asset_id = Number(form.asset_id);
        if (form.company_id) body.company_id = Number(form.company_id);
        if (form.location_id) body.location_id = Number(form.location_id);
        await api('/api/reports/disposals', { method: 'POST', body: JSON.stringify(body) });
      } else if (editing) {
        await api(`/api/reports/disposals/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        });
      }
      setModal(null);
      setEditing(null);
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  }

  async function runDelete() {
    if (!confirmDelete) return;
    setBusy(true);
    try {
      const qs = restoreOnDelete ? '?restore_asset=1' : '';
      await api(`/api/reports/disposals/${confirmDelete.id}${qs}`, { method: 'DELETE' });
      setConfirmDelete(null);
      setRestoreOnDelete(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
      setConfirmDelete(null);
    } finally {
      setBusy(false);
    }
  }

  function openAsset(row: DisposalRow) {
    if (!row.asset_id || !row.asset_category) return;
    const path = assetPath(row.asset_category);
    navigate(`${path}?highlight=${row.asset_id}`);
  }

  return (
    <main className="page page--fill">
      <PageHeader
        eyebrow="Reports"
        title="Dispose Asset Report"
        badge={<LiveRepositoryBadge />}
        subtitle="Disposed assets, PC replacements, and kit parts (monitor, SSD, keyboard…). Manual rows can be edited or deleted."
        actions={
          canEdit ? (
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              + Add disposal
            </button>
          ) : undefined
        }
      />

      <div className="tabs-secondary company-tabs-row">
        {COMPANY_TABS.map((tab) => (
          <button
            key={tab.id || 'all'}
            type="button"
            className={`tab-btn${companyTab === tab.id ? ' active' : ''}`}
            onClick={() => {
              setCompanyTab(tab.id);
              setPage(1);
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="card asset-list-card">
        <div className="asset-filter-panel">
          <div
            className="asset-filter-grid"
            style={{ gridTemplateColumns: 'minmax(12rem, 1.4fr) repeat(2, minmax(9rem, 1fr))' }}
          >
            <label className="asset-filter-field">
              <span className="asset-filter-label">Search</span>
              <input
                className="asset-filter-control"
                placeholder="Tag, serial, brand, holder…"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setPage(1);
                }}
              />
            </label>
            <label className="asset-filter-field">
              <span className="asset-filter-label">Type</span>
              <select
                className="asset-filter-control"
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value);
                  setPage(1);
                }}
              >
                {CATEGORIES.map((c) => (
                  <option key={c.id || 'all'} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="asset-filter-field">
              <span className="asset-filter-label">Reason</span>
              <select
                className="asset-filter-control"
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  setPage(1);
                }}
              >
                {REASONS.map((r) => (
                  <option key={r.id || 'all'} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="asset-filter-footer asset-filter-footer--end">
            <p className="asset-filter-count">
              <strong>{total}</strong> record{total === 1 ? '' : 's'}
            </p>
          </div>
        </div>

        {error ? <p className="error-text">{error}</p> : null}

        <div className="asset-table-scroll">
          {loading ? (
            <div style={{ padding: '0.85rem' }}>
              <LoadingSkeleton rows={8} />
            </div>
          ) : error && rows.length === 0 ? (
            <ErrorState title="Unable to load dispose report" description={error} onRetry={() => void load()} />
          ) : rows.length === 0 ? (
            <EmptyState
              title="No disposal records"
              description="Assets marked Disposed and PC hardware replacements will appear here."
              action={
                canEdit ? (
                  <button type="button" className="btn btn-primary" onClick={openCreate}>
                    + Add disposal
                  </button>
                ) : undefined
              }
            />
          ) : (
            <table className="table asset-data-table">
              <thead>
                <tr>
                  <th>Disposed on</th>
                  <th>Asset</th>
                  <th>Type</th>
                  <th>Company</th>
                  <th>Brand / Model</th>
                  <th>S/N</th>
                  <th>Previous holder</th>
                  <th>Reason</th>
                  <th>Old specs</th>
                  <th className="col-actions" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const oldLine = specsLine(r.old_specs ?? undefined);
                  const detail = reasonDetail(r);
                  const typeLabel = reasonTypeLabel(r.dispose_reason, r.is_replacement);
                  const brandModel = [r.brand, r.model]
                    .map((x) => String(x ?? '').trim())
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <tr key={r.id}>
                      <td>
                        <span className="cell-oneline">{dash(r.disposed_on)}</span>
                      </td>
                      <td>
                        <strong className="cell-oneline" title={r.asset_tag || undefined}>
                          {dash(r.asset_tag)}
                        </strong>
                      </td>
                      <td>
                        <span className="cell-oneline">{catLabel(r.asset_category)}</span>
                      </td>
                      <td>
                        <span className="cell-oneline">{dash(r.company_code || r.company_name)}</span>
                      </td>
                      <td>
                        <span className="cell-oneline" title={brandModel || undefined}>
                          {brandModel || '—'}
                        </span>
                      </td>
                      <td>
                        <span className="cell-oneline" title={r.serial_number || undefined}>
                          {dash(r.serial_number)}
                        </span>
                      </td>
                      <td>
                        <span className="cell-oneline" title={r.previous_holder || undefined}>
                          {dash(r.previous_holder)}
                        </span>
                      </td>
                      <td>
                        <div className="dispose-reason-cell" title={detail || typeLabel}>
                          <span className={`dispose-pill${r.is_replacement ? ' is-replace' : ''}`}>
                            {typeLabel}
                          </span>
                          {detail ? <span className="dispose-reason-text">{detail}</span> : null}
                        </div>
                      </td>
                      <td>
                        <span className="cell-oneline" title={oldLine || undefined}>
                          {oldLine || '—'}
                        </span>
                      </td>
                      <td className="col-actions">
                        <ActionsMenu
                          viewLabel="Open"
                          onView={() => openAsset(r)}
                          viewDisabled={!r.asset_id}
                          onUpdate={() => openEdit(r)}
                          updateDisabled={!canEdit}
                          onDelete={() => {
                            setRestoreOnDelete(false);
                            setConfirmDelete(r);
                          }}
                          deleteDisabled={!canEdit}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {total > 0 ? (
          <PaginationBar page={page} totalPages={pages} onPageChange={setPage} />
        ) : null}
      </div>

      <Modal
        open={modal !== null}
        title={modal === 'create' ? 'Add disposal record' : 'Edit disposal record'}
        onClose={() => !busy && setModal(null)}
        wide
      >
        <form onSubmit={(e) => void save(e)} className="dispose-form">
          {formError ? <p className="error-text">{formError}</p> : null}
          <div className="form-grid">
            <label>
              <span>Category</span>
              <select
                className="select"
                value={form.asset_category}
                onChange={(e) => setForm((f) => ({ ...f, asset_category: e.target.value }))}
              >
                {CATEGORIES.filter((c) => c.id).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            {modal === 'create' ? (
              <label>
                <span>Asset ID (optional)</span>
                <input
                  className="input"
                  value={form.asset_id}
                  placeholder="Existing asset id — marks it disposed"
                  onChange={(e) => setForm((f) => ({ ...f, asset_id: e.target.value }))}
                />
              </label>
            ) : null}
            <label>
              <span>Asset tag</span>
              <input
                className="input"
                value={form.asset_tag}
                required={!form.asset_id}
                onChange={(e) => setForm((f) => ({ ...f, asset_tag: e.target.value }))}
              />
            </label>
            {modal === 'create' && !form.asset_id ? (
              <label>
                <span>Company</span>
                <select
                  className="select"
                  required
                  value={form.company_id}
                  onChange={(e) => setForm((f) => ({ ...f, company_id: e.target.value, location_id: '' }))}
                >
                  <option value="">Select company</option>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.short_name || c.code || c.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {modal === 'create' && !form.asset_id ? (
              <label>
                <span>Location</span>
                <select
                  className="select"
                  value={form.location_id}
                  onChange={(e) => setForm((f) => ({ ...f, location_id: e.target.value }))}
                >
                  <option value="">—</option>
                  {companyLocations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label>
              <span>Brand</span>
              <input className="input" value={form.brand} onChange={(e) => setForm((f) => ({ ...f, brand: e.target.value }))} />
            </label>
            <label>
              <span>Model</span>
              <input className="input" value={form.model} onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))} />
            </label>
            <label>
              <span>Serial number</span>
              <input
                className="input"
                value={form.serial_number}
                onChange={(e) => setForm((f) => ({ ...f, serial_number: e.target.value }))}
              />
            </label>
            <label>
              <span>Previous holder</span>
              <input
                className="input"
                value={form.previous_holder}
                onChange={(e) => setForm((f) => ({ ...f, previous_holder: e.target.value }))}
              />
            </label>
            <label>
              <span>Reason type</span>
              <select
                className="select"
                value={form.dispose_reason}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    dispose_reason: e.target.value,
                    is_replacement: e.target.value === 'hardware_replaced' || e.target.value === 'replaced',
                  }))
                }
              >
                {REASONS.filter((r) => r.id).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Disposed on</span>
              <input
                className="input"
                type="date"
                value={form.disposed_on}
                onChange={(e) => setForm((f) => ({ ...f, disposed_on: e.target.value }))}
              />
            </label>
            <label>
              <span>Replaced by (asset tag)</span>
              <input
                className="input"
                value={form.replaced_by_asset_tag}
                onChange={(e) => setForm((f) => ({ ...f, replaced_by_asset_tag: e.target.value }))}
              />
            </label>
            <label style={{ gridColumn: '1 / -1' }}>
              <span>Reason details (why disposed / replaced)</span>
              <textarea
                className="textarea"
                rows={3}
                required
                placeholder="e.g. Hardware upgrade — higher RAM/SSD, end of life, damaged beyond repair…"
                value={form.dispose_notes}
                onChange={(e) => setForm((f) => ({ ...f, dispose_notes: e.target.value }))}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <input
                type="checkbox"
                checked={form.is_replacement}
                onChange={(e) => setForm((f) => ({ ...f, is_replacement: e.target.checked }))}
              />
              <span>PC / asset replacement record</span>
            </label>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1rem' }}>
            <button type="button" className="btn btn-soft" disabled={busy} onClick={() => setModal(null)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={!!confirmDelete}
        title="Delete disposal record?"
        onClose={() => {
          if (busy) return;
          setConfirmDelete(null);
          setRestoreOnDelete(false);
        }}
        footer={
          <>
            <button
              type="button"
              className="btn btn-soft"
              disabled={busy}
              onClick={() => {
                setConfirmDelete(null);
                setRestoreOnDelete(false);
              }}
            >
              Cancel
            </button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void runDelete()}>
              {busy ? 'Deleting…' : restoreOnDelete ? 'Delete & restore asset' : 'Delete'}
            </button>
          </>
        }
      >
        <p style={{ margin: 0, color: 'var(--muted)', lineHeight: 1.5 }}>
          Remove {confirmDelete?.asset_tag || 'this record'} from the Dispose Asset Report.
        </p>
        {confirmDelete &&
        !confirmDelete.is_replacement &&
        confirmDelete.asset_id &&
        !confirmDelete.old_specs?.kit_component_id ? (
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginTop: '0.85rem' }}>
            <input
              type="checkbox"
              checked={restoreOnDelete}
              onChange={(e) => setRestoreOnDelete(e.target.checked)}
            />
            <span style={{ fontSize: '0.86rem' }}>Also restore linked asset status to Available</span>
          </label>
        ) : null}
      </Modal>

      <style>{`
        .dispose-pill {
          display: inline-flex;
          flex: 0 0 auto;
          padding: 0.12rem 0.45rem;
          border-radius: 999px;
          font-size: 0.7rem;
          font-weight: 650;
          line-height: 1.2;
          background: var(--neutral-soft);
          color: var(--muted);
          white-space: nowrap;
        }
        .dispose-pill.is-replace {
          background: var(--warning-soft);
          color: var(--warning);
        }
        .dispose-reason-cell {
          display: flex;
          align-items: center;
          gap: 0.4rem;
          min-width: 0;
          max-width: 100%;
          height: 1.5rem;
        }
        .dispose-reason-text {
          flex: 1 1 auto;
          min-width: 0;
          font-size: 0.78rem;
          line-height: 1.2;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .dispose-form label span {
          display: block;
          font-size: 0.72rem;
          font-weight: 650;
          color: var(--muted);
          margin-bottom: 0.25rem;
          text-transform: uppercase;
          letter-spacing: 0.04em;
        }
        .company-tabs-row { align-items: center; }
        .page--fill .asset-data-table tbody tr {
          height: 3rem;
        }
        .page--fill .asset-data-table tbody td {
          height: 3rem;
          max-height: 3rem;
          padding-top: 0.35rem;
          padding-bottom: 0.35rem;
          vertical-align: middle;
          white-space: nowrap;
          overflow: hidden;
        }
        .page--fill .asset-data-table thead th {
          white-space: nowrap;
        }
        .page--fill .asset-data-table thead th.col-actions,
        .page--fill .asset-data-table tbody td.col-actions {
          width: 9rem;
          min-width: 9rem;
          max-width: 9rem !important;
          white-space: nowrap;
          overflow: visible !important;
          text-align: right;
        }
      `}</style>
    </main>
  );
}
