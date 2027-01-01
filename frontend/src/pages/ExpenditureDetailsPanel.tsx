import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { canManageAssets, hasGlobalAccess } from '../auth/permissions';
import { EmptyState, ErrorState, LoadingSkeleton } from '../components/ui/EmptyState';
import { Modal } from '../components/ui/Modal';
import PaginationBar from '../components/ui/PaginationBar';
import { useToast } from '../components/ui/Toast';
import { api, downloadAuthenticated } from '../services/client';
import { getOrgMeta, type MetaCompany, type MetaDepartment, type MetaLocation } from '../services/metaCache';
import { formatLkr } from './expenditureTypes';

type Summary = {
  total_expenditure: number;
  invoice_count: number;
  paid_amount: number;
  pending_amount: number;
};

type ListRow = {
  id: number;
  expense_date?: string;
  expense_date_display?: string;
  invoice_no?: string | null;
  vendor?: string | null;
  description?: string | null;
  amount_lkr?: number;
  payment_status?: string;
  payment_status_label?: string;
};

type CompanySum = {
  company_code: string;
  company_label: string;
  total_expenditure: number;
  paid_amount: number;
  pending_amount: number;
  invoice_count: number;
};

type PeriodSum = {
  period: string;
  total: number;
  invoices: number;
  paid: number;
  pending: number;
  by_company?: Record<string, number>;
};

type LinkedAsset = {
  asset_category: string;
  asset_id: number;
  asset_tag?: string | null;
  asset_name?: string | null;
  brand?: string | null;
  model?: string | null;
  serial_number?: string | null;
  company?: string | null;
  company_code?: string | null;
  branch?: string | null;
  assigned_employee?: string | null;
  removed?: boolean;
};

type PaymentRow = {
  id: number;
  paid_on?: string;
  paid_on_display?: string;
  amount_lkr?: number;
  payment_reference?: string | null;
  cheque_no?: string | null;
  remarks?: string | null;
  created_by_name?: string | null;
};

type Detail = {
  id: number;
  purchase_date?: string | null;
  purchase_date_display?: string | null;
  user?: string | null;
  company_id?: number;
  company_label?: string | null;
  location_id?: number | null;
  branch?: string | null;
  department_id?: number | null;
  department?: string | null;
  invoice_no?: string | null;
  po_no?: string | null;
  vendor?: string | null;
  description?: string | null;
  full_description?: string | null;
  total_amount?: number;
  invoice_total_locked?: boolean;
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
  created_by?: string | null;
  created_at?: string | null;
  updated_by?: string | null;
  updated_at?: string | null;
  assets?: LinkedAsset[];
  payments?: PaymentRow[];
};

type ListResponse = {
  data: ListRow[];
  summary: Summary;
  by_company: CompanySum[];
  monthly: PeriodSum[];
  yearly: PeriodSum[];
  vendors: string[];
  meta: { page: number; limit: number; total: number; pages: number };
};

const COMPANY_OPTS = [
  { id: 'ALL', label: 'All companies' },
  { id: 'IT', label: 'Indra Traders (ITL)' },
  { id: 'IMS', label: 'Indra Motor Spares (IMS)' },
  { id: 'ISP', label: 'Indra Service Park (ISP)' },
  { id: 'FOTON', label: 'Foton' },
];

const CATEGORY_OPTS = [
  { id: '', label: 'All categories' },
  { id: 'laptop', label: 'Laptop' },
  { id: 'mobile_phone', label: 'Mobile phone' },
  { id: 'pc', label: 'PC' },
  { id: 'printer', label: 'Printer' },
  { id: 'other', label: 'Other' },
];

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function yearStartIso(): string {
  return `${new Date().getFullYear()}-01-01`;
}

function monthStartIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

function dash(v: unknown): string {
  const s = String(v ?? '').trim();
  return s !== '' ? s : '—';
}

