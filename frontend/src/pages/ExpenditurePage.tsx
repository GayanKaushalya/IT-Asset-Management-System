import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { canManageAssets, canViewExpenditure, hasGlobalAccess } from '../auth/permissions';
import ExpenditureDetailsPanel from './ExpenditureDetailsPanel';
import PageHeader from '../components/ui/PageHeader';
import { EmptyState, ErrorState, LoadingSkeleton } from '../components/ui/EmptyState';
import { Modal } from '../components/ui/Modal';
import { useToast } from '../components/ui/Toast';
import PaginationBar from '../components/ui/PaginationBar';
import TableSettingsMenu, { normalizePageSize, type PageSize } from '../components/ui/TableSettingsMenu';
import { api, downloadAuthenticated } from '../services/client';
import { getOrgMeta, type MetaCompany, type MetaDepartment, type MetaLocation } from '../services/metaCache';
import { formatLkr } from './expenditureTypes';
import { DATE_INPUT_MIN as DATE_MIN } from '../lib/dateInput';

const EXP_FILTERS_KEY = 'itams.exp.filters';

type ManualExpense = {
  id: number;
  reference_no?: string;
  expense_date?: string;
  company_id?: number | null;
  company_code?: string;
  company_short?: string;
  department_id?: number | null;
  department_name?: string;
  supplier_name?: string | null;
  supplier_display?: string | null;
  invoice_no?: string | null;
  total_lkr?: number;
  expense_category?: string | null;
  remarks?: string | null;
  items_short?: string | null;
  items_preview?: string | null;
  attachment_count?: number;
  line_items?: {
    item_name?: string;
    item_type?: string;
    quantity?: number;
    unit_price_lkr?: number;
    line_total_lkr?: number;
  }[];
  attachments?: {
    id: number;
    original_name?: string;
    file_name?: string;
    doc_type?: string;
  }[];
};

const EXPENSE_ATTACH_EXT = ['pdf', 'doc', 'docx', 'png', 'jpg', 'jpeg', 'webp'];
const EXPENSE_ATTACH_MAX = 5;
const EXPENSE_ATTACH_BYTES = 25 * 1024 * 1024;

function expenseAttachExt(name: string): string {
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
}

function formatAttachSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

async function uploadExpenseAttachments(expenseId: number, files: File[]): Promise<number> {
  let n = 0;
  for (const file of files.slice(0, EXPENSE_ATTACH_MAX)) {
    const body = new FormData();
    body.append('file', file);
    body.append('doc_type', 'other');
    await api(`/api/expenditures/${expenseId}/attachments`, { method: 'POST', body });
    n += 1;
  }
  return n;
}

const EXPENSE_TYPES = [
  { value: 'other', label: 'Other' },
  { value: 'accessories', label: 'Accessories' },
  { value: 'software', label: 'Software' },
  { value: 'internet', label: 'Internet' },
  { value: 'repairs', label: 'Repairs' },
  { value: 'maintenance', label: 'Maintenance' },
  { value: 'cloud', label: 'Cloud' },
  { value: 'subscription', label: 'Subscription' },
  { value: 'networking', label: 'Networking' },
  { value: 'monitor', label: 'Monitor' },
  { value: 'printer', label: 'Printer' },
  { value: 'laptop', label: 'Laptop' },
  { value: 'mobile_phone', label: 'Mobile phone' },
  { value: 'desktop_pc', label: 'Desktop PC' },
];

const PAGE_SIZE_KEY = 'itams.expenditure.pageSize';

function readStoredPageSize(): PageSize {
  try {
    return normalizePageSize(localStorage.getItem(PAGE_SIZE_KEY), 10);
  } catch {
    return 10;
  }
}

type SpendRow = {
  asset_category: string;
  asset_id: number;
  asset_tag: string;
  item_name: string;
  item_type: string;
  brand?: string | null;
  model?: string | null;
  purchase_amount_lkr: number;
  purchase_date: string | null;
  acquired_date: string | null;
  invoice_no?: string | null;
  company_code?: string | null;
  company_label?: string | null;
  location_name?: string | null;
  department_name?: string | null;
  staff_name?: string | null;
};

type SpendSummary = {
  total_spend: number;
  asset_count: number;
  with_price_count: number;
  by_company: {
    company_code: string;
    company_label: string;
    asset_count: number;
    total_spend: number;
  }[];
  by_category: {
    asset_category: string;
    item_type: string;
    asset_count: number;
    total_spend: number;
  }[];
};

type AssetCategoryFilter = 'all' | 'laptop' | 'mobile_phone' | 'pc' | 'other' | 'manual';

type ExpFiltersSnapshot = {
  fromDate: string;
  toDate: string;
  company: string;
  locationId: string;
  departmentId: string;
  category: AssetCategoryFilter;
  q: string;
  page: number;
  pageSize: PageSize;
};

