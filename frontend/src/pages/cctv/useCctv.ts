import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../services/client';
import { getOrgMeta, type MetaCompany, type MetaLocation } from '../../services/metaCache';
import { buildQuery, unwrapList, type CctvCompanyTab, type CctvRow } from './cctvUtils';

export type CctvScope = {
  /** Company tab code ('' = all). */
  company: CctvCompanyTab;
  /** Resolved company id when org meta knows the company. */
  companyId: number | null;
};

export function scopeParams(scope: CctvScope): Record<string, string | number | null> {
  return { company: scope.company || null, company_id: scope.companyId };
}

export function useOrgMeta() {
  const [companies, setCompanies] = useState<MetaCompany[]>([]);
  const [locations, setLocations] = useState<MetaLocation[]>([]);
  useEffect(() => {
    let alive = true;
    void getOrgMeta()
      .then((m) => {
        if (!alive) return;
        setCompanies(m.companies);
        setLocations(m.locations);
      })
      .catch(() => {
        /* org meta is a convenience; lists still load */
      });
    return () => {
      alive = false;
    };
  }, []);
  return { companies, locations };
}

export function resolveCompany(companies: MetaCompany[], tab: CctvCompanyTab): MetaCompany | null {
  if (!tab) return null;
  const want = tab === 'IT' ? ['IT', 'ITL'] : [tab];
  return (
    companies.find((c) => want.includes(String(c.code ?? c.short_name).toUpperCase())) ??
    companies.find((c) => want.includes(String(c.short_name).toUpperCase())) ??
    null
  );
}

/** Fetch a list endpoint; reloads when `path + params` change. */
export function useCctvList(
  path: string,
  params: Record<string, string | number | null | undefined>,
  enabled = true,
) {
  const [rows, setRows] = useState<CctvRow[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const qs = useMemo(() => buildQuery(params), [params]);
  const key = `${path}${qs}`;

  const load = useCallback(async () => {
    if (!enabled) return;
    const my = ++seq.current;
    setLoading(true);
    setError('');
    try {
      const res = await api<unknown>(`${path}${qs}`);
      if (my !== seq.current) return;
      setRows(unwrapList(res));
    } catch (e) {
      if (my !== seq.current) return;
      setRows([]);
      setError(e instanceof Error ? e.message : 'Failed to load data');
    } finally {
      if (my === seq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);

  useEffect(() => {
    void load();
  }, [load]);

  return { rows, loading, error, reload: load };
}

/** Stable params object (re-created only when serialized value changes). */
export function useStableParams<T extends Record<string, string | number | null | undefined>>(p: T): T {
  const ser = JSON.stringify(p);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => p, [ser]);
}