function fmtWhen(v?: string | null): string {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}-${mm}-${d.getFullYear()}`;
}

function statusTone(status?: string): string {
  if (status === 'paid') return 'tone-success';
  if (status === 'partially_paid') return 'tone-warning';
  if (status === 'overdue') return 'tone-danger';
  return 'tone-pending';
}

function assetPath(category: string): string {
  if (category === 'mobile_phone') return '/assets/mobile-phones';
  if (category === 'laptop') return '/assets/laptop';
  if (category === 'pc') return '/assets/all';
  if (category === 'printer' || category === 'other') return '/assets/others';
  return '/assets/laptop';
}

function emptyForm() {
  return {
    expense_date: todayIso(),
    company_id: '',
    location_id: '',
    department_id: '',
    invoice_no: '',
    po_no: '',
    vendor: '',
    description: '',
    amount: '',
    user: '',
    remarks: '',
    payment_status: 'pending',
    payment_date: '',
    payment_reference: '',
    cheque_no: '',
    payment_remarks: '',
    invoice_total_locked: true,
  };
}

export default function ExpenditureDetailsPanel() {
  const { user } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const canEdit = canManageAssets(user);

  const [companies, setCompanies] = useState<MetaCompany[]>([]);
  const [locations, setLocations] = useState<MetaLocation[]>([]);
  const [departments, setDepartments] = useState<MetaDepartment[]>([]);

  const [fromDate, setFromDate] = useState(yearStartIso);
  const [toDate, setToDate] = useState(todayIso);
  const [company, setCompany] = useState('ALL');
  const [locationId, setLocationId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [vendor, setVendor] = useState('');
  const [paymentStatus, setPaymentStatus] = useState('');
  const [assetCategory, setAssetCategory] = useState('');
  const [q, setQ] = useState('');
  const [qDraft, setQDraft] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize] = useState(25);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rows, setRows] = useState<ListRow[]>([]);
  const [summary, setSummary] = useState<Summary>({
    total_expenditure: 0,
    invoice_count: 0,
    paid_amount: 0,
    pending_amount: 0,
  });
  const [byCompany, setByCompany] = useState<CompanySum[]>([]);
  const [monthly, setMonthly] = useState<PeriodSum[]>([]);
  const [yearly, setYearly] = useState<PeriodSum[]>([]);
  const [vendors, setVendors] = useState<string[]>([]);
  const [totalPages, setTotalPages] = useState(1);
  const [totalRows, setTotalRows] = useState(0);

  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(todayIso);
  const [payRef, setPayRef] = useState('');
  const [payCheque, setPayCheque] = useState('');
  const [payRemarks, setPayRemarks] = useState('');
  const [reportView, setReportView] = useState<'company' | 'monthly' | 'yearly'>('company');

  useEffect(() => {
    getOrgMeta()
      .then((m) => {
        setCompanies(m.companies || []);
        setLocations(m.locations || []);
        setDepartments(m.departments || []);
      })
      .catch(() => undefined);
  }, []);

  const queryString = useMemo(() => {
    const p = new URLSearchParams();
    p.set('from_date', fromDate);
    p.set('to_date', toDate);
    p.set('page', String(page));
    p.set('limit', String(pageSize));
    if (company && company !== 'ALL') p.set('company', company);
    if (locationId) p.set('location_id', locationId);
    if (departmentId) p.set('department_id', departmentId);
    if (vendor) p.set('vendor', vendor);
    if (paymentStatus) p.set('payment_status', paymentStatus);
    if (assetCategory) p.set('asset_category', assetCategory);
    if (q.trim()) p.set('q', q.trim());
    return p.toString();
  }, [fromDate, toDate, company, locationId, departmentId, vendor, paymentStatus, assetCategory, q, page, pageSize]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api<ListResponse>(`/api/expenditure-details?${queryString}`);
      setRows(res.data || []);
      setSummary(res.summary || { total_expenditure: 0, invoice_count: 0, paid_amount: 0, pending_amount: 0 });
      setByCompany(res.by_company || []);
      setMonthly(res.monthly || []);
      setYearly(res.yearly || []);
      setVendors(res.vendors || []);
      setTotalPages(res.meta?.pages || 1);
      setTotalRows(res.meta?.total || 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load expenditure details');
    } finally {
      setLoading(false);
    }
  }, [queryString]);

  useEffect(() => {
    void load();
  }, [load]);

  const filterLocs = useMemo(() => {
    if (!hasGlobalAccess(user) || company === 'ALL') return locations;
    const co = companies.find((c) => c.code === company || (company === 'IT' && c.code === 'IT'));
    if (!co) return locations;
    return locations.filter((l) => l.company_id === co.id);
  }, [locations, companies, company, user]);

  const filterDepts = useMemo(() => {
    if (!locationId) {
      if (company === 'ALL') return departments;
      const co = companies.find((c) => c.code === company);
      return co ? departments.filter((d) => d.company_id === co.id) : departments;
    }
    return departments.filter((d) => String(d.location_id ?? '') === locationId || !d.location_id);
  }, [departments, companies, company, locationId]);

  async function openDetail(id: number) {
    setDetailLoading(true);
    try {
      const res = await api<{ data: Detail }>(`/api/expenditure-details/${id}`);
      setDetail(res.data);
      setPayAmount('');
      setPayDate(todayIso());
      setPayRef(res.data.payment_reference || '');
      setPayCheque(res.data.cheque_no || '');
      setPayRemarks('');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not open details');
    } finally {
      setDetailLoading(false);
    }
  }

  function openCreate() {
    setEditingId(null);
    const next = emptyForm();
    if (user?.company_id) next.company_id = String(user.company_id);
    setForm(next);
    setShowForm(true);
  }

  async function openEdit(id: number) {
    try {
      const res = await api<{ data: Detail }>(`/api/expenditure-details/${id}`);
      const d = res.data;
      setEditingId(id);
      setForm({
        expense_date: d.purchase_date || todayIso(),
        company_id: String(d.company_id || ''),
        location_id: d.location_id ? String(d.location_id) : '',
        department_id: d.department_id ? String(d.department_id) : '',
        invoice_no: d.invoice_no || '',
        po_no: d.po_no || '',
        vendor: d.vendor || '',
        description: d.full_description || d.description || '',
        amount: String(d.total_amount ?? ''),
        user: d.user || '',
        remarks: d.remarks || '',
        payment_status: d.payment_status || 'pending',
        payment_date: d.payment_date || '',
        payment_reference: d.payment_reference || '',
        cheque_no: d.cheque_no || '',
        payment_remarks: d.payment_remarks || '',
        invoice_total_locked: d.invoice_total_locked !== false,
      });
      setShowForm(true);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load record');
    }
  }

  async function saveForm(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const body = {
        expense_date: form.expense_date,
        company_id: Number(form.company_id),
        location_id: form.location_id ? Number(form.location_id) : null,
        department_id: form.department_id ? Number(form.department_id) : null,
        invoice_no: form.invoice_no,
        po_no: form.po_no,
        vendor: form.vendor,
        description: form.description,
        amount: Number(form.amount),
        user: form.user,
        remarks: form.remarks,
        payment_status: form.payment_status,
        payment_date: form.payment_status === 'pending' ? null : form.payment_date,
        payment_reference: form.payment_reference,
        cheque_no: form.cheque_no,
        payment_remarks: form.payment_remarks,
        invoice_total_locked: form.invoice_total_locked,
      };
      if (editingId) {
        await api(`/api/expenditure-details/${editingId}`, { method: 'PUT', body: JSON.stringify(body) });
        toast.success('Expenditure updated');
      } else {
        await api('/api/expenditure-details', { method: 'POST', body: JSON.stringify(body) });
        toast.success('Expenditure recorded');
      }
      setShowForm(false);
      await load();
      if (detail && editingId === detail.id) await openDetail(detail.id);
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
      setPayAmount('');
      toast.success('Payment recorded');
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not record payment');
    } finally {
      setSaving(false);
    }
  }

  async function exportFile(format: 'excel' | 'pdf', kind: 'summary' | 'detailed') {
    try {
      const p = new URLSearchParams(queryString);
      p.delete('page');
      p.delete('limit');
      p.set('format', format);
      p.set('kind', kind);
      const ext = format === 'pdf' ? 'pdf' : 'xls';
      await downloadAuthenticated(`/api/expenditure-details/export?${p.toString()}`, `expenditure-details.${ext}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Export failed');
    }
  }

  function openAsset(a: LinkedAsset) {
    if (a.removed || a.asset_id < 1) return;
    const params = new URLSearchParams();
    params.set('view', String(a.asset_id));
    if (a.company_code) params.set('company', a.company_code);
    params.set('returnTo', '/expenditures?tab=details');
    navigate(`${assetPath(a.asset_category)}?${params.toString()}`);
  }

  const formLocs = locations.filter((l) => !form.company_id || l.company_id === Number(form.company_id));
  const formDepts = departments.filter((d) => !form.company_id || d.company_id === Number(form.company_id));

  return (
    <div className="expd-panel">
      <div className="expd-toolbar">
        <div className="tabs-secondary">
          <button type="button" className={`tab-btn${reportView === 'company' ? ' active' : ''}`} onClick={() => setReportView('company')}>
            Company
          </button>
          <button type="button" className={`tab-btn${reportView === 'monthly' ? ' active' : ''}`} onClick={() => setReportView('monthly')}>
            Monthly
          </button>
          <button type="button" className={`tab-btn${reportView === 'yearly' ? ' active' : ''}`} onClick={() => setReportView('yearly')}>
            Yearly
          </button>
        </div>
        <div className="expd-actions">
          {canEdit ? (
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              Add expenditure
            </button>
          ) : null}
          <button type="button" className="btn btn-soft" onClick={() => void exportFile('excel', 'summary')}>
            Excel summary
          </button>
          <button type="button" className="btn btn-soft" onClick={() => void exportFile('excel', 'detailed')}>
            Excel detailed
          </button>
          <button type="button" className="btn btn-soft" onClick={() => void exportFile('pdf', 'summary')}>
            PDF summary
          </button>
          <button type="button" className="btn btn-soft" onClick={() => void exportFile('pdf', 'detailed')}>
            PDF detailed
          </button>
        </div>
      </div>

      <section className="expd-kpis">
        <article className="card expd-kpi">
          <span>Total Expenditure</span>
          <strong>{formatLkr(summary.total_expenditure)}</strong>
        </article>
        <article className="card expd-kpi">
          <span>Total Invoices</span>
          <strong>{summary.invoice_count}</strong>
        </article>
        <article className="card expd-kpi">
          <span>Paid Amount</span>
          <strong>{formatLkr(summary.paid_amount)}</strong>
        </article>
        <article className="card expd-kpi">
          <span>Pending Amount</span>
          <strong>{formatLkr(summary.pending_amount)}</strong>
        </article>
      </section>

      <section className="card exp2-filters">
        <div className="exp2-filters-row">
          <label className="exp2-field">
            <span>From date</span>
            <input className="input" type="date" min={yearStartIso()} value={fromDate} onChange={(e) => { setFromDate(e.target.value); setPage(1); }} />
          </label>
          <label className="exp2-field">
            <span>To date</span>
            <input className="input" type="date" min={yearStartIso()} value={toDate} onChange={(e) => { setToDate(e.target.value); setPage(1); }} />
          </label>
          {hasGlobalAccess(user) ? (
            <label className="exp2-field">
              <span>Company</span>
              <select className="select" value={company} onChange={(e) => { setCompany(e.target.value); setPage(1); }}>
                {COMPANY_OPTS.map((c) => (
                  <option key={c.id} value={c.id}>{c.label}</option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="exp2-field">
            <span>Branch</span>
            <select className="select" value={locationId} onChange={(e) => { setLocationId(e.target.value); setPage(1); }}>
              <option value="">All branches</option>
              {filterLocs.map((l) => (
                <option key={l.id} value={String(l.id)}>{l.name}</option>
              ))}
            </select>
          </label>
          <label className="exp2-field">
            <span>Department</span>
            <select className="select" value={departmentId} onChange={(e) => { setDepartmentId(e.target.value); setPage(1); }}>
              <option value="">All departments</option>
              {filterDepts.map((d) => (
                <option key={d.id} value={String(d.id)}>{d.name}</option>
              ))}
            </select>
          </label>
          <label className="exp2-field">
            <span>Vendor</span>
            <select className="select" value={vendor} onChange={(e) => { setVendor(e.target.value); setPage(1); }}>
              <option value="">All vendors</option>
              {vendors.map((v) => (
                <option key={v} value={v}>{v}</option>
              ))}
            </select>
          </label>
          <label className="exp2-field">
            <span>Payment status</span>
            <select className="select" value={paymentStatus} onChange={(e) => { setPaymentStatus(e.target.value); setPage(1); }}>
              <option value="">All</option>
              <option value="pending">Pending</option>
              <option value="partially_paid">Partially Paid</option>
              <option value="paid">Done</option>
            </select>
          </label>
          <label className="exp2-field">
            <span>Asset category</span>
            <select className="select" value={assetCategory} onChange={(e) => { setAssetCategory(e.target.value); setPage(1); }}>
              {CATEGORY_OPTS.map((c) => (
                <option key={c.id || 'all'} value={c.id}>{c.label}</option>
              ))}
            </select>
          </label>
          <label className="exp2-field exp2-field--search">
            <span>Search</span>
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
                placeholder="Invoice, PO, vendor, description, asset"
                value={qDraft}
                onChange={(e) => setQDraft(e.target.value)}
              />
              <button type="submit" className="btn btn-soft">Search</button>
            </form>
          </label>
          <div className="exp2-field exp2-field--action">
            <span>&nbsp;</span>
            <div className="expd-presets">
              <button type="button" className="btn btn-soft" onClick={() => { setFromDate(monthStartIso()); setToDate(todayIso()); setPage(1); }}>This month</button>
              <button type="button" className="btn btn-soft" onClick={() => { setFromDate(yearStartIso()); setToDate(todayIso()); setPage(1); }}>This year</button>
            </div>
          </div>
        </div>
      </section>

      {reportView === 'company' ? (
        <section className="card expd-report">
          <h3>Company-wise expenditure</h3>
          <div className="table-wrap">
            <table className="asset-data-table expd-table">
              <thead>
                <tr>
                  <th>Company</th>
                  <th className="expd-num">Invoices</th>
                  <th className="expd-num">Total (Rs.)</th>
                  <th className="expd-num">Paid (Rs.)</th>
                  <th className="expd-num">Pending (Rs.)</th>
                </tr>
              </thead>
              <tbody>
                {byCompany.map((c) => (
                  <tr key={c.company_code}>
                    <td>{c.company_label}</td>
                    <td className="expd-num">{c.invoice_count}</td>
                    <td className="expd-num">{formatLkr(c.total_expenditure)}</td>
                    <td className="expd-num">{formatLkr(c.paid_amount)}</td>
                    <td className="expd-num">{formatLkr(c.pending_amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {reportView === 'monthly' ? (
        <section className="card expd-report">
          <h3>Monthly expenditure</h3>
          <div className="table-wrap">
            <table className="asset-data-table expd-table">
              <thead>
                <tr>
                  <th>Month</th>
                  <th className="expd-num">Invoices</th>
                  <th className="expd-num">Total (Rs.)</th>
                  <th className="expd-num">Paid (Rs.)</th>
                  <th className="expd-num">Pending (Rs.)</th>
                </tr>
              </thead>
              <tbody>
                {monthly.length === 0 ? (
                  <tr><td colSpan={5}>No records in this range.</td></tr>
                ) : monthly.map((m) => (
                  <tr key={m.period}>
                    <td>{m.period}</td>
                    <td className="expd-num">{m.invoices}</td>
                    <td className="expd-num">{formatLkr(m.total)}</td>
                    <td className="expd-num">{formatLkr(m.paid)}</td>
                    <td className="expd-num">{formatLkr(m.pending)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {reportView === 'yearly' ? (
        <section className="card expd-report">
          <h3>Yearly expenditure</h3>
          <div className="table-wrap">
            <table className="asset-data-table expd-table">
              <thead>
                <tr>
                  <th>Year</th>
                  <th className="expd-num">Invoices</th>
                  <th className="expd-num">Total (Rs.)</th>
                  <th className="expd-num">Paid (Rs.)</th>
                  <th className="expd-num">Pending (Rs.)</th>
                  <th>Company split</th>
                </tr>
              </thead>
              <tbody>
                {yearly.length === 0 ? (
                  <tr><td colSpan={6}>No records in this range.</td></tr>
                ) : yearly.map((y) => (
                  <tr key={y.period}>
                    <td>{y.period}</td>
                    <td className="expd-num">{y.invoices}</td>
                    <td className="expd-num">{formatLkr(y.total)}</td>
                    <td className="expd-num">{formatLkr(y.paid)}</td>
                    <td className="expd-num">{formatLkr(y.pending)}</td>
                    <td>
                      {Object.entries(y.by_company || {})
                        .map(([k, v]) => `${k}: ${formatLkr(v)}`)
                        .join(' · ') || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="card">
        {loading ? <LoadingSkeleton /> : null}
        {error ? <ErrorState description={error} onRetry={() => void load()} /> : null}
        {!loading && !error && rows.length === 0 ? (
          <EmptyState title="No expenditure records" description="Register an asset with an invoice number, or add a manual expenditure." />
        ) : null}
        {!loading && !error && rows.length > 0 ? (
          <>
            <div className="table-wrap">
              <table className="asset-data-table expd-table expd-main-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Invoice No</th>
                    <th>Vendor</th>
                    <th>Description</th>
                    <th className="expd-num">Amount (Rs.)</th>
                    <th>Payment Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td>{r.expense_date_display || dash(r.expense_date)}</td>
                      <td className="expd-invoice">{dash(r.invoice_no)}</td>
                      <td>{dash(r.vendor)}</td>
                      <td>{dash(r.description)}</td>
                      <td className="expd-num">{formatLkr(r.amount_lkr)}</td>
                      <td>
                        <span className={`status-badge ${statusTone(r.payment_status)}`}>
                          {r.payment_status_label || 'Pending'}
                        </span>
                      </td>
                      <td className="expd-row-actions">
                        <button type="button" className="btn btn-soft" onClick={() => void openDetail(r.id)}>View</button>
                        {canEdit ? (
                          <button type="button" className="btn btn-soft" onClick={() => void openEdit(r.id)}>Edit</button>
                        ) : null}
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
        title={detail ? `Invoice ${detail.invoice_no || ''}` : 'Expenditure details'}
        eyebrow="Expenditure Details"
        onClose={() => setDetail(null)}
        xwide
      >
        {detailLoading && !detail ? <LoadingSkeleton /> : null}
        {detail ? (
          <div className="expd-detail">
            <section>
              <h4>Purchase information</h4>
              <dl className="expd-dl">
                <div><dt>Purchase Date</dt><dd>{dash(detail.purchase_date_display)}</dd></div>
                <div><dt>User</dt><dd>{dash(detail.user)}</dd></div>
                <div><dt>Company</dt><dd>{dash(detail.company_label)}</dd></div>
                <div><dt>Branch</dt><dd>{dash(detail.branch)}</dd></div>
                <div><dt>Department</dt><dd>{dash(detail.department)}</dd></div>
                <div><dt>Invoice Number</dt><dd>{dash(detail.invoice_no)}</dd></div>
                <div><dt>PO Number</dt><dd>{dash(detail.po_no)}</dd></div>
                <div><dt>Vendor / Shop</dt><dd>{dash(detail.vendor)}</dd></div>
                <div className="expd-span"><dt>Full Description</dt><dd>{dash(detail.full_description || detail.description)}</dd></div>
                <div><dt>Total Amount</dt><dd>{formatLkr(detail.total_amount)}</dd></div>
              </dl>
            </section>
            <section>
              <h4>Payment information</h4>
              <dl className="expd-dl">
                <div><dt>Payment Status</dt><dd><span className={`status-badge ${statusTone(detail.payment_status)}`}>{detail.payment_status_label}</span></dd></div>
                {detail.payment_status !== 'pending' ? (
                  <div><dt>Payment Date</dt><dd>{dash(detail.payment_date_display)}</dd></div>
                ) : null}
                <div><dt>Payment Reference</dt><dd>{dash(detail.payment_reference)}</dd></div>
                <div><dt>Cheque Number</dt><dd>{dash(detail.cheque_no)}</dd></div>
                <div><dt>Paid Amount</dt><dd>{formatLkr(detail.amount_paid_lkr)}</dd></div>
                <div><dt>Balance</dt><dd>{formatLkr(detail.balance_lkr)}</dd></div>
                <div className="expd-span"><dt>Payment Remarks</dt><dd>{dash(detail.payment_remarks)}</dd></div>
              </dl>
              {(detail.payments || []).length > 0 ? (
                <div className="table-wrap">
                  <table className="asset-data-table expd-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th className="expd-num">Amount (Rs.)</th>
                        <th>Reference</th>
                        <th>Cheque</th>
                        <th>Remarks</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(detail.payments || []).map((p) => (
                        <tr key={p.id}>
                          <td>{dash(p.paid_on_display)}</td>
                          <td className="expd-num">{formatLkr(p.amount_lkr)}</td>
                          <td>{dash(p.payment_reference)}</td>
                          <td>{dash(p.cheque_no)}</td>
                          <td>{dash(p.remarks)}</td>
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
                  <label>Remarks<input className="input" value={payRemarks} onChange={(e) => setPayRemarks(e.target.value)} /></label>
                  <button type="submit" className="btn btn-primary" disabled={saving}>Record payment</button>
                </form>
              ) : null}
            </section>
            <section>
              <h4>Linked assets</h4>
              {(detail.assets || []).length === 0 ? (
                <p className="muted">No assets linked to this invoice.</p>
              ) : (
                <div className="table-wrap">
                  <table className="asset-data-table expd-table">
                    <thead>
                      <tr>
                        <th>Asset Name</th>
                        <th>Category</th>
                        <th>Brand</th>
                        <th>Model</th>
                        <th>Serial Number</th>
                        <th>Company</th>
                        <th>Branch</th>
                        <th>Assigned Employee</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(detail.assets || []).map((a) => (
                        <tr key={`${a.asset_category}-${a.asset_id}-${a.asset_tag}`}>
                          <td>
                            {a.removed ? (
                              dash(a.asset_name)
                            ) : (
                              <button type="button" className="linkish" onClick={() => openAsset(a)}>
                                {dash(a.asset_name)}
                              </button>
                            )}
                          </td>
                          <td>{dash(a.asset_category)}</td>
                          <td>{dash(a.brand)}</td>
                          <td>{dash(a.model)}</td>
                          <td>{dash(a.serial_number)}</td>
                          <td>{dash(a.company)}</td>
                          <td>{dash(a.branch)}</td>
                          <td>{dash(a.assigned_employee)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
            <section>
              <h4>Additional information</h4>
              <dl className="expd-dl">
                <div className="expd-span"><dt>General Remarks</dt><dd>{dash(detail.remarks)}</dd></div>
                <div><dt>Created By</dt><dd>{dash(detail.created_by)}</dd></div>
                <div><dt>Created Date</dt><dd>{fmtWhen(detail.created_at)}</dd></div>
                <div><dt>Last Updated By</dt><dd>{dash(detail.updated_by)}</dd></div>
                <div><dt>Last Updated Date</dt><dd>{fmtWhen(detail.updated_at)}</dd></div>
              </dl>
            </section>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={showForm}
        title={editingId ? 'Edit expenditure' : 'Add expenditure'}
        eyebrow="Expenditure Details"
        onClose={() => { if (!saving) setShowForm(false); }}
        wide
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
            <select className="select" required value={form.company_id} onChange={(e) => setForm({ ...form, company_id: e.target.value, location_id: '', department_id: '' })}>
              <option value="">Select company</option>
              {companies.map((c) => (
                <option key={c.id} value={String(c.id)}>{c.code === 'IT' ? 'ITL' : c.short_name || c.code}</option>
              ))}
            </select>
          </label>
          <label>Invoice Number<input className="input" required value={form.invoice_no} onChange={(e) => setForm({ ...form, invoice_no: e.target.value })} /></label>
          <label>Vendor<input className="input" required value={form.vendor} onChange={(e) => setForm({ ...form, vendor: e.target.value })} /></label>
          <label className="expd-span">Description<input className="input" required value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
          <label>Amount (Rs.)<input className="input" type="number" min="0" step="0.01" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></label>
          <label>PO Number<input className="input" value={form.po_no} onChange={(e) => setForm({ ...form, po_no: e.target.value })} /></label>
          <label>User<input className="input" value={form.user} onChange={(e) => setForm({ ...form, user: e.target.value })} /></label>
          <label>Branch
            <select className="select" value={form.location_id} onChange={(e) => setForm({ ...form, location_id: e.target.value })}>
              <option value="">—</option>
              {formLocs.map((l) => <option key={l.id} value={String(l.id)}>{l.name}</option>)}
            </select>
          </label>
          <label>Department
            <select className="select" value={form.department_id} onChange={(e) => setForm({ ...form, department_id: e.target.value })}>
              <option value="">—</option>
              {formDepts.map((d) => <option key={d.id} value={String(d.id)}>{d.name}</option>)}
            </select>
          </label>
          <label>Payment status
            <select className="select" value={form.payment_status} onChange={(e) => setForm({ ...form, payment_status: e.target.value })}>
              <option value="pending">Pending</option>
              <option value="partially_paid">Partially Paid</option>
              <option value="paid">Done</option>
            </select>
          </label>
          {form.payment_status !== 'pending' ? (
            <label>Payment date<input className="input" type="date" min={yearStartIso()} required={form.payment_status === 'paid'} value={form.payment_date} onChange={(e) => setForm({ ...form, payment_date: e.target.value })} /></label>
          ) : null}
          <label>Payment reference<input className="input" value={form.payment_reference} onChange={(e) => setForm({ ...form, payment_reference: e.target.value })} /></label>
          <label>Cheque number<input className="input" value={form.cheque_no} onChange={(e) => setForm({ ...form, cheque_no: e.target.value })} /></label>
          <label className="expd-span">Payment remarks<input className="input" value={form.payment_remarks} onChange={(e) => setForm({ ...form, payment_remarks: e.target.value })} /></label>
          <label className="expd-span">Remarks<input className="input" value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} /></label>
          <label className="expd-check">
            <input type="checkbox" checked={form.invoice_total_locked} onChange={(e) => setForm({ ...form, invoice_total_locked: e.target.checked })} />
            Keep this invoice total (do not replace it with the sum of linked asset amounts)
          </label>
        </form>
      </Modal>
    </div>
  );
}