function readExpFilters(): Partial<ExpFiltersSnapshot> | null {
  try {
    const raw = sessionStorage.getItem(EXP_FILTERS_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<ExpFiltersSnapshot>;
  } catch {
    return null;
  }
}

function writeExpFilters(snap: ExpFiltersSnapshot): void {
  try {
    sessionStorage.setItem(EXP_FILTERS_KEY, JSON.stringify(snap));
  } catch {
    /* ignore */
  }
}

const CATEGORY_CARDS: {
  key: AssetCategoryFilter;
  label: string;
  tone: string;
  badge: string;
  badgeTone: string;
}[] = [
  { key: 'laptop', label: 'Laptops', tone: 'blue', badge: 'Spend', badgeTone: 'green' },
  { key: 'mobile_phone', label: 'Mobile phones', tone: 'green', badge: 'Spend', badgeTone: 'blue' },
  { key: 'pc', label: 'PCs', tone: 'slate', badge: 'New', badgeTone: 'slate' },
  { key: 'other', label: 'Other assets', tone: 'purple', badge: 'IT', badgeTone: 'purple' },
  { key: 'manual', label: 'Manual expenses', tone: 'orange', badge: 'Ledger', badgeTone: 'orange' },
  { key: 'all', label: 'Total purchases', tone: 'cyan', badge: 'Period', badgeTone: 'cyan' },
];

const COMPANY_TABS: { id: string; label: string }[] = [
  { id: 'ALL', label: 'All' },
  { id: 'IT', label: 'ITL' },
  { id: 'IMS', label: 'IMS' },
  { id: 'ISP', label: 'ISP' },
];

function categoryCardLabel(key: AssetCategoryFilter): string {
  return CATEGORY_CARDS.find((c) => c.key === key)?.label ?? 'Purchases';
}

function normalizeCompanyCode(code?: string | null): string {
  const c = (code || '').toUpperCase();
  if (c === 'ITL') return 'IT';
  return c;
}

function sameCompany(a?: string | null, b?: string | null): boolean {
  return normalizeCompanyCode(a) === normalizeCompanyCode(b);
}

function monthStartIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function emptyExpenseForm() {
  return {
    company_id: '',
    department_id: '',
    expense_date: todayIso(),
    item_name: '',
    amount: '',
    item_type: 'other',
    supplier_name: '',
    invoice_no: '',
    remarks: '',
  };
}

function allFromIso(): string {
  return DATE_MIN;
}

function yearStartIso(): string {
  return `${new Date().getFullYear()}-01-01`;
}

function companyDisplay(code?: string | null, label?: string | null): string {
  if ((code || '').toUpperCase() === 'IT') return 'ITL';
  return label || code || '—';
}

function companyTone(code?: string | null): 'itl' | 'ims' | 'isp' | 'neutral' {
  const c = (code || '').toUpperCase();
  if (c === 'IT' || c === 'ITL') return 'itl';
  if (c === 'IMS') return 'ims';
  if (c === 'ISP') return 'isp';
  return 'neutral';
}

function itemTitle(r: SpendRow): string {
  const bm = [r.brand, r.model].filter(Boolean).join(' ').trim();
  if (bm) return bm;
  return r.item_name || r.asset_tag || 'Item';
}

function itemSubtitle(r: SpendRow): string {
  const title = itemTitle(r);
  if (r.asset_tag && r.asset_tag !== title) return r.asset_tag;
  if (r.model && title !== r.model) return String(r.model);
  return r.item_name && r.item_name !== title ? r.item_name : '';
}

function IconLaptop({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M2 20h20" />
    </svg>
  );
}

function IconPhone({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="7" y="2" width="10" height="20" rx="2.5" />
      <path d="M11 18h2" />
    </svg>
  );
}

function IconPc({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="3" y="3" width="18" height="13" rx="1.5" />
      <path d="M8 21h8M12 16v5" />
    </svg>
  );
}

function IconOther({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
      <path d="M3.3 7L12 12l8.7-5M12 12v10" />
    </svg>
  );
}

function categoryIcon(category: string, size = 16) {
  if (category === 'mobile_phone') return <IconPhone size={size} />;
  if (category === 'pc') return <IconPc size={size} />;
  if (category === 'other') return <IconOther size={size} />;
  return <IconLaptop size={size} />;
}

function categoryIconClass(category: string): string {
  if (category === 'mobile_phone') return 'is-phone';
  if (category === 'pc') return 'is-pc';
  if (category === 'other') return 'is-other';
  return 'is-laptop';
}

function IconSearch() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.5-3.5" />
    </svg>
  );
}

function IconCalc() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="4" y="2" width="16" height="20" rx="2" />
      <path d="M8 6h8M8 11h2M12 11h2M16 11h0M8 15h2M12 15h2M16 15h0M8 19h2M12 19h2M16 19h0" />
    </svg>
  );
}

function assetPathForCategory(category: string): string {
  if (category === 'mobile_phone') return '/assets/mobile-phones';
  if (category === 'laptop') return '/assets/laptop';
  // Newly purchased PCs live in the pcs table; /assets/pc redirects and drops ?view=
  if (category === 'pc') return '/assets/all';
  if (category === 'other') return '/assets/others';
  return '/assets/laptop';
}

function manualItemLabel(ex: ManualExpense): string {
  return (
    ex.items_short ||
    ex.line_items?.[0]?.item_name ||
    ex.expense_category ||
    ex.remarks ||
    'Expense'
  );
}

