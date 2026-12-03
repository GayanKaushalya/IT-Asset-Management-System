import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { loadDashboard } from '../services/api';
import { getDummyDashboardData } from '../services/dashboardData';
import type { DashboardPayload } from '../types/dashboard';

const COMPANY_DISPLAY: Record<string, string> = {
  IT: 'ITL',
  IMS: 'IMS',
  ISP: 'ISP',
  FOTON: 'Foton',
  OTHER: 'Others',
};

function fmt(n: number | undefined): string {
  return Number(n ?? 0).toLocaleString('en-LK');
}

function humanCategory(raw: string): string {
  const map: Record<string, string> = {
    laptop: 'Laptop',
    mobile_phone: 'Mobile phone',
    pc: 'Desktop PC',
    other: 'Other',
  };
  return map[raw] ?? raw.replace(/_/g, ' ');
}

function daysTone(days: number): string {
  if (days < 0) return 'tone-danger';
  if (days <= 30) return 'tone-warn';
  return 'tone-ok';
}

export default function DashboardPage() {
  const { user } = useAuth();
  const [data, setData] = useState<DashboardPayload>(getDummyDashboardData());
  const [source, setSource] = useState<'api' | 'dummy'>('dummy');
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadDashboard(90).then((result) => {
      if (cancelled) return;
      setData(result.data);
      setSource(result.source);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const greeting = useMemo(() => {
    const h = now.getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
  }, [now]);

  const displayName = useMemo(() => {
    const raw = (user?.name ?? '').trim();
    if (!raw) return 'there';
    const cleaned = raw.replace(/^(mr|mrs|ms|miss)\.?\s+/i, '').trim();
    const parts = cleaned.split(/\s+/).filter(Boolean);
    return parts[0] || raw;
  }, [user?.name]);

  const dateLabel = useMemo(
    () =>
      now.toLocaleDateString('en-GB', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }),
    [now],
  );

  const s = data.stats;
  const byType = data.assetsByType ?? [];
  const laptopCount = s.totalLaptops ?? byType.find((t) => t.category === 'laptop')?.count ?? 0;
  const mobileCount = s.totalMobilePhones ?? byType.find((t) => t.category === 'mobile_phone')?.count ?? 0;
  const pcCount = s.totalPcs ?? byType.find((t) => t.category === 'pc')?.count ?? 0;
  const otherCount = s.totalOtherAssets ?? byType.find((t) => t.category === 'other')?.count ?? 0;
  const totalAssets =
    Number(s.totalAssets ?? 0) || laptopCount + mobileCount + pcCount + otherCount;
  const assignedCount = Number(s.assignedAssets ?? 0);
  const availableCount = Number(s.availableAssets ?? 0);
  const repairCount = Number(s.maintenanceAssets ?? 0);
  const warrantyDue = Number(s.warrantyDueCount ?? data.upcomingWarranties?.length ?? 0);
  const warrantyDays = data.warrantyDays ?? 90;

  const typeRows = useMemo(() => {
    const rows = [
      { key: 'laptop', label: 'Laptops', count: laptopCount, href: '/assets/laptop' },
      { key: 'mobile_phone', label: 'Mobile phones', count: mobileCount, href: '/assets/mobile-phones' },
      { key: 'pc', label: 'Desktop PCs', count: pcCount, href: '/assets/all' },
      { key: 'other', label: 'Other assets', count: otherCount, href: '/assets/others' },
    ];
    const sum = rows.reduce((a, r) => a + r.count, 0) || 1;
    return rows.map((r) => ({ ...r, pct: Math.round((r.count / sum) * 100) }));
  }, [laptopCount, mobileCount, pcCount, otherCount]);

  const companyRows = useMemo(() => {
    const rows = (data.assetsByCompany ?? [])
      .map((c) => {
        const code = String(c.companyCode ?? '').toUpperCase();
        return {
          code,
          name: COMPANY_DISPLAY[code] ?? (c.shortName || c.companyName || code),
          count: Number(c.count ?? 0),
        };
      })
      .filter((c) => c.code !== 'FOTON' && c.count > 0)
      .sort((a, b) => b.count - a.count);
    const sum = rows.reduce((a, r) => a + r.count, 0) || 1;
    return rows.map((r) => ({ ...r, pct: Math.round((r.count / sum) * 100) }));
  }, [data.assetsByCompany]);

  const statusRows = useMemo(() => {
    const fromApi = data.assetsByStatus ?? [];
    const pick = (status: string, fallback: number, label: string) => {
      const hit = fromApi.find((r) => r.status === status);
      return { status, label: hit?.label ?? label, count: Number(hit?.count ?? fallback) };
    };
    return [
      pick('deployed', assignedCount, 'Assigned'),
      pick('available', availableCount, 'Available'),
      pick('under_repair', repairCount, 'Under repair'),
    ].filter((r) => r.count > 0 || ['deployed', 'available'].includes(r.status));
  }, [data.assetsByStatus, assignedCount, availableCount, repairCount]);

  const warranties = data.upcomingWarranties ?? [];
  const activity = (data.recentActivity ?? []).slice(0, 6);

  return (
    <main className="page dash">
      <header className="dash-head">
        <div className="dash-head-text">
          <p className="dash-eyebrow">Dashboard</p>
          <h1 className="dash-title" title={user?.name || undefined}>
            {greeting}, {displayName}
          </h1>
          <p className="dash-sub">Indra Group IT asset overview · {dateLabel}</p>
        </div>
        <div className="dash-head-meta">
          <span className={`dash-live${source === 'api' ? ' is-live' : ' is-sample'}`}>
            <span className="dash-live-dot" aria-hidden />
            {source === 'api' ? 'Live data' : 'Sample data'}
          </span>
        </div>
      </header>

      {source === 'dummy' ? (
        <p className="error-text">Showing sample data — API offline or unauthorized.</p>
      ) : null}

      <section className="dash-kpis" aria-label="Key metrics">
        <Kpi label="Total assets" value={fmt(totalAssets)} href="/assets/laptop" />
        <Kpi label="Assigned" value={fmt(assignedCount)} />
        <Kpi label="Available" value={fmt(availableCount)} />
        <Kpi label="Under repair" value={fmt(repairCount)} tone={repairCount > 0 ? 'warn' : undefined} />
        <Kpi
          label="Warranty due"
          value={fmt(warrantyDue)}
          hint={`${warrantyDays}d`}
          tone={warrantyDue > 0 ? 'warn' : undefined}
          href="/reports/maintenance"
        />
      </section>

      <section className="dash-grid">
        <article className="dash-panel">
          <div className="dash-panel-head">
            <h2>Inventory by type</h2>
          </div>
          <div className="dash-table-wrap">
            <table className="dash-table">
              <thead>
                <tr>
                  <th>Type</th>
                  <th className="num">Count</th>
                  <th className="num">Share</th>
                  <th className="col-link" aria-label="Open" />
                </tr>
              </thead>
              <tbody>
                {typeRows.map((r) => (
                  <tr key={r.key}>
                    <td>
                      <strong>{r.label}</strong>
                    </td>
                    <td className="num">{fmt(r.count)}</td>
                    <td className="num">
                      <span className="dash-pct">
                        <span className="dash-pct-bar" style={{ width: `${r.pct}%` }} />
                        <span className="dash-pct-label">{r.pct}%</span>
                      </span>
                    </td>
                    <td className="col-link">
                      <Link to={r.href} className="dash-row-link">
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </article>

        <article className="dash-panel">
          <div className="dash-panel-head">
            <h2>Inventory by company</h2>
          </div>
          <div className="dash-table-wrap">
            {companyRows.length === 0 ? (
              <p className="dash-empty">No company totals yet.</p>
            ) : (
              <table className="dash-table">
                <thead>
                  <tr>
                    <th>Company</th>
                    <th className="num">Assets</th>
                    <th className="num">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {companyRows.map((r) => (
                    <tr key={r.code}>
                      <td>
                        <strong>{r.name}</strong>
                      </td>
                      <td className="num">{fmt(r.count)}</td>
                      <td className="num">
                        <span className="dash-pct">
                          <span className="dash-pct-bar" style={{ width: `${r.pct}%` }} />
                          <span className="dash-pct-label">{r.pct}%</span>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </article>
      </section>

      <section className="dash-grid dash-grid--status">
        <article className="dash-panel">
          <div className="dash-panel-head">
            <h2>Deployment status</h2>
          </div>
          <div className="dash-table-wrap">
            <table className="dash-table">
              <thead>
                <tr>
                  <th>Status</th>
                  <th className="num">Count</th>
                </tr>
              </thead>
              <tbody>
                {statusRows.map((r) => (
                  <tr key={r.status}>
                    <td>{r.label}</td>
                    <td className="num">
                      <strong>{fmt(r.count)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </article>

        <article className="dash-panel">
          <div className="dash-panel-head">
            <h2>Recent activity</h2>
          </div>
          {activity.length === 0 ? (
            <p className="dash-empty">No recent activity.</p>
          ) : (
            <ul className="dash-activity">
              {activity.map((a) => (
                <li key={a.id}>
                  <div>
                    <strong>{a.title}</strong>
                    {a.description ? <span>{a.description}</span> : null}
                  </div>
                  <time>{a.time}</time>
                </li>
              ))}
            </ul>
          )}
        </article>
      </section>

      <section className="dash-panel dash-panel--wide">
        <div className="dash-panel-head">
          <div>
            <h2>Warranty alerts</h2>
            <p className="dash-panel-sub">Expiring within {warrantyDays} days, or already expired</p>
          </div>
          <Link to="/reports/maintenance" className="dash-head-link">
            Maintenance report
          </Link>
        </div>
        <div className="dash-table-wrap">
          {warranties.length === 0 ? (
            <p className="dash-empty">No warranties due in this window.</p>
          ) : (
            <table className="dash-table">
              <thead>
                <tr>
                  <th>Asset</th>
                  <th>Type</th>
                  <th>Company</th>
                  <th>Name / holder</th>
                  <th>Expires</th>
                  <th className="num">Days left</th>
                </tr>
              </thead>
              <tbody>
                {warranties.map((w) => (
                  <tr key={`${w.category}-${w.id}`}>
                    <td>
                      <span className="dash-mono">{w.assetTag}</span>
                    </td>
                    <td>{humanCategory(String(w.category))}</td>
                    <td>{w.company}</td>
                    <td>{w.pcName || '—'}</td>
                    <td>{w.warrantyExpiresOn}</td>
                    <td className="num">
                      <span className={`dash-days ${daysTone(w.daysRemaining)}`}>
                        {w.daysRemaining}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <style>{`
        .dash {
          max-width: 1180px;
          margin: 0 auto;
          display: flex;
          flex-direction: column;
          gap: 1rem;
          padding-bottom: 1.5rem;
        }
        .dash-head {
          display: flex;
          align-items: flex-end;
          justify-content: space-between;
          gap: 1rem;
          flex-wrap: wrap;
          padding-bottom: 0.15rem;
        }
        .dash-eyebrow {
          margin: 0 0 0.2rem;
          font-size: 0.68rem;
          font-weight: 650;
          letter-spacing: 0.1em;
          text-transform: uppercase;
          color: var(--muted);
        }
        .dash-title {
          margin: 0;
          font-size: clamp(1.45rem, 1.2rem + 0.7vw, 1.85rem);
          font-weight: 750;
          letter-spacing: -0.04em;
          color: var(--heading);
          line-height: 1.1;
        }
        .dash-sub {
          margin: 0.35rem 0 0;
          color: var(--muted);
          font-size: 0.875rem;
          font-weight: 500;
        }
        .dash-live {
          display: inline-flex;
          align-items: center;
          gap: 0.4rem;
          padding: 0.3rem 0.7rem;
          border-radius: 999px;
          font-size: 0.74rem;
          font-weight: 650;
          border: 1px solid var(--border);
          background: var(--card);
          color: var(--muted);
        }
        .dash-live.is-live {
          color: var(--success);
          border-color: color-mix(in srgb, var(--success) 28%, var(--border));
          background: var(--success-soft);
        }
        .dash-live.is-sample {
          color: var(--warning);
          border-color: color-mix(in srgb, var(--warning) 28%, var(--border));
          background: var(--warning-soft);
        }
        .dash-live-dot {
          width: 7px;
          height: 7px;
          border-radius: 999px;
          background: currentColor;
        }
        .dash-kpis {
          display: grid;
          grid-template-columns: repeat(5, minmax(0, 1fr));
          gap: 0.75rem;
        }
        .dash-kpi {
          display: flex;
          flex-direction: column;
          gap: 0.45rem;
          padding: 0.95rem 1rem;
          border: 1px solid var(--border);
          border-radius: var(--radius);
          background: var(--card);
          text-decoration: none;
          color: inherit;
          min-width: 0;
          transition: border-color var(--motion-fast);
        }
        a.dash-kpi:hover {
          border-color: var(--border-strong);
        }
        .dash-kpi-label {
          margin: 0;
          font-size: 0.68rem;
          font-weight: 650;
          letter-spacing: 0.07em;
          text-transform: uppercase;
          color: var(--muted);
        }
        .dash-kpi-value {
          margin: 0;
          font-size: 1.55rem;
          font-weight: 750;
          letter-spacing: -0.045em;
          color: var(--heading);
          line-height: 1;
        }
        .dash-kpi.tone-warn .dash-kpi-value { color: var(--warning); }
        .dash-kpi-hint {
          font-size: 0.72rem;
          font-weight: 650;
          color: var(--muted);
        }
        .dash-grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 0.85rem;
        }
        .dash-grid--status {
          grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr);
        }
        .dash-panel {
          border: 1px solid var(--border);
          border-radius: var(--radius);
          background: var(--card);
          padding: 0.95rem 1rem 0.85rem;
          min-width: 0;
          display: flex;
          flex-direction: column;
          gap: 0.65rem;
        }
        .dash-panel--wide { width: 100%; }
        .dash-panel-head {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 0.75rem;
        }
        .dash-panel-head h2 {
          margin: 0;
          font-size: 0.92rem;
          font-weight: 700;
          letter-spacing: -0.02em;
          color: var(--heading);
        }
        .dash-panel-sub {
          margin: 0.2rem 0 0;
          font-size: 0.8rem;
          color: var(--muted);
        }
        .dash-head-link {
          font-size: 0.8rem;
          font-weight: 650;
          color: var(--primary);
          text-decoration: none;
          white-space: nowrap;
        }
        .dash-head-link:hover { text-decoration: underline; }
        .dash-table-wrap {
          overflow-x: auto;
          border: 1px solid var(--border);
          border-radius: var(--radius-sm);
        }
        .dash-table {
          width: 100%;
          border-collapse: separate;
          border-spacing: 0;
          font-size: 0.84rem;
          color: var(--text-secondary);
        }
        .dash-table th,
        .dash-table td {
          padding: 0.65rem 0.85rem;
          text-align: left;
          border-bottom: 1px solid var(--border);
          vertical-align: middle;
        }
        .dash-table thead th {
          background: var(--bg-elevated);
          color: var(--muted);
          font-size: 0.66rem;
          font-weight: 650;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          white-space: nowrap;
        }
        .dash-table tbody tr:last-child td { border-bottom: 0; }
        .dash-table tbody tr:hover td { background: var(--primary-muted); }
        .dash-table .num { text-align: right; font-variant-numeric: tabular-nums; }
        .dash-table .col-link { width: 1%; white-space: nowrap; text-align: right; }
        .dash-row-link {
          font-size: 0.76rem;
          font-weight: 650;
          color: var(--primary);
          text-decoration: none;
        }
        .dash-row-link:hover { text-decoration: underline; }
        .dash-mono {
          font-family: var(--font-mono);
          font-size: 0.8rem;
          letter-spacing: -0.02em;
        }
        .dash-pct {
          display: inline-flex;
          align-items: center;
          justify-content: flex-end;
          gap: 0.45rem;
          min-width: 5.5rem;
        }
        .dash-pct-bar {
          display: inline-block;
          height: 4px;
          max-width: 3.25rem;
          border-radius: 999px;
          background: var(--primary);
          opacity: 0.85;
        }
        .dash-pct-label {
          min-width: 2.4rem;
          text-align: right;
          color: var(--muted);
          font-size: 0.78rem;
          font-weight: 600;
        }
        .dash-days {
          display: inline-flex;
          min-width: 2.4rem;
          justify-content: center;
          padding: 0.15rem 0.45rem;
          border-radius: 999px;
          font-weight: 700;
          font-size: 0.78rem;
          font-variant-numeric: tabular-nums;
        }
        .dash-days.tone-ok { background: var(--success-soft); color: var(--success); }
        .dash-days.tone-warn { background: var(--warning-soft); color: var(--warning); }
        .dash-days.tone-danger { background: var(--danger-soft); color: var(--danger); }
        .dash-empty {
          margin: 0;
          padding: 0.85rem 0.25rem;
          color: var(--muted);
          font-size: 0.86rem;
        }
        .dash-activity {
          list-style: none;
          margin: 0;
          padding: 0;
          display: flex;
          flex-direction: column;
        }
        .dash-activity li {
          display: flex;
          justify-content: space-between;
          gap: 0.85rem;
          padding: 0.7rem 0;
          border-bottom: 1px solid var(--border);
        }
        .dash-activity li:last-child { border-bottom: 0; }
        .dash-activity strong {
          display: block;
          font-size: 0.86rem;
          font-weight: 650;
          color: var(--heading);
          letter-spacing: -0.01em;
        }
        .dash-activity span {
          display: block;
          margin-top: 0.15rem;
          font-size: 0.8rem;
          color: var(--muted);
        }
        .dash-activity time {
          flex-shrink: 0;
          font-size: 0.74rem;
          color: var(--muted);
          font-weight: 600;
          padding-top: 0.1rem;
        }
        @media (max-width: 980px) {
          .dash-kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); }
          .dash-grid,
          .dash-grid--status { grid-template-columns: 1fr; }
        }
        @media (max-width: 560px) {
          .dash-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
      `}</style>
    </main>
  );
}

function Kpi({
  label,
  value,
  hint,
  tone,
  href,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: 'warn';
  href?: string;
}) {
  const body = (
    <>
      <p className="dash-kpi-label">{label}</p>
      <p className="dash-kpi-value">{value}</p>
      {hint ? <span className="dash-kpi-hint">{hint}</span> : null}
    </>
  );
  if (href) {
    return (
      <Link to={href} className={`dash-kpi${tone ? ` tone-${tone}` : ''}`}>
        {body}
      </Link>
    );
  }
  return <div className={`dash-kpi${tone ? ` tone-${tone}` : ''}`}>{body}</div>;
}
