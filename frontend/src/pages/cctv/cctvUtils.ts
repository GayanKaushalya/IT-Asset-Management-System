/** Shared CCTV helpers: phone formatting, API response unwrapping, QR text, CSV export. */

import type { BadgeTone } from '../../components/ui/StatusBadge';

export type CctvRow = Record<string, unknown> & { id?: number | string };

export type EquipmentType = 'recorder' | 'camera' | 'network';

export const EQUIPMENT_TYPE_LABEL: Record<EquipmentType, string> = {
  recorder: 'Recorder',
  camera: 'Camera',
  network: 'Network device',
};

export const EQUIPMENT_ENDPOINT: Record<EquipmentType, string> = {
  recorder: '/api/cctv/recorders',
  camera: '/api/cctv/cameras',
  network: '/api/cctv/network-devices',
};

/* ---------- Phone helpers (Sri Lanka) ---------- */

/** Format local mobile numbers for display (Sri Lanka). */
export function formatLkPhone(raw: string): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return '—';
  let n = digits;
  if (n.startsWith('94') && n.length === 11) n = `0${n.slice(2)}`;
  if (n.length === 9 && !n.startsWith('0')) n = `0${n}`;
  if (n.length === 10) return `${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}`;
  return n;
}

export function phoneTelHref(raw: string): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return '';
  let n = digits;
  if (n.length === 9 && !n.startsWith('0')) n = `0${n}`;
  if (n.startsWith('0')) return `tel:+94${n.slice(1)}`;
  if (n.startsWith('94')) return `tel:+${n}`;
  return `tel:${n}`;
}

/* ---------- Generic formatting ---------- */

export function dash(v: unknown): string {
  if (v == null || String(v).trim() === '') return '—';
  return String(v);
}

export function str(v: unknown): string {
  return v == null ? '' : String(v).trim();
}

export function fmtDate(v: unknown): string {
  const s = str(v);
  if (!s) return '—';
  return s.length >= 10 ? s.slice(0, 10) : s;
}

export function fmtMoney(v: unknown): string {
  if (v == null || str(v) === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return str(v);
  return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Whole days from today until `date` (negative = already past). */
export function daysUntil(date: unknown): number | null {
  const s = str(date);
  if (!s) return null;
  const d = new Date(s.length === 10 ? `${s}T00:00:00` : s);
  if (Number.isNaN(d.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - today.getTime()) / 86_400_000);
}

/** Accepts `[...]`, `{data: [...]}`, `{items|rows|results: [...]}`. */
export function unwrapList(res: unknown): CctvRow[] {
  if (Array.isArray(res)) return res as CctvRow[];
  if (res && typeof res === 'object') {
    const o = res as Record<string, unknown>;
    for (const k of ['data', 'items', 'rows', 'results']) {
      if (Array.isArray(o[k])) return o[k] as CctvRow[];
    }
    if (o.data && typeof o.data === 'object') return unwrapList(o.data);
  }
  return [];
}

export function unwrapObject<T = Record<string, unknown>>(res: unknown): T {
  if (res && typeof res === 'object') {
    const o = res as Record<string, unknown>;
    if (o.data && typeof o.data === 'object' && !Array.isArray(o.data)) return o.data as T;
  }
  return (res ?? {}) as T;
}

export function buildQuery(params: Record<string, string | number | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v == null || String(v) === '') continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

/* ---------- Status ---------- */

export const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: 'working', label: 'Working' },
  { value: 'not_working', label: 'Not working' },
  { value: 'under_maintenance', label: 'Under maintenance' },
  { value: 'decommissioned', label: 'Decommissioned' },
];

export function statusTone(status: unknown): BadgeTone {
  switch (str(status).toLowerCase()) {
    case 'working':
    case 'active':
    case 'completed':
      return 'success';
    case 'not_working':
    case 'faulty':
    case 'offline':
      return 'danger';
    case 'under_maintenance':
    case 'maintenance':
    case 'in_progress':
    case 'open':
      return 'warning';
    case 'decommissioned':
    case 'cancelled':
      return 'retired';
    default:
      return 'neutral';
  }
}

export function statusLabel(status: unknown): string {
  const s = str(status);
  if (!s) return '—';
  const known = STATUS_OPTIONS.find((o) => o.value === s);
  if (known) return known.label;
  return s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

export function isDecommissioned(row: CctvRow): boolean {
  return str(row.operational_status).toLowerCase() === 'decommissioned' || row.is_active === false;
}

/* ---------- QR ---------- */

export type CctvQrSource = {
  asset_tag?: unknown;
  serial_number?: unknown;
  brand?: unknown;
  model?: unknown;
  type?: unknown;
  url?: unknown;
};

/** Plain-text QR payload. Never includes passwords / credentials. */
export function buildCctvQrText(item: CctvQrSource): string {
  const type = str(item.type).toLowerCase();
  const typeLabel =
    type === 'recorder' || type === 'camera' || type === 'network'
      ? EQUIPMENT_TYPE_LABEL[type as EquipmentType]
      : str(item.type);
  const lines = [
    'Indra Group CCTV Equipment',
    `Asset ID: ${str(item.asset_tag) || '—'}`,
    `Type: ${typeLabel || '—'}`,
    `SN: ${str(item.serial_number) || '—'}`,
    `Brand: ${str(item.brand) || '—'}`,
    `Model: ${str(item.model) || '—'}`,
  ];
  const url = str(item.url);
  if (url) lines.push(`URL: ${url}`);
  return lines.join('\n');
}

export function cctvQrFileName(item: CctvQrSource): string {
  const tag = str(item.asset_tag).replace(/[^\w.-]+/g, '_') || 'cctv';
  return `ITAMS-CCTV-QR-${tag}.png`;
}

/* ---------- CSV ---------- */

const SENSITIVE_KEY = /pass(word|wd)?|secret|token|credential|api_?key/i;

function csvCell(v: unknown): string {
  let s: string;
  if (v == null) s = '';
  else if (typeof v === 'object') s = JSON.stringify(v);
  else s = String(v);
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function reportColumns(rows: CctvRow[]): string[] {
  const cols: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    for (const k of Object.keys(r)) {
      if (SENSITIVE_KEY.test(k) || seen.has(k)) continue;
      seen.add(k);
      cols.push(k);
    }
  }
  return cols;
}

export function rowsToCsv(rows: CctvRow[], columns = reportColumns(rows)): string {
  const head = columns.map(csvCell).join(',');
  const body = rows.map((r) => columns.map((c) => csvCell(r[c])).join(','));
  return [head, ...body].join('\r\n');
}

export function downloadTextFile(name: string, text: string, mime = 'text/csv;charset=utf-8'): void {
  const blob = new Blob(['\uFEFF', text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function humanizeKey(k: string): string {
  return k.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

/* ---------- Company tabs ---------- */

export type CctvCompanyTab = '' | 'IT' | 'IMS' | 'ISP' | 'FOTON';

/** Same company chrome as Laptop / Phone / PC inventory. */
export const CCTV_COMPANY_TABS: { id: CctvCompanyTab; label: string }[] = [
  { id: 'IT', label: 'ITL' },
  { id: 'IMS', label: 'IMS' },
  { id: 'ISP', label: 'ISP' },
  { id: 'FOTON', label: 'Foton' },
];