export default function ExpenditurePage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const canAddExpense = canManageAssets(user);
  const canSeeDetails = canViewExpenditure(user);
  const expTab = canSeeDetails && searchParams.get('tab') === 'details' ? 'details' : 'overview';
  const [companies, setCompanies] = useState<MetaCompany[]>([]);
  const [locations, setLocations] = useState<MetaLocation[]>([]);
  const [departments, setDepartments] = useState<MetaDepartment[]>([]);

  const savedFilters = useMemo(() => readExpFilters(), []);
  const [fromDate, setFromDate] = useState(() => savedFilters?.fromDate || monthStartIso());
  const [toDate, setToDate] = useState(() => savedFilters?.toDate || todayIso());
  const [company, setCompany] = useState(() => savedFilters?.company || 'ALL');
  const [locationId, setLocationId] = useState(() => savedFilters?.locationId || '');
  const [departmentId, setDepartmentId] = useState(() => savedFilters?.departmentId || '');
  const [showAddExpense, setShowAddExpense] = useState(false);
  const [editingExpenseId, setEditingExpenseId] = useState<number | null>(null);
  const [viewExpense, setViewExpense] = useState<ManualExpense | null>(null);
  const [viewExpenseLoading, setViewExpenseLoading] = useState(false);
  const [savingExpense, setSavingExpense] = useState(false);
  const [expenseForm, setExpenseForm] = useState(emptyExpenseForm);
  const [pendingExpenseFiles, setPendingExpenseFiles] = useState<File[]>([]);
  const [attachDragOver, setAttachDragOver] = useState(false);
  const expenseFileInputRef = useRef<HTMLInputElement>(null);
  /** All manuals in range (for company totals); list filters by company client-side. */
  const [manualAll, setManualAll] = useState<ManualExpense[]>([]);

  const expenseDepartments = useMemo(() => {
    if (!expenseForm.company_id) return departments;
    return departments.filter((d) => Number(d.company_id) === Number(expenseForm.company_id));
  }, [departments, expenseForm.company_id]);
  const [category, setCategory] = useState<AssetCategoryFilter>(() => {
    const c = savedFilters?.category;
    return c === 'laptop' || c === 'mobile_phone' || c === 'pc' || c === 'other' || c === 'manual' || c === 'all'
      ? c
      : 'all';
  });
  const [q, setQ] = useState(() => savedFilters?.q || '');

  const [rows, setRows] = useState<SpendRow[]>([]);
  const [summary, setSummary] = useState<SpendSummary | null>(null);
  /** Always all sub-companies for the tab cards (not narrowed by selected company). */
  const [companyCards, setCompanyCards] = useState<SpendSummary['by_company']>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(() => Math.max(1, Number(savedFilters?.page) || 1));
  const [pageSize, setPageSize] = useState<PageSize>(() =>
    normalizePageSize(savedFilters?.pageSize != null ? String(savedFilters.pageSize) : null, readStoredPageSize()),
  );

  const manualExpenses = useMemo(() => {
    if (company === 'ALL') return manualAll;
    return manualAll.filter((ex) => sameCompany(ex.company_code, company));
  }, [manualAll, company]);

  const categoryCounts = useMemo(() => {
    const counts: Record<AssetCategoryFilter, number> = {
      all: 0,
      laptop: 0,
      mobile_phone: 0,
      pc: 0,
      other: 0,
      manual: manualExpenses.length,
    };
    for (const r of rows) {
      const key = r.asset_category as AssetCategoryFilter;
      if (key === 'laptop' || key === 'mobile_phone' || key === 'pc' || key === 'other') {
        counts[key] += 1;
      }
    }
    counts.all = rows.length + manualExpenses.length;
    return counts;
  }, [rows, manualExpenses]);

  const categorySpend = useMemo(() => {
    const spend: Record<AssetCategoryFilter, number> = {
      all: 0,
      laptop: 0,
      mobile_phone: 0,
      pc: 0,
      other: 0,
      manual: 0,
    };
    for (const r of rows) {
      const amt = Number(r.purchase_amount_lkr) || 0;
      spend.all += amt;
      const key = r.asset_category as AssetCategoryFilter;
      if (key === 'laptop' || key === 'mobile_phone' || key === 'pc' || key === 'other') {
        spend[key] += amt;
      }
    }
    for (const ex of manualExpenses) {
      const amt = Number(ex.total_lkr) || 0;
      spend.manual += amt;
      spend.all += amt;
    }
    return spend;
  }, [rows, manualExpenses]);

  /** Inventory company cards + manual ledger spend. */
  const companyCardsMerged = useMemo(() => {
    const base = companyCards.length > 0 ? companyCards : summary?.by_company ?? [];
    const map = new Map<
      string,
      { company_code: string; company_label: string; asset_count: number; total_spend: number }
    >();
    for (const co of base) {
      const code = normalizeCompanyCode(co.company_code) || co.company_code || '—';
      map.set(code, {
        company_code: code,
        company_label: companyDisplay(co.company_code, co.company_label),
        asset_count: Number(co.asset_count) || 0,
        total_spend: Number(co.total_spend) || 0,
      });
    }
    for (const ex of manualAll) {
      const code = normalizeCompanyCode(ex.company_code) || '—';
      const amt = Number(ex.total_lkr) || 0;
      const existing = map.get(code);
      if (existing) {
        existing.total_spend += amt;
        existing.asset_count += 1;
      } else {
        map.set(code, {
          company_code: code,
          company_label: companyDisplay(ex.company_code, ex.company_short),
          asset_count: 1,
          total_spend: amt,
        });
      }
    }
    const order = ['IT', 'IMS', 'ISP'];
    return [...map.values()]
      .map((c) => ({ ...c, total_spend: Math.round(c.total_spend * 100) / 100 }))
      .sort((a, b) => {
        const ai = order.indexOf(normalizeCompanyCode(a.company_code));
        const bi = order.indexOf(normalizeCompanyCode(b.company_code));
        const ao = ai === -1 ? 99 : ai;
        const bo = bi === -1 ? 99 : bi;
        if (ao !== bo) return ao - bo;
        return a.company_label.localeCompare(b.company_label);
      });
  }, [companyCards, summary, manualAll]);

  const filteredRows = useMemo(() => {
    if (category === 'all' || category === 'manual') return rows;
    return rows.filter((r) => r.asset_category === category);
  }, [rows, category]);

  useEffect(() => {
    void getOrgMeta().then((m) => {
      setCompanies(m.companies.filter((c) => ['IT', 'IMS', 'ISP'].includes(c.code)));
      setLocations(m.locations);
      setDepartments(m.departments);
    });
  }, []);

  const filterLocs = useMemo(() => {
    if (company === 'ALL') return locations;
    const code = normalizeCompanyCode(company);
    const co = companies.find((c) => c.code === code);
    if (!co) return locations;
    return locations.filter((l) => Number(l.company_id) === Number(co.id));
  }, [locations, companies, company]);

  const filterDeps = useMemo(() => {
    if (company === 'ALL') return departments;
    const code = normalizeCompanyCode(company);
    const co = companies.find((c) => c.code === code);
    if (!co) return departments;
    return departments.filter((d) => Number(d.company_id) === Number(co.id));
  }, [departments, companies, company]);

  function selectCompany(next: string) {
    const code = normalizeCompanyCode(next) || 'ALL';
    setCompany(code === '' ? 'ALL' : code);
    setLocationId('');
    setDepartmentId('');
    setCategory('all');
  }

  function clearFilters() {
    setQ('');
    setCategory('all');
    setLocationId('');
    setDepartmentId('');
    setCompany('ALL');
    setPage(1);
  }

  const loadManualExpenses = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      params.set('from_date', fromDate);
      params.set('to_date', toDate);
      params.set('limit', '100');
      if (locationId) params.set('location_id', locationId);
      if (departmentId) params.set('department_id', departmentId);
      if (q.trim()) params.set('q', q.trim());
      // Load all companies so sub-company totals include manuals; filter list client-side.
      const res = await api<{ data: ManualExpense[] }>(`/api/expenditures?${params.toString()}`);
      setManualAll(res.data ?? []);
    } catch {
      setManualAll([]);
    }
  }, [fromDate, toDate, locationId, departmentId, q]);

  const load = useCallback(async () => {
    if (!fromDate || !toDate) {
      setError('Choose a From date and a To date');
      setLoading(false);
      return;
    }
    if (fromDate > toDate) {
      setError('From date cannot be later than To date');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const base = new URLSearchParams();
      base.set('from_date', fromDate);
      base.set('to_date', toDate);
      if (locationId) base.set('location_id', locationId);
      if (departmentId) base.set('department_id', departmentId);
      if (q.trim()) base.set('q', q.trim());

      const filtered = new URLSearchParams(base);
      const companyCode = normalizeCompanyCode(company);
      if (companyCode && companyCode !== 'ALL') filtered.set('company', companyCode);

      const filteredReq = api<{ data: SpendRow[]; summary: SpendSummary }>(
        `/api/expenditures/inventory-spend?${filtered.toString()}`,
      );
      // Keep every sub-company card visible while a company tab is selected
      const cardsReq =
        companyCode && companyCode !== 'ALL'
          ? api<{ data: SpendRow[]; summary: SpendSummary }>(
              `/api/expenditures/inventory-spend?${base.toString()}`,
            )
          : null;

      const [res, cardsRes] = await Promise.all([filteredReq, cardsReq, loadManualExpenses()]);
      setRows(res.data ?? []);
      setSummary(res.summary ?? null);
      setCompanyCards((cardsRes ?? res).summary?.by_company ?? []);
      setPage(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to calculate expenditure');
      setRows([]);
      setSummary(null);
      setCompanyCards([]);
      setPage(1);
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, company, locationId, departmentId, q, loadManualExpenses]);

  function openAddExpense() {
    const code = normalizeCompanyCode(company);
    const co =
      code && code !== 'ALL' ? companies.find((c) => c.code === code) : companies[0];
    setEditingExpenseId(null);
    setExpenseForm({
      ...emptyExpenseForm(),
      company_id: co ? String(co.id) : '',
      department_id: departmentId || '',
    });
    setPendingExpenseFiles([]);
    setAttachDragOver(false);
    setShowAddExpense(true);
  }

  async function openManualView(ex: ManualExpense) {
    setViewExpenseLoading(true);
    setViewExpense(ex);
    try {
      const res = await api<{ data: ManualExpense }>(`/api/expenditures/${ex.id}`);
      setViewExpense({ ...ex, ...(res.data ?? {}) });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not load expense');
    } finally {
      setViewExpenseLoading(false);
    }
  }

  function openEditExpense(ex: ManualExpense) {
    const line = ex.line_items?.[0];
    const amount =
      line?.line_total_lkr != null
        ? String(line.line_total_lkr)
        : ex.total_lkr != null
          ? String(ex.total_lkr)
          : '';
    setEditingExpenseId(ex.id);
    setExpenseForm({
      company_id: ex.company_id != null ? String(ex.company_id) : '',
      department_id: ex.department_id != null ? String(ex.department_id) : '',
      expense_date: (ex.expense_date || todayIso()).toString().slice(0, 10),
      item_name: line?.item_name || manualItemLabel(ex),
      amount,
      item_type: line?.item_type || ex.expense_category || 'other',
      supplier_name: ex.supplier_name || ex.supplier_display || '',
      invoice_no: ex.invoice_no || '',
      remarks: ex.remarks || '',
    });
    setPendingExpenseFiles([]);
    setAttachDragOver(false);
    setViewExpense(null);
    setShowAddExpense(true);
  }

  function addExpenseFiles(incoming: FileList | File[] | null) {
    if (!incoming) return;
    const list = Array.from(incoming);
    const room = EXPENSE_ATTACH_MAX - pendingExpenseFiles.length;
    if (room <= 0) {
      toast.error(`Maximum of ${EXPENSE_ATTACH_MAX} attachments`);
      return;
    }
    const accepted: File[] = [];
    for (const file of list) {
      if (accepted.length >= room) break;
      const ext = expenseAttachExt(file.name);
      if (!EXPENSE_ATTACH_EXT.includes(ext)) {
        toast.error(`Not allowed: ${file.name}. Use PDF, DOC, DOCX, PNG, JPG, or WEBP`);
        continue;
      }
      if (file.size <= 0 || file.size > EXPENSE_ATTACH_BYTES) {
        toast.error(`${file.name} must be under 25 MB`);
        continue;
      }
      accepted.push(file);
    }
    if (accepted.length > 0) {
      setPendingExpenseFiles((prev) => [...prev, ...accepted].slice(0, EXPENSE_ATTACH_MAX));
    }
  }

  async function submitExpense(e: FormEvent) {
    e.preventDefault();
    if (!expenseForm.company_id) {
      toast.error('Company is required');
      return;
    }
    if (!expenseForm.department_id) {
      toast.error('Department is required');
      return;
    }
    if (!expenseForm.expense_date) {
      toast.error('Expense date is required');
      return;
    }
    const itemName = expenseForm.item_name.trim();
    if (!itemName) {
      toast.error('Item / description is required');
      return;
    }
    const amount = Number(String(expenseForm.amount).replace(/,/g, ''));
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error('Enter a valid amount greater than zero');
      return;
    }
    setSavingExpense(true);
    try {
      const payload = {
        company_id: Number(expenseForm.company_id),
        department_id: Number(expenseForm.department_id),
        expense_date: expenseForm.expense_date,
        supplier_name: expenseForm.supplier_name.trim() || null,
        invoice_no: expenseForm.invoice_no.trim() || null,
        expense_category: expenseForm.item_type || 'other',
        remarks: expenseForm.remarks.trim() || null,
        payment_status: 'paid',
        approval_status: 'approved',
        amount_paid_lkr: amount,
        lines: [
          {
            item_name: itemName,
            item_type: expenseForm.item_type || 'other',
            quantity: 1,
            unit_price_lkr: amount,
          },
        ],
      };
      let expenseId = editingExpenseId;
      if (editingExpenseId != null) {
        await api(`/api/expenditures/${editingExpenseId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      } else {
        const created = await api<{ data?: { id?: number } }>('/api/expenditures', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        expenseId = Number(created?.data?.id ?? 0) || null;
      }
      let attachNote = '';
      if (expenseId != null && expenseId > 0 && pendingExpenseFiles.length > 0) {
        try {
          const n = await uploadExpenseAttachments(expenseId, pendingExpenseFiles);
          attachNote = n > 0 ? ` ${n} file${n === 1 ? '' : 's'} attached.` : '';
        } catch (attachErr) {
          attachNote = ' (expense saved; some attachments failed to upload)';
          toast.error(
            attachErr instanceof Error ? attachErr.message : 'Attachment upload failed',
          );
        }
      }
      toast.success(
        editingExpenseId != null ? `Expense updated.${attachNote}` : `Expense added.${attachNote}`,
      );
      setShowAddExpense(false);
      setEditingExpenseId(null);
      setExpenseForm(emptyExpenseForm());
      setPendingExpenseFiles([]);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save expense');
    } finally {
      setSavingExpense(false);
    }
  }

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setPage(1);
  }, [category]);

  // Keep filters warm so returning from an asset detail restores the same period/list.
  useEffect(() => {
    writeExpFilters({
      fromDate,
      toDate,
      company,
      locationId,
      departmentId,
      category,
      q,
      page,
      pageSize,
    });
  }, [fromDate, toDate, company, locationId, departmentId, category, q, page, pageSize]);

  const listRows = category === 'manual' ? [] : filteredRows;
  const totalPages = Math.max(1, Math.ceil(listRows.length / pageSize) || 1);
  const safePage = Math.min(Math.max(1, page), totalPages);
  const pageRows = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return listRows.slice(start, start + pageSize);
  }, [listRows, safePage, pageSize]);
  const rangeFrom = listRows.length === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const rangeTo = Math.min(safePage * pageSize, listRows.length);
  const showManualSection = category === 'all' || category === 'manual';
  const showPurchaseSection = category !== 'manual';
  const periodHint = `${fromDate} → ${toDate}`;

  function changePageSize(size: PageSize) {
    setPageSize(size);
    setPage(1);
    try {
      localStorage.setItem(PAGE_SIZE_KEY, String(size));
    } catch {
      /* ignore */
    }
  }

  function presetRange(kind: 'month' | 'year' | 'all') {
    if (kind === 'month') {
      setFromDate(monthStartIso());
      setToDate(todayIso());
    } else if (kind === 'year') {
      setFromDate(yearStartIso());
      setToDate(todayIso());
    } else {
      setFromDate(allFromIso());
      setToDate(todayIso());
    }
  }

  function openAssetView(r: SpendRow) {
    // Keep date range / filters when Assets closes and returns here.
    writeExpFilters({
      fromDate,
      toDate,
      company,
      locationId,
      departmentId,
      category,
      q,
      page,
      pageSize,
    });
    const path = assetPathForCategory(r.asset_category);
    const params = new URLSearchParams();
    params.set('view', String(r.asset_id));
    if (r.company_code) params.set('company', r.company_code);
    params.set('returnTo', '/expenditures');
    navigate(`${path}?${params.toString()}`);
  }

  return (
    <main className="page exp2-page">
      <PageHeader
        eyebrow="Finance & Procurement"
        title="IT Expenditure"
        subtitle={
          expTab === 'details'
            ? 'Invoice register for IT purchases. Records are created automatically when an asset is saved with an invoice number.'
            : 'Spend from all asset tabs (laptops, phones, PCs, other). Date = Acquired On; amount from Assets. Add manual expenses with company and department.'
        }
        actions={
          expTab === 'overview' && canAddExpense ? (
            <button type="button" className="btn btn-primary" onClick={openAddExpense}>
              Add Expense
            </button>
          ) : null
        }
      />

      {canSeeDetails ? (
        <div className="tabs-secondary" style={{ marginBottom: '0.85rem' }}>
          <button
            type="button"
            className={`tab-btn${expTab === 'overview' ? ' active' : ''}`}
            onClick={() => setSearchParams({})}
          >
            Overview
          </button>
          <button
            type="button"
            className={`tab-btn${expTab === 'details' ? ' active' : ''}`}
            onClick={() => setSearchParams({ tab: 'details' })}
          >
            Expenditure Details
          </button>
        </div>
      ) : null}

      {expTab === 'details' ? <ExpenditureDetailsPanel /> : (
      <>
      {hasGlobalAccess(user) ? (
        <div className="tabs-secondary company-tabs-row" style={{ marginBottom: '0.85rem' }}>
          {COMPANY_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`tab-btn${
                (tab.id === 'ALL' ? company === 'ALL' : sameCompany(company, tab.id)) ? ' active' : ''
              }`}
              onClick={() => selectCompany(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      ) : null}

      <section className="card exp2-filters">
        <div className="exp2-filters-row">
          <label className="exp2-field">
            <span>From date</span>
            <input
              className="input"
              type="date"
              min={DATE_MIN}
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
            />
          </label>
          <label className="exp2-field">
            <span>To date</span>
            <input
              className="input"
              type="date"
              min={DATE_MIN}
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
            />
          </label>
          <label className="exp2-field">
            <span>Branch / location</span>
            <select className="select" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">All locations</option>
              {filterLocs.map((l) => (
                <option key={l.id} value={String(l.id)}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          <label className="exp2-field">
            <span>Department</span>
            <select className="select" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">All departments</option>
              {filterDeps.map((d) => (
                <option key={d.id} value={String(d.id)}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <label className="exp2-field exp2-field--search">
            <span>Search</span>
            <div className="exp2-search">
              <IconSearch />
              <input
                className="input"
                value={q}
                placeholder="e.g. name, serial, staff…"
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void load();
                }}
              />
            </div>
          </label>
          <div className="exp2-field exp2-field--action">
            <span>&nbsp;</span>
            <div className="exp2-filter-actions">
              <button
                type="button"
                className="btn btn-soft"
                disabled={
                  !q &&
                  category === 'all' &&
                  !locationId &&
                  !departmentId &&
                  company === 'ALL'
                }
                onClick={clearFilters}
              >
                Clear search / filters
              </button>
              <button type="button" className="btn btn-primary exp2-calc" onClick={() => void load()}>
                <IconCalc /> Refresh
              </button>
            </div>
          </div>
        </div>
      </section>

      {loading ? <LoadingSkeleton /> : null}
      {error ? <ErrorState title="Could not calculate" description={error} /> : null}

      {!loading && !error ? (
        <section className="branch-stat-row no-print" aria-label="Expenditure category counts">
          {CATEGORY_CARDS.map((card) => {
            const value = categoryCounts[card.key] ?? 0;
            const spend = categorySpend[card.key] ?? 0;
            const active = category === card.key;
            return (
              <button
                key={card.key}
                type="button"
                className={`branch-stat-card tone-${card.tone}${active ? ' is-active' : ''}`}
                onClick={() => setCategory(card.key)}
                title={`Show ${card.label.toLowerCase()}`}
              >
                <div className="branch-stat-top">
                  <span className="branch-stat-label">{card.label}</span>
                  <span className={`branch-stat-badge tone-${card.badgeTone}`}>{card.badge}</span>
                </div>
                <strong className="branch-stat-value">{value}</strong>
                <span className="branch-stat-hint">
                  {formatLkr(spend)} · click to list
                </span>
              </button>
            );
          })}
        </section>
      ) : null}

      {!loading && (summary || companyCardsMerged.length > 0) ? (
        <section className="exp2-company-block">
          <div className="exp2-company-title">
            Count &amp; spend by sub-company (purchases + manual) · {periodHint}
          </div>
          <div className="exp2-company-row">
            <div className="exp2-company-cards">
              {companyCardsMerged.map((co) => {
                const tone = companyTone(co.company_code);
                const active = sameCompany(company, co.company_code);
                return (
                  <button
                    key={co.company_code || co.company_label}
                    type="button"
                    className={`card exp2-co-card${active ? ' is-active' : ''}`}
                    title={
                      active
                        ? 'Show all companies'
                        : `Filter to ${companyDisplay(co.company_code, co.company_label)}`
                    }
                    onClick={() => {
                      if (active) selectCompany('ALL');
                      else selectCompany(co.company_code);
                    }}
                  >
                    <span className={`exp2-co-badge exp2-co-badge--${tone}`}>
                      {companyDisplay(co.company_code, co.company_label).slice(0, 3)}
                    </span>
                    <div className="exp2-co-text">
                      <strong>{companyDisplay(co.company_code, co.company_label)}</strong>
                      <span>
                        {co.asset_count} record{co.asset_count === 1 ? '' : 's'}
                      </span>
                    </div>
                    <div className="exp2-co-amt">{formatLkr(co.total_spend)}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      ) : null}

      {!loading && !error && showPurchaseSection && listRows.length === 0 ? (
        <EmptyState
          title={
            category === 'all'
              ? 'No new purchases in this date range'
              : `No ${categoryCardLabel(category).toLowerCase()} in this date range`
          }
          description="Laptops, phones, newly purchased PCs, and other assets with Acquired On + purchase amount appear here. Try widening the dates or clear filters."
          action={
            <button type="button" className="btn btn-primary" onClick={() => presetRange('all')}>
              Show all purchases
            </button>
          }
        />
      ) : null}

      {!loading && showPurchaseSection && listRows.length > 0 ? (
        <section className="card exp2-table-card">
          <div className="exp2-table-head">
            <div className="exp2-table-title">
              Purchases
              {category !== 'all' ? (
                <span className="exp2-table-title-sub"> · {categoryCardLabel(category)}</span>
              ) : null}
            </div>
            <div className="exp2-table-toolbar">
              <TableSettingsMenu
                pageSize={pageSize}
                onPageSizeChange={changePageSize}
                onRefresh={() => void load()}
                refreshing={loading}
                rangeLabel={
                  listRows.length === 0 ? '0 of 0' : `${rangeFrom} - ${rangeTo} of ${listRows.length}`
                }
              />
              <PaginationBar
                page={safePage}
                totalPages={totalPages}
                onPageChange={setPage}
                disabled={loading}
              />
            </div>
          </div>
          <div className="table-wrap">
            <table className="table exp2-table">
              <thead>
                <tr>
                  <th>Purchased date</th>
                  <th>Item</th>
                  <th>User</th>
                  <th>Company</th>
                  <th>Location</th>
                  <th>Price</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((r) => {
                  const purchased = (r.purchase_date || r.acquired_date || '—').toString().slice(0, 10);
                  const tone = companyTone(r.company_code);
                  const sub = itemSubtitle(r);
                  return (
                    <tr
                      key={`${r.asset_category}-${r.asset_id}`}
                      className="exp2-row-click"
                      role="button"
                      tabIndex={0}
                      title="Open asset view"
                      onClick={() => openAssetView(r)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          openAssetView(r);
                        }
                      }}
                    >
                      <td className="exp2-date">{purchased}</td>
                      <td>
                        <div className="exp2-item">
                          <span className={`exp2-item-icon ${categoryIconClass(r.asset_category)}`}>
                            {categoryIcon(r.asset_category, 16)}
                          </span>
                          <div className="exp2-item-text">
                            <strong>{itemTitle(r)}</strong>
                            {sub ? <span>{sub}</span> : null}
                          </div>
                        </div>
                      </td>
                      <td>{r.staff_name || '—'}</td>
                      <td>
                        <span className={`exp2-pill exp2-pill--${tone}`}>
                          {companyDisplay(r.company_code, r.company_label)}
                        </span>
                      </td>
                      <td>{r.location_name || r.department_name || '—'}</td>
                      <td className="exp2-price">{formatLkr(r.purchase_amount_lkr)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="exp2-table-foot">
            {listRows.length} purchase{listRows.length === 1 ? '' : 's'} · {periodHint}
            {` · ${formatLkr(category === 'all' ? categorySpend.all - categorySpend.manual : categorySpend[category] ?? 0)}`}
          </div>
        </section>
      ) : null}

      {!loading && category === 'manual' && manualExpenses.length === 0 ? (
        <EmptyState
          title="No manual expenses in this date range"
          description="Use Add Expense to record ledger spend with company and department."
          action={
            canAddExpense ? (
              <button type="button" className="btn btn-primary" onClick={openAddExpense}>
                Add Expense
              </button>
            ) : undefined
          }
        />
      ) : null}

      {!loading && showManualSection && manualExpenses.length > 0 ? (
        <section className="card exp2-table-card" style={{ marginTop: '1rem' }}>
          <div className="exp2-table-head">
            <div className="exp2-table-title">
              Manual expenses
              {category === 'manual' ? (
                <span className="exp2-table-title-sub"> · Ledger</span>
              ) : null}
            </div>
          </div>
          <div className="table-wrap">
            <table className="table exp2-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Reference</th>
                  <th>Item</th>
                  <th>Company</th>
                  <th>Department</th>
                  <th>Files</th>
                  <th>Amount</th>
                </tr>
              </thead>
              <tbody>
                {manualExpenses.map((ex) => {
                  const item = manualItemLabel(ex);
                  const tone = companyTone(ex.company_code);
                  return (
                    <tr
                      key={ex.id}
                      className="exp2-row-click"
                      role="button"
                      tabIndex={0}
                      title="Open expense"
                      onClick={() => void openManualView(ex)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          void openManualView(ex);
                        }
                      }}
                    >
                      <td className="exp2-date">
                        {(ex.expense_date || '—').toString().slice(0, 10)}
                      </td>
                      <td>{ex.reference_no || '—'}</td>
                      <td>
                        <strong>{item}</strong>
                      </td>
                      <td>
                        <span className={`exp2-pill exp2-pill--${tone}`}>
                          {companyDisplay(ex.company_code, ex.company_short)}
                        </span>
                      </td>
                      <td>{ex.department_name || '—'}</td>
                      <td>{Number(ex.attachment_count ?? 0) > 0 ? ex.attachment_count : '—'}</td>
                      <td className="exp2-price">{formatLkr(ex.total_lkr ?? 0)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <Modal
        open={!!viewExpense}
        title={viewExpense?.reference_no || 'Manual expense'}
        eyebrow="IT Expenditure"
        subtitle="Ledger expense details"
        onClose={() => {
          if (!viewExpenseLoading) setViewExpense(null);
        }}
        wide
        footer={
          <>
            <button type="button" className="btn btn-soft" onClick={() => setViewExpense(null)}>
              Close
            </button>
            {canAddExpense && viewExpense ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => openEditExpense(viewExpense)}
              >
                Edit
              </button>
            ) : null}
          </>
        }
      >
        {viewExpenseLoading && !viewExpense ? <LoadingSkeleton rows={4} /> : null}
        {viewExpense ? (
          <div className="exp2-manual-view">
            <dl className="exp2-manual-grid">
              <div>
                <dt>Date</dt>
                <dd>{(viewExpense.expense_date || '—').toString().slice(0, 10)}</dd>
              </div>
              <div>
                <dt>Company</dt>
                <dd>{companyDisplay(viewExpense.company_code, viewExpense.company_short)}</dd>
              </div>
              <div>
                <dt>Department</dt>
                <dd>{viewExpense.department_name || '—'}</dd>
              </div>
              <div>
                <dt>Type</dt>
                <dd>{viewExpense.expense_category || viewExpense.line_items?.[0]?.item_type || '—'}</dd>
              </div>
              <div>
                <dt>Amount</dt>
                <dd className="exp2-price">{formatLkr(viewExpense.total_lkr ?? 0)}</dd>
              </div>
              <div>
                <dt>Supplier</dt>
                <dd>{viewExpense.supplier_name || viewExpense.supplier_display || '—'}</dd>
              </div>
              <div>
                <dt>Invoice</dt>
                <dd>{viewExpense.invoice_no || '—'}</dd>
              </div>
              <div>
                <dt>Reference</dt>
                <dd>{viewExpense.reference_no || '—'}</dd>
              </div>
            </dl>
            <div className="exp2-manual-block">
              <h4>Items</h4>
              {(viewExpense.line_items ?? []).length > 0 ? (
                <ul>
                  {(viewExpense.line_items ?? []).map((ln, i) => (
                    <li key={i}>
                      <strong>{ln.item_name || 'Item'}</strong>
                      <span>
                        {formatLkr(ln.line_total_lkr ?? ln.unit_price_lkr ?? 0)}
                        {ln.quantity != null && Number(ln.quantity) !== 1
                          ? ` · qty ${ln.quantity}`
                          : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>{manualItemLabel(viewExpense)}</p>
              )}
            </div>
            {viewExpense.remarks ? (
              <div className="exp2-manual-block">
                <h4>Remarks</h4>
                <p>{viewExpense.remarks}</p>
              </div>
            ) : null}
            {(viewExpense.attachments ?? []).length > 0 ? (
              <div className="exp2-manual-block">
                <h4>Attachments</h4>
                <ul>
                  {(viewExpense.attachments ?? []).map((a) => {
                    const name = a.original_name || a.file_name || `File #${a.id}`;
                    return (
                      <li key={a.id}>
                        <button
                          type="button"
                          className="btn btn-soft exp2-attach-btn"
                          onClick={() =>
                            void downloadAuthenticated(
                              `/api/expenditures/${viewExpense.id}/attachments/${a.id}`,
                              name,
                            )
                          }
                        >
                          {name}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={showAddExpense}
        title={editingExpenseId != null ? 'Edit expense' : 'Add Expense'}
        eyebrow="IT Expenditure"
        subtitle={
          editingExpenseId != null
            ? 'Update this manual expense.'
            : 'Record a manual expense with company and department.'
        }
        onClose={() => {
          if (!savingExpense) {
            setShowAddExpense(false);
            setEditingExpenseId(null);
            setPendingExpenseFiles([]);
          }
        }}
        wide
        footer={
          <>
            <button
              type="button"
              className="btn btn-soft"
              disabled={savingExpense}
              onClick={() => {
                setShowAddExpense(false);
                setEditingExpenseId(null);
                setPendingExpenseFiles([]);
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="add-expense-form"
              className="btn btn-primary"
              disabled={savingExpense}
            >
              {savingExpense ? 'Saving…' : editingExpenseId != null ? 'Save changes' : 'Save expense'}
            </button>
          </>
        }
      >
        <form id="add-expense-form" className="form-grid" onSubmit={(e) => void submitExpense(e)}>
          <label>
            Company *
            <select
              className="select"
              required
              value={expenseForm.company_id}
              onChange={(e) =>
                setExpenseForm((prev) => ({
                  ...prev,
                  company_id: e.target.value,
                  department_id: '',
                }))
              }
            >
              <option value="">Select company</option>
              {companies.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.short_name || c.code}
                </option>
              ))}
            </select>
          </label>
          <label>
            Department *
            <select
              className="select"
              required
              value={expenseForm.department_id}
              onChange={(e) =>
                setExpenseForm((prev) => ({ ...prev, department_id: e.target.value }))
              }
            >
              <option value="">Select department</option>
              {expenseDepartments.map((d) => (
                <option key={d.id} value={String(d.id)}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Expense date *
            <input
              className="input"
              type="date"
              min={DATE_MIN}
              required
              value={expenseForm.expense_date}
              onChange={(e) =>
                setExpenseForm((prev) => ({ ...prev, expense_date: e.target.value }))
              }
            />
          </label>
          <label>
            Type
            <select
              className="select"
              value={expenseForm.item_type}
              onChange={(e) =>
                setExpenseForm((prev) => ({ ...prev, item_type: e.target.value }))
              }
            >
              {EXPENSE_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          <label style={{ gridColumn: '1 / -1' }}>
            Item / description *
            <input
              className="input"
              required
              placeholder="e.g. Network switch, Internet bill"
              value={expenseForm.item_name}
              onChange={(e) =>
                setExpenseForm((prev) => ({ ...prev, item_name: e.target.value }))
              }
            />
          </label>
          <label>
            Amount (LKR) *
            <input
              className="input"
              required
              inputMode="decimal"
              placeholder="0.00"
              value={expenseForm.amount}
              onChange={(e) =>
                setExpenseForm((prev) => ({ ...prev, amount: e.target.value }))
              }
            />
          </label>
          <label>
            Supplier
            <input
              className="input"
              placeholder="Optional"
              value={expenseForm.supplier_name}
              onChange={(e) =>
                setExpenseForm((prev) => ({ ...prev, supplier_name: e.target.value }))
              }
            />
          </label>
          <label>
            Invoice no.
            <input
              className="input"
              placeholder="Optional"
              value={expenseForm.invoice_no}
              onChange={(e) =>
                setExpenseForm((prev) => ({ ...prev, invoice_no: e.target.value }))
              }
            />
          </label>
          <label style={{ gridColumn: '1 / -1' }}>
            Remarks
            <textarea
              className="input"
              rows={2}
              placeholder="Optional notes"
              value={expenseForm.remarks}
              onChange={(e) =>
                setExpenseForm((prev) => ({ ...prev, remarks: e.target.value }))
              }
            />
          </label>

          <div className="exp2-attach" style={{ gridColumn: '1 / -1' }}>
            <div className="exp2-attach-head">
              <strong>
                Attachments <span className="exp2-attach-optional">(optional)</span>
              </strong>
              <span className="exp2-attach-count">
                {pendingExpenseFiles.length} / {EXPENSE_ATTACH_MAX}
              </span>
            </div>
            <div
              className={`exp2-attach-drop${attachDragOver ? ' is-drag' : ''}${savingExpense ? ' is-busy' : ''}`}
              role="button"
              tabIndex={0}
              onClick={() => !savingExpense && expenseFileInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  expenseFileInputRef.current?.click();
                }
              }}
              onDragEnter={(e) => {
                e.preventDefault();
                setAttachDragOver(true);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setAttachDragOver(true);
              }}
              onDragLeave={() => setAttachDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setAttachDragOver(false);
                addExpenseFiles(e.dataTransfer.files);
              }}
            >
              <p className="exp2-attach-lead">Drop files here or click to browse</p>
              <p className="exp2-attach-hint">
                Up to {EXPENSE_ATTACH_MAX} files, 25 MB each. Allowed: PDF, DOC, DOCX, PNG, JPG, WEBP
              </p>
              <input
                ref={expenseFileInputRef}
                type="file"
                multiple
                accept={EXPENSE_ATTACH_EXT.map((x) => `.${x}`).join(',')}
                hidden
                disabled={savingExpense}
                onChange={(e) => {
                  addExpenseFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </div>
            {pendingExpenseFiles.length > 0 ? (
              <ul className="exp2-attach-list">
                {pendingExpenseFiles.map((file, idx) => (
                  <li key={`${file.name}-${file.size}-${idx}`}>
                    <span className="exp2-attach-name">{file.name}</span>
                    <span className="exp2-attach-meta">{formatAttachSize(file.size)}</span>
                    <button
                      type="button"
                      className="btn btn-soft btn-sm"
                      disabled={savingExpense}
                      onClick={() =>
                        setPendingExpenseFiles((prev) => prev.filter((_, i) => i !== idx))
                      }
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </form>
      </Modal>
      </>
      )}

      <style>{`
        .exp2-filter-actions {
          display: flex;
          gap: 0.5rem;
          flex-wrap: wrap;
          justify-content: flex-end;
        }
        .exp2-table-title-sub {
          color: var(--muted);
          font-weight: 500;
          font-size: 0.95rem;
        }
        .branch-stat-row {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
          gap: 0.75rem;
          margin-bottom: 1rem;
        }
        .branch-stat-card {
          text-align: left;
          border: 1px solid var(--border);
          border-bottom-width: 3px;
          border-radius: 12px;
          background: var(--card);
          padding: 0.85rem 0.95rem;
          cursor: pointer;
          display: grid;
          gap: 0.35rem;
          min-height: 6.5rem;
        }
        .branch-stat-card.tone-blue { border-bottom-color: var(--primary); }
        .branch-stat-card.tone-green { border-bottom-color: #16a34a; }
        .branch-stat-card.tone-slate { border-bottom-color: var(--muted); }
        .branch-stat-card.tone-purple { border-bottom-color: #7c3aed; }
        .branch-stat-card.tone-orange { border-bottom-color: #ea580c; }
        .branch-stat-card.tone-cyan { border-bottom-color: #0891b2; }
        .branch-stat-card.is-active {
          box-shadow: 0 0 0 2px #93c5fd;
          background: #f8fbff;
        }
        .branch-stat-card:hover { background: var(--bg-elevated); }
        .branch-stat-top {
          display: flex;
          justify-content: space-between;
          gap: 0.5rem;
          align-items: flex-start;
        }
        .branch-stat-label {
          font-size: 0.68rem;
          font-weight: 750;
          letter-spacing: 0.04em;
          text-transform: uppercase;
          color: var(--muted);
        }
        .branch-stat-badge {
          font-size: 0.65rem;
          font-weight: 700;
          border-radius: 999px;
          padding: 0.12rem 0.45rem;
          white-space: nowrap;
        }
        .branch-stat-badge.tone-green { background: var(--success-soft); color: var(--success); }
        .branch-stat-badge.tone-blue { background: var(--primary-soft); color: var(--primary); }
        .branch-stat-badge.tone-slate { background: var(--neutral-soft); color: #475569; }
        .branch-stat-badge.tone-purple { background: #ede9fe; color: #6d28d9; }
        .branch-stat-badge.tone-orange { background: var(--warning-soft); color: var(--warning); }
        .branch-stat-badge.tone-cyan { background: #cffafe; color: #0e7490; }
        .branch-stat-value {
          font-size: 1.65rem;
          line-height: 1.1;
          color: var(--heading);
        }
        .branch-stat-hint {
          font-size: 0.72rem;
          color: var(--muted);
        }
        .exp2-manual-view { display: grid; gap: 1rem; }
        .exp2-manual-grid {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
          gap: 0.75rem 1rem;
          margin: 0;
        }
        .exp2-manual-grid dt {
          font-size: 0.72rem;
          font-weight: 700;
          letter-spacing: 0.04em;
          text-transform: uppercase;
          color: var(--muted);
          margin-bottom: 0.2rem;
        }
        .exp2-manual-grid dd { margin: 0; font-weight: 600; }
        .exp2-manual-block h4 {
          margin: 0 0 0.45rem;
          font-size: 0.75rem;
          font-weight: 700;
          letter-spacing: 0.05em;
          text-transform: uppercase;
          color: var(--muted);
        }
        .exp2-manual-block ul {
          list-style: none;
          margin: 0;
          padding: 0;
          display: grid;
          gap: 0.4rem;
        }
        .exp2-manual-block li {
          display: flex;
          justify-content: space-between;
          gap: 0.75rem;
          align-items: center;
          padding: 0.45rem 0.6rem;
          border: 1px solid var(--border);
          border-radius: 8px;
          background: var(--neutral-soft);
        }
        .exp2-manual-block p { margin: 0; color: var(--text); }
        .exp2-attach-btn {
          padding: 0.2rem 0.55rem;
          font-size: 0.78rem;
        }
      `}</style>
    </main>
  );
}
