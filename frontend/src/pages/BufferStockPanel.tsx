import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import ActionsMenu from '../components/ActionsMenu';
import { EmptyState, ErrorState, LoadingSkeleton } from '../components/ui/EmptyState';
import { ConfirmDialog, Modal } from '../components/ui/Modal';
import { useToast } from '../components/ui/Toast';
import { useAuth } from '../auth/AuthContext';
import { canManageAssets } from '../auth/permissions';
import { api } from '../services/client';
import type { MetaCompany, MetaLocation } from '../services/metaCache';

type BufferItem = {
  id: number;
  company_id: number;
  company_code?: string | null;
  company_short?: string | null;
  location_id?: number | null;
  location_name?: string | null;
  item_type: string;
  item_name: string;
  brand?: string | null;
  model?: string | null;
  serial_number?: string | null;
  quantity: number;
  min_quantity: number;
  condition: string;
  storage_place?: string | null;
  notes?: string | null;
  is_low?: boolean;
  updated_at?: string | null;
};

type BufferMeta = {
  total_lines: number;
  total_quantity: number;
  low_stock_lines: number;
  by_type: Record<string, number>;
};

type FormState = {
  item_type: string;
  item_name: string;
  brand: string;
  model: string;
  serial_number: string;
  quantity: string;
  min_quantity: string;
  condition: string;
  location_id: string;
  storage_place: string;
  notes: string;
};

const ITEM_TYPES: { id: string; label: string }[] = [
  { id: 'pc', label: 'PC' },
  { id: 'laptop', label: 'Laptop' },
  { id: 'monitor', label: 'Monitor' },
  { id: 'keyboard', label: 'Keyboard' },
  { id: 'mouse', label: 'Mouse' },
  { id: 'keyboard_mouse_combo', label: 'Keyboard + mouse combo' },
  { id: 'headset', label: 'Headset' },
  { id: 'webcam', label: 'Webcam' },
  { id: 'ups', label: 'UPS' },
  { id: 'printer', label: 'Printer' },
  { id: 'cable', label: 'Cable' },
  { id: 'adapter', label: 'Adapter / charger' },
  { id: 'storage', label: 'HDD / SSD' },
  { id: 'ram', label: 'RAM' },
  { id: 'other', label: 'Other' },
];

const CONDITIONS = [
  { id: 'new', label: 'New' },
  { id: 'used', label: 'Used' },
  { id: 'refurbished', label: 'Refurbished' },
];

function typeLabel(id: string): string {
  return ITEM_TYPES.find((t) => t.id === id)?.label ?? id.replace(/_/g, ' ');
}

function dash(v: unknown): string {
  if (v == null || String(v).trim() === '') return '—';
  return String(v);
}

function emptyForm(): FormState {
  return {
    item_type: 'keyboard',
    item_name: '',
    brand: '',
    model: '',
    serial_number: '',
    quantity: '1',
    min_quantity: '0',
    condition: 'new',
    location_id: '',
    storage_place: '',
    notes: '',
  };
}

type Props = {
  /** Selected sub-group tab code (IT / IMS / ISP). */
  company: string;
  companies: MetaCompany[];
  /** Locations of the selected company. */
  locations: MetaLocation[];
};

