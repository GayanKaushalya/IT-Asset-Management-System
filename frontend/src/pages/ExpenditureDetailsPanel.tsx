import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { canManageAssets } from '../auth/permissions';
import { EmptyState, ErrorState, LoadingSkeleton } from '../components/ui/EmptyState';
import { Modal } from '../components/ui/Modal';
import PaginationBar from '../components/ui/PaginationBar';
import { useToast } from '../components/ui/Toast';
import { api } from '../services/client';
import { getOrgMeta, type MetaCompany } from '../services/metaCache';
import { formatLkr } from './expenditureTypes';

type ListRow = {
  id: number;
  expense_date?: string;
  expense_date_display?: string;
  invoice_no?: string | null;
  vendor?: string | null;
  description?: string | null;
  amount_lkr?: number;
  amount_paid_lkr?: number;
  balance_lkr?: number;
  payment_status?: string;
  payment_status_label?: string;
  company_code?: string | null;
  company_label?: string | null;
};

type CompanySum = {
  company_code: string;
  company_label: string;
  total_expenditure: number;
  paid_amount: number;
  pending_amount: number;
  invoice_count: number;
};

type PaymentRow = {
  id: number;
  paid_on?: string;
  paid_on_display?: string;
  amount_lkr?: number;
  payment_reference?: string | null;
  cheque_no?: string | null;
  remarks?: string | null;
};

type Detail = {
  id: number;
  purchase_date?: string | null;
  purchase_date_display?: string | null;
  company_id?: number;
  company_label?: string | null;
  invoice_no?: string | null;
  vendor?: string | null;
  description?: string | null;
  full_description?: string | null;
  total_amount?: number;
  payment_status?: string;
  payment_status_label?: string;
  payment_date?: string | null;
  payment_date_display?: string | null;
  payment_reference?: string | null;
  cheque_no?: string | null;
  payment_remarks?: string | null;
  amount_paid_lkr?: number;
  balance_lkr?: number;
  remarks?: string | null;
  payments?: PaymentRow[];
};

type ListResponse = {
  data: ListRow[];
  by_company: CompanySum[];
  meta: { page: number; limit: number; total: number; pages: number };
};

const THREE_COMPANIES = [
  { code: 'IT', label: 'ITL', name: 'Indra Traders' },
  { code: 'IMS', label: 'IMS', name: 'Indra Motor Spares' },
  { code: 'ISP', label: 'ISP', name: 'Indra Service Park' },
] as const;

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function yearStartIso(): string {
  return `${new Date().getFullYear()}-01-01`;
}

function dash(v: unknown): string {
  const s = String(v ?? '').trim();
  return s !== '' ? s : '—';
}

function statusTone(status?: string): string {
  if (status === 'paid') return 'tone-success';
  if (status === 'partially_paid') return 'tone-warning';
  if (status === 'overdue') return 'tone-danger';
  return 'tone-pending';
}

function companyTone(code?: string | null): string {
  const c = (code || '').toUpperCase();
  if (c === 'IT' || c === 'ITL') return 'itl';
  if (c === 'IMS') return 'ims';
  if (c === 'ISP') return 'isp';
  return 'neutral';
}

function emptyCompany(code: string, label: string): CompanySum {
  return {
    company_code: code,
    company_label: label,
    total_expenditure: 0,
    paid_amount: 0,
    pending_amount: 0,
    invoice_count: 0,
  };
}