export default function BufferStockPanel({ company, companies, locations }: Props) {
  const { user } = useAuth();
  const toast = useToast();
  const canEdit = canManageAssets(user);

  const [items, setItems] = useState<BufferItem[]>([]);
  const [meta, setMeta] = useState<BufferMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [q, setQ] = useState('');

  const [modal, setModal] = useState<'create' | 'edit' | null>(null);
  const [editing, setEditing] = useState<BufferItem | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  const [adjusting, setAdjusting] = useState<BufferItem | null>(null);
  const [adjustMode, setAdjustMode] = useState<'add' | 'remove'>('add');
  const [adjustQty, setAdjustQty] = useState('1');
  const [adjustReason, setAdjustReason] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<BufferItem | null>(null);

  const companyId = useMemo(() => {
    const co = companies.find((c) => c.code === company);
    return co ? Number(co.id) : null;
  }, [companies, company]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      params.set('company', company);
      const res = await api<{ data: BufferItem[]; meta: BufferMeta }>(
        `/api/buffer-stock?${params.toString()}`,
      );
      setItems(res.data ?? []);
      setMeta(res.meta ?? null);
    } catch (e) {
      setItems([]);
      setMeta(null);
      setError(e instanceof Error ? e.message : 'Failed to load buffer stock');
    } finally {
      setLoading(false);
    }
  }, [company]);

  useEffect(() => {
    setTypeFilter('all');
    setQ('');
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return items.filter((r) => {
      if (typeFilter !== 'all' && r.item_type !== typeFilter) return false;
      if (!term) return true;
      return [r.item_name, r.brand, r.model, r.serial_number, r.storage_place, r.notes, r.location_name]
        .some((v) => String(v ?? '').toLowerCase().includes(term));
    });
  }, [items, typeFilter, q]);

  const typeCounts = useMemo(() => {
    const by: Record<string, number> = {};
    for (const r of items) by[r.item_type] = (by[r.item_type] ?? 0) + r.quantity;
    return by;
  }, [items]);

  const presentTypes = useMemo(
    () => ITEM_TYPES.filter((t) => (typeCounts[t.id] ?? 0) > 0 || items.some((r) => r.item_type === t.id)),
    [typeCounts, items],
  );

  function openCreate() {
    setForm(emptyForm());
    setEditing(null);
    setFormError('');
    setModal('create');
  }

  function openEdit(r: BufferItem) {
    setEditing(r);
    setForm({
      item_type: r.item_type,
      item_name: r.item_name ?? '',
      brand: r.brand ?? '',
      model: r.model ?? '',
      serial_number: r.serial_number ?? '',
      quantity: String(r.quantity ?? 0),
      min_quantity: String(r.min_quantity ?? 0),
      condition: r.condition || 'new',
      location_id: r.location_id != null ? String(r.location_id) : '',
      storage_place: r.storage_place ?? '',
      notes: r.notes ?? '',
    });
    setFormError('');
    setModal('edit');
  }

  async function onSave(e: FormEvent) {
    e.preventDefault();
    if (!canEdit) return;
    if (companyId == null) {
      setFormError('Company not ready yet — try again in a moment');
      return;
    }
    setBusy(true);
    setFormError('');
    try {
      const body = {
        company_id: editing ? editing.company_id : companyId,
        item_type: form.item_type,
        item_name: form.item_name.trim(),
        brand: form.brand.trim() || null,
        model: form.model.trim() || null,
        serial_number: form.serial_number.trim() || null,
        quantity: Math.max(0, Number(form.quantity) || 0),
        min_quantity: Math.max(0, Number(form.min_quantity) || 0),
        condition: form.condition,
        location_id: form.location_id ? Number(form.location_id) : null,
        storage_place: form.storage_place.trim() || null,
        notes: form.notes.trim() || null,
      };
      if (modal === 'create') {
        await api('/api/buffer-stock', { method: 'POST', body: JSON.stringify(body) });
        toast.success('Buffer stock item added');
      } else if (editing) {
        await api(`/api/buffer-stock/${editing.id}`, { method: 'PUT', body: JSON.stringify(body) });
        toast.success('Buffer stock item updated');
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

  function openAdjust(r: BufferItem, mode: 'add' | 'remove') {
    setAdjusting(r);
    setAdjustMode(mode);
    setAdjustQty('1');
    setAdjustReason('');
  }

  async function onAdjust() {
    if (!adjusting) return;
    const n = Math.floor(Number(adjustQty) || 0);
    if (n < 1) {
      toast.error('Enter a quantity of at least 1');
      return;
    }
    setBusy(true);
    try {
      await api(`/api/buffer-stock/${adjusting.id}/adjust`, {
        method: 'POST',
        body: JSON.stringify({
          delta: adjustMode === 'add' ? n : -n,
          reason: adjustReason.trim() || null,
        }),
      });
      toast.success(adjustMode === 'add' ? `Added ${n} to stock` : `Took ${n} out of stock`);
      setAdjusting(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not update stock');
    } finally {
      setBusy(false);
    }
  }

  async function onDelete() {
    if (!confirmDelete) return;
    setBusy(true);
    try {
      await api(`/api/buffer-stock/${confirmDelete.id}`, { method: 'DELETE' });
      toast.success('Item removed from buffer stock');
      setConfirmDelete(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusy(false);
    }
  }

  const companyLabel = company === 'IT' ? 'ITL' : company;

  return (
    <>
      <section className="card asset-filter-panel no-print" style={{ marginBottom: '1rem' }}>
        <div
          className="asset-filter-grid"
          style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}
        >
          <label className="asset-filter-field" style={{ gridColumn: 'span 2' }}>
            <span className="asset-filter-label">Search</span>
            <input
              className="asset-filter-control"
              placeholder="Search item, brand, model, serial, storage place…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
        </div>
        <div className="asset-filter-actions" style={{ marginTop: '0.75rem' }}>
          <button
            type="button"
            className="asset-filter-clear"
            onClick={() => {
              setQ('');
              setTypeFilter('all');
            }}
            disabled={!q && typeFilter === 'all'}
          >
            Reset filters
          </button>
          <button type="button" className="btn btn-soft" onClick={() => void load()}>
            Refresh
          </button>
          {canEdit ? (
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              + Add buffer item
            </button>
          ) : null}
        </div>
      </section>

      {loading ? <LoadingSkeleton rows={5} /> : null}
      {error ? <ErrorState description={error} onRetry={() => void load()} /> : null}

      {!loading && !error ? (
        <>
          <section className="branch-stat-row no-print" aria-label="Buffer stock counts">
            <button
              type="button"
              className={`branch-stat-card tone-cyan${typeFilter === 'all' ? ' is-active' : ''}`}
              onClick={() => setTypeFilter('all')}
            >
              <div className="branch-stat-top">
                <span className="branch-stat-label">All items</span>
              </div>
              <strong className="branch-stat-value">{meta?.total_quantity ?? 0}</strong>
              <span className="branch-stat-hint">
                {meta?.total_lines ?? 0} line{(meta?.total_lines ?? 0) === 1 ? '' : 's'} · {companyLabel}
              </span>
            </button>
            {presentTypes.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`branch-stat-card tone-blue${typeFilter === t.id ? ' is-active' : ''}`}
                onClick={() => setTypeFilter(t.id)}
              >
                <div className="branch-stat-top">
                  <span className="branch-stat-label">{t.label}</span>
                </div>
                <strong className="branch-stat-value">{typeCounts[t.id] ?? 0}</strong>
                <span className="branch-stat-hint">units in buffer</span>
              </button>
            ))}
            <div className="branch-stat-card tone-orange" style={{ cursor: 'default' }}>
              <div className="branch-stat-top">
                <span className="branch-stat-label">Low stock</span>
              </div>
              <strong className="branch-stat-value">{meta?.low_stock_lines ?? 0}</strong>
              <span className="branch-stat-hint">At or below minimum</span>
            </div>
          </section>

          <section className="card">
            <div style={{ marginBottom: '0.85rem' }}>
              <h3 style={{ margin: 0 }}>
                {companyLabel} buffer stock
                {typeFilter !== 'all' ? (
                  <span style={{ color: 'var(--muted)', fontWeight: 500, fontSize: '0.95rem' }}>
                    {' '}
                    · {typeLabel(typeFilter)}
                  </span>
                ) : null}
              </h3>
              <p style={{ margin: '0.25rem 0 0', color: 'var(--muted)', fontSize: '0.85rem' }}>
                Spare equipment held in reserve. Use Add / Take out to keep quantities accurate.
              </p>
            </div>

            {filtered.length === 0 ? (
              <EmptyState
                title="No buffer stock yet"
                description={
                  canEdit
                    ? 'Add spare PCs, keyboards, mice and other equipment you keep in reserve.'
                    : 'No buffer stock recorded for this sub-group.'
                }
                action={
                  canEdit ? (
                    <button type="button" className="btn btn-primary" onClick={openCreate}>
                      + Add buffer item
                    </button>
                  ) : undefined
                }
              />
            ) : (
              <div className="table-wrap">
                <table className="table asset-data-table">
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th>Type</th>
                      <th>Brand / model</th>
                      <th>Condition</th>
                      <th>Location</th>
                      <th>Stored at</th>
                      <th style={{ textAlign: 'right' }}>Qty</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <strong>{r.item_name}</strong>
                          {r.serial_number ? (
                            <span style={{ display: 'block', color: 'var(--muted)', fontSize: '0.75rem' }}>
                              S/N {r.serial_number}
                            </span>
                          ) : null}
                        </td>
                        <td>{typeLabel(r.item_type)}</td>
                        <td>{dash([r.brand, r.model].filter(Boolean).join(' '))}</td>
                        <td style={{ textTransform: 'capitalize' }}>{r.condition}</td>
                        <td>{dash(r.location_name)}</td>
                        <td>{dash(r.storage_place)}</td>
                        <td style={{ textAlign: 'right' }}>
                          <span className={`buffer-qty${r.is_low ? ' is-low' : ''}`}>{r.quantity}</span>
                          {r.min_quantity > 0 ? (
                            <span style={{ display: 'block', color: 'var(--muted)', fontSize: '0.7rem' }}>
                              min {r.min_quantity}
                            </span>
                          ) : null}
                        </td>
                        <td className="col-actions">
                          <ActionsMenu
                            viewLabel="Add stock"
                            onView={() => openAdjust(r, 'add')}
                            viewDisabled={!canEdit}
                            onUpdate={() => openEdit(r)}
                            updateDisabled={!canEdit}
                            onDelete={() => setConfirmDelete(r)}
                            deleteDisabled={!canEdit}
                            extraItems={[
                              {
                                label: 'Take out',
                                onClick: () => openAdjust(r, 'remove'),
                                disabled: !canEdit || r.quantity < 1,
                              },
                            ]}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      ) : null}

      <Modal
        open={modal !== null}
        title={modal === 'create' ? 'Add buffer stock item' : 'Edit buffer stock item'}
        subtitle={`${companyLabel} — spare equipment kept in reserve`}
        onClose={() => !busy && setModal(null)}
        wide
      >
        <form onSubmit={(e) => void onSave(e)}>
          {formError ? <p className="error-text">{formError}</p> : null}
          <div className="form-grid">
            <label>
              <span>Item type</span>
              <select
                className="select"
                value={form.item_type}
                onChange={(e) => setForm((f) => ({ ...f, item_type: e.target.value }))}
              >
                {ITEM_TYPES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Item name</span>
              <input
                className="input"
                placeholder={typeLabel(form.item_type)}
                value={form.item_name}
                onChange={(e) => setForm((f) => ({ ...f, item_name: e.target.value }))}
              />
            </label>
            <label>
              <span>Brand</span>
              <input
                className="input"
                value={form.brand}
                onChange={(e) => setForm((f) => ({ ...f, brand: e.target.value }))}
              />
            </label>
            <label>
              <span>Model</span>
              <input
                className="input"
                value={form.model}
                onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}
              />
            </label>
            <label>
              <span>Quantity</span>
              <input
                className="input"
                type="number"
                min={0}
                required
                value={form.quantity}
                onChange={(e) => setForm((f) => ({ ...f, quantity: e.target.value }))}
              />
            </label>
            <label>
              <span>Minimum level (alert)</span>
              <input
                className="input"
                type="number"
                min={0}
                value={form.min_quantity}
                onChange={(e) => setForm((f) => ({ ...f, min_quantity: e.target.value }))}
              />
            </label>
            <label>
              <span>Condition</span>
              <select
                className="select"
                value={form.condition}
                onChange={(e) => setForm((f) => ({ ...f, condition: e.target.value }))}
              >
                {CONDITIONS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Branch / location</span>
              <select
                className="select"
                value={form.location_id}
                onChange={(e) => setForm((f) => ({ ...f, location_id: e.target.value }))}
              >
                <option value="">—</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Stored at (room / cupboard)</span>
              <input
                className="input"
                placeholder="e.g. IT store room, shelf 2"
                value={form.storage_place}
                onChange={(e) => setForm((f) => ({ ...f, storage_place: e.target.value }))}
              />
            </label>
            <label>
              <span>Serial number (single items)</span>
              <input
                className="input"
                value={form.serial_number}
                onChange={(e) => setForm((f) => ({ ...f, serial_number: e.target.value }))}
              />
            </label>
            <label style={{ gridColumn: '1 / -1' }}>
              <span>Notes</span>
              <textarea
                className="textarea"
                rows={2}
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              />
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
        open={adjusting !== null}
        title={adjustMode === 'add' ? 'Add stock' : 'Take out of stock'}
        subtitle={adjusting ? `${adjusting.item_name} · currently ${adjusting.quantity} in buffer` : undefined}
        onClose={() => !busy && setAdjusting(null)}
        footer={
          <>
            <button type="button" className="btn btn-soft" disabled={busy} onClick={() => setAdjusting(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void onAdjust()}>
              {busy ? 'Saving…' : adjustMode === 'add' ? 'Add to stock' : 'Take out'}
            </button>
          </>
        }
      >
        <div style={{ display: 'grid', gap: '0.75rem' }}>
          <div className="tabs-secondary">
            <button
              type="button"
              className={`tab-btn${adjustMode === 'add' ? ' active' : ''}`}
              onClick={() => setAdjustMode('add')}
            >
              Add
            </button>
            <button
              type="button"
              className={`tab-btn${adjustMode === 'remove' ? ' active' : ''}`}
              onClick={() => setAdjustMode('remove')}
            >
              Take out
            </button>
          </div>
          <label style={{ display: 'grid', gap: '0.35rem' }}>
            <span>Quantity</span>
            <input
              className="input"
              type="number"
              min={1}
              value={adjustQty}
              onChange={(e) => setAdjustQty(e.target.value)}
            />
          </label>
          <label style={{ display: 'grid', gap: '0.35rem' }}>
            <span>Reason / note (optional)</span>
            <input
              className="input"
              placeholder={
                adjustMode === 'add'
                  ? 'e.g. New batch received'
                  : 'e.g. Issued to Kelaniya branch'
              }
              value={adjustReason}
              onChange={(e) => setAdjustReason(e.target.value)}
            />
          </label>
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmDelete !== null}
        title="Remove buffer item?"
        message={`Remove ${confirmDelete?.item_name ?? 'this item'} from buffer stock.`}
        confirmLabel="Remove"
        danger
        busy={busy}
        onConfirm={() => void onDelete()}
        onCancel={() => !busy && setConfirmDelete(null)}
      />

      <style>{`
        .buffer-qty {
          font-weight: 750;
          font-size: 1rem;
          color: var(--heading);
        }
        .buffer-qty.is-low {
          color: var(--danger, #dc2626);
        }
      `}</style>
    </>
  );
}