export default function ExpenditureDetailsPanel() {
  const { user } = useAuth();
  const toast = useToast();
  const canEdit = canManageAssets(user);

  const [companies, setCompanies] = useState<MetaCompany[]>([]);
  const [company, setCompany] = useState('ALL');
  const [paymentStatus, setPaymentStatus] = useState('');
  const [q, setQ] = useState('');
  const [qDraft, setQDraft] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rows, setRows] = useState<ListRow[]>([]);
  const [byCompany, setByCompany] = useState<CompanySum[]>(
    THREE_COMPANIES.map((c) => emptyCompany(c.code, c.label)),
  );
  const [totalPages, setTotalPages] = useState(1);
  const [totalRows, setTotalRows] = useState(0);

  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    expense_date: todayIso(),
    company_id: '',
    invoice_no: '',
    vendor: '',
    description: '',
    amount: '',
  });
  const [saving, setSaving] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(todayIso);
  const [payRef, setPayRef] = useState('');
  const [payCheque, setPayCheque] = useState('');
  const [payRemarks, setPayRemarks] = useState('');

  useEffect(() => {
    getOrgMeta()
      .then((m) => setCompanies(m.companies || []))
      .catch(() => undefined);
  }, []);

  const queryString = useMemo(() => {
    const p = new URLSearchParams();
    p.set('from_date', yearStartIso());
    p.set('to_date', todayIso());
    p.set('page', String(page));
    p.set('limit', String(pageSize));
    if (company && company !== 'ALL') p.set('company', company);
    if (paymentStatus) p.set('payment_status', paymentStatus);
    if (q.trim()) p.set('q', q.trim());
    return p.toString();
  }, [company, paymentStatus, q, page]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const cardQuery = new URLSearchParams();
      cardQuery.set('from_date', yearStartIso());
      cardQuery.set('to_date', todayIso());
      cardQuery.set('page', '1');
      cardQuery.set('limit', '10');
      const [res, cards] = await Promise.all([
        api<ListResponse>(`/api/expenditure-details?${queryString}`),
        api<ListResponse>(`/api/expenditure-details?${cardQuery.toString()}`),
      ]);
      setRows(res.data || []);
      const incoming = cards.by_company || [];
      setByCompany(
        THREE_COMPANIES.map((c) => incoming.find((row) => row.company_code === c.code) || emptyCompany(c.code, c.label)),
      );
      setTotalPages(res.meta?.pages || 1);
      setTotalRows(res.meta?.total || 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load payments');
    } finally {
      setLoading(false);
    }
  }, [queryString]);

  useEffect(() => {
    void load();
  }, [load]);

  async function openDetail(id: number) {
    setDetailLoading(true);
    try {
      const res = await api<{ data: Detail }>(`/api/expenditure-details/${id}`);
      setDetail(res.data);
      setPayAmount(res.data.balance_lkr ? String(res.data.balance_lkr) : '');
      setPayDate(todayIso());
      setPayRef(res.data.payment_reference || '');
      setPayCheque(res.data.cheque_no || '');
      setPayRemarks('');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not open invoice');
    } finally {
      setDetailLoading(false);
    }
  }

  function openCreate() {
    setForm({
      expense_date: todayIso(),
      company_id: user?.company_id ? String(user.company_id) : '',
      invoice_no: '',
      vendor: '',
      description: '',
      amount: '',
    });
    setShowForm(true);
  }

  async function saveForm(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await api('/api/expenditure-details', {
        method: 'POST',
        body: JSON.stringify({
          expense_date: form.expense_date,
          company_id: Number(form.company_id),
          invoice_no: form.invoice_no,
          vendor: form.vendor,
          description: form.description,
          amount: Number(form.amount),
          payment_status: 'pending',
          invoice_total_locked: true,
        }),
      });
      toast.success('Invoice added');
      setShowForm(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  }

  async function submitPayment(e: FormEvent) {
    e.preventDefault();
    if (!detail) return;
    setSaving(true);
    try {
      const res = await api<{ data: Detail }>(`/api/expenditure-details/${detail.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          amount_lkr: Number(payAmount),
          paid_on: payDate,
          payment_reference: payRef,
          cheque_no: payCheque,
          remarks: payRemarks,
        }),
      });
      setDetail(res.data);
      setPayAmount(res.data.balance_lkr ? String(res.data.balance_lkr) : '');
      toast.success('Payment recorded');
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not record payment');
    } finally {
      setSaving(false);
    }
  }

  const threeCompanies = companies.filter((c) => ['IT', 'IMS', 'ISP'].includes(c.code));

  return (
    <div className="expd-panel">
      <section className="exp2-company-cards expd-pay-cards">
        {THREE_COMPANIES.map((c) => {
          const sum = byCompany.find((row) => row.company_code === c.code) || emptyCompany(c.code, c.label);
          const active = company === c.code;
          return (
            <button
              key={c.code}
              type="button"
              className={`card exp2-co-card expd-pay-card${active ? ' is-active' : ''}`}
              onClick={() => {
                setCompany(active ? 'ALL' : c.code);
                setPage(1);
              }}
            >
              <span className={`exp2-co-badge exp2-co-badge--${companyTone(c.code)}`}>{c.label}</span>
              <span className="expd-pay-card-body">
                <strong>{c.name}</strong>
                <span>Pending {formatLkr(sum.pending_amount)}</span>
                <span>Paid {formatLkr(sum.paid_amount)}</span>
                <span className="muted">{sum.invoice_count === 1 ? '1 invoice' : `${sum.invoice_count} invoices`} · Total {formatLkr(sum.total_expenditure)}</span>
              </span>
            </button>
          );
        })}
      </section>

      <section className="card expd-simple-bar">
        <div className="expd-status-filters">
          {[
            { id: '', label: 'All' },
            { id: 'pending', label: 'Pending' },
            { id: 'partially_paid', label: 'Partial' },
            { id: 'paid', label: 'Done' },
          ].map((s) => (
            <button
              key={s.id || 'all'}
              type="button"
              className={`tab-btn sm${paymentStatus === s.id ? ' active' : ''}`}
              onClick={() => {
                setPaymentStatus(s.id);
                setPage(1);
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
        <form
          className="expd-search"
          onSubmit={(e) => {
            e.preventDefault();
            setQ(qDraft);
            setPage(1);
          }}
        >
          <input
            className="input"
            placeholder="Search invoice or vendor"
            value={qDraft}
            onChange={(e) => setQDraft(e.target.value)}
          />
          <button type="submit" className="btn btn-soft">Search</button>
        </form>
        {canEdit ? (
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            Add invoice
          </button>
        ) : null}
      </section>

      <section className="card">
        {loading ? <LoadingSkeleton /> : null}
        {error ? <ErrorState description={error} onRetry={() => void load()} /> : null}
        {!loading && !error && rows.length === 0 ? (
          <EmptyState
            title="No invoices to pay"
            description="This year’s purchases with an invoice number will appear here for ITL, IMS, and ISP."
          />
        ) : null}
        {!loading && !error && rows.length > 0 ? (
          <>
            <div className="table-wrap">
              <table className="asset-data-table expd-table expd-main-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Invoice No</th>
                    <th>Company</th>
                    <th>Vendor</th>
                    <th className="expd-num">Amount</th>
                    <th className="expd-num">Paid</th>
                    <th className="expd-num">Pending</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td>{r.expense_date_display || dash(r.expense_date)}</td>
                      <td className="expd-invoice">{dash(r.invoice_no)}</td>
                      <td>{dash(r.company_label)}</td>
                      <td>{dash(r.vendor)}</td>
                      <td className="expd-num">{formatLkr(r.amount_lkr)}</td>
                      <td className="expd-num">{formatLkr(r.amount_paid_lkr)}</td>
                      <td className="expd-num">{formatLkr(r.balance_lkr)}</td>
                      <td>
                        <span className={`status-badge ${statusTone(r.payment_status)}`}>
                          {r.payment_status_label || 'Pending'}
                        </span>
                      </td>
                      <td className="expd-row-actions">
                        <button type="button" className="btn btn-soft" onClick={() => void openDetail(r.id)}>
                          {canEdit && (r.balance_lkr ?? 0) > 0 ? 'Pay' : 'View'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="expd-pager">
              <span>{totalRows} invoice{totalRows === 1 ? '' : 's'}</span>
              <PaginationBar page={page} totalPages={totalPages} onPageChange={setPage} />
            </div>
          </>
        ) : null}
      </section>

      <Modal
        open={!!detail || detailLoading}
        title={detail ? `Invoice ${detail.invoice_no || ''}` : 'Invoice'}
        eyebrow="Payment"
        onClose={() => setDetail(null)}
        wide
      >
        {detailLoading && !detail ? <LoadingSkeleton /> : null}
        {detail ? (
          <div className="expd-detail">
            <dl className="expd-dl">
              <div><dt>Date</dt><dd>{dash(detail.purchase_date_display)}</dd></div>
              <div><dt>Company</dt><dd>{dash(detail.company_label)}</dd></div>
              <div><dt>Vendor</dt><dd>{dash(detail.vendor)}</dd></div>
              <div><dt>Amount</dt><dd>{formatLkr(detail.total_amount)}</dd></div>
              <div><dt>Paid</dt><dd>{formatLkr(detail.amount_paid_lkr)}</dd></div>
              <div><dt>Pending</dt><dd>{formatLkr(detail.balance_lkr)}</dd></div>
              <div><dt>Status</dt><dd><span className={`status-badge ${statusTone(detail.payment_status)}`}>{detail.payment_status_label}</span></dd></div>
              <div className="expd-span"><dt>Description</dt><dd>{dash(detail.full_description || detail.description)}</dd></div>
            </dl>
            {(detail.payments || []).length > 0 ? (
              <div className="table-wrap">
                <table className="asset-data-table expd-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th className="expd-num">Amount</th>
                      <th>Reference</th>
                      <th>Cheque</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(detail.payments || []).map((p) => (
                      <tr key={p.id}>
                        <td>{dash(p.paid_on_display)}</td>
                        <td className="expd-num">{formatLkr(p.amount_lkr)}</td>
                        <td>{dash(p.payment_reference)}</td>
                        <td>{dash(p.cheque_no)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {canEdit && (detail.balance_lkr ?? 0) > 0 ? (
              <form className="expd-pay-form" onSubmit={(e) => void submitPayment(e)}>
                <label>Amount<input className="input" type="number" min="0.01" step="0.01" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} required /></label>
                <label>Payment date<input className="input" type="date" min={yearStartIso()} value={payDate} onChange={(e) => setPayDate(e.target.value)} required /></label>
                <label>Reference<input className="input" value={payRef} onChange={(e) => setPayRef(e.target.value)} /></label>
                <label>Cheque no.<input className="input" value={payCheque} onChange={(e) => setPayCheque(e.target.value)} /></label>
                <label className="expd-span">Remarks<input className="input" value={payRemarks} onChange={(e) => setPayRemarks(e.target.value)} /></label>
                <button type="submit" className="btn btn-primary" disabled={saving}>Record payment</button>
              </form>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={showForm}
        title="Add invoice"
        eyebrow="Payment tracking"
        onClose={() => { if (!saving) setShowForm(false); }}
        footer={
          <>
            <button type="button" className="btn btn-soft" disabled={saving} onClick={() => setShowForm(false)}>Cancel</button>
            <button type="submit" form="expd-form" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          </>
        }
      >
        <form id="expd-form" className="expd-form" onSubmit={(e) => void saveForm(e)}>
          <label>Date<input className="input" type="date" min={yearStartIso()} required value={form.expense_date} onChange={(e) => setForm({ ...form, expense_date: e.target.value })} /></label>
          <label>Company
            <select className="select" required value={form.company_id} onChange={(e) => setForm({ ...form, company_id: e.target.value })}>
              <option value="">Select company</option>
              {threeCompanies.map((c) => (
                <option key={c.id} value={String(c.id)}>{c.code === 'IT' ? 'ITL' : c.short_name || c.code}</option>
              ))}
            </select>
          </label>
          <label>Invoice Number<input className="input" required value={form.invoice_no} onChange={(e) => setForm({ ...form, invoice_no: e.target.value })} /></label>
          <label>Vendor<input className="input" required value={form.vendor} onChange={(e) => setForm({ ...form, vendor: e.target.value })} /></label>
          <label className="expd-span">Description<input className="input" required value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
          <label>Amount (Rs.)<input className="input" type="number" min="0" step="0.01" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></label>
        </form>
      </Modal>
    </div>
  );
}
