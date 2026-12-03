import { useMemo, useState } from 'react';
import PageHeader from '../components/ui/PageHeader';
import { EmptyState } from '../components/ui/EmptyState';
import { useAuth } from '../auth/AuthContext';
import { canAccessCctv, canManageCctv } from '../auth/permissions';
import CctvInventoryTab from './cctv/CctvInventoryTab';
import CctvOverviewTab from './cctv/CctvOverviewTab';
import CctvQrTab from './cctv/CctvQrTab';
import CctvReportsTab from './cctv/CctvReportsTab';
import CctvWarrantyTab from './cctv/CctvWarrantyTab';
import { CCTV_ENTITIES } from './cctv/cctvEntities';
import { CCTV_COMPANY_TABS, type CctvCompanyTab } from './cctv/cctvUtils';
import { resolveCompany, useOrgMeta, type CctvScope } from './cctv/useCctv';

type CctvSection =
  | 'overview'
  | 'recorders'
  | 'cameras'
  | 'network'
  | 'contacts'
  | 'maintenance'
  | 'warranty'
  | 'qr'
  | 'reports';

const SECTIONS: { id: CctvSection; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'recorders', label: 'Recorders' },
  { id: 'cameras', label: 'Cameras' },
  { id: 'network', label: 'Network' },
  { id: 'contacts', label: 'Contacts' },
  { id: 'maintenance', label: 'Maintenance' },
  { id: 'warranty', label: 'Warranty' },
  { id: 'qr', label: 'QR' },
  { id: 'reports', label: 'Reports' },
];

const SUBTITLES: Record<CctvSection, string> = {
  overview: 'Fleet health, warranty alerts and maintenance at a glance',
  recorders: 'DVR / NVR / XVR register',
  cameras: 'IP & analog camera register',
  network: 'PoE switches and CCTV network equipment',
  contacts: 'Service contacts by branch / site',
  maintenance: 'Repair and service history',
  warranty: 'Warranty status for all CCTV equipment',
  qr: 'Generate printable QR labels for equipment',
  reports: 'Load CCTV reports and export to CSV',
};

export default function CctvPage() {
  const { user } = useAuth();
  const [section, setSection] = useState<CctvSection>('overview');
  const [companyTab, setCompanyTab] = useState<CctvCompanyTab>('');
  const { companies, locations } = useOrgMeta();

  const company = useMemo(() => resolveCompany(companies, companyTab), [companies, companyTab]);
  const scope = useMemo<CctvScope>(
    () => ({ company: companyTab, companyId: company ? Number(company.id) : null }),
    [companyTab, company],
  );

  if (!canAccessCctv(user)) {
    return (
      <main className="page page--fill">
        <PageHeader eyebrow="Asset Management" title="CCTV" subtitle="Camera & recorder management" />
        <EmptyState
          title="Access Denied"
          description="Your role does not have permission to view CCTV management. Contact an IT administrator."
        />
      </main>
    );
  }

  const canManage = canManageCctv(user);
  const companyLabel = CCTV_COMPANY_TABS.find((t) => t.id === companyTab)?.label ?? 'All';

  // `key` resets tab-local filters when the company tab changes.
  const tabKey = `${section}:${companyTab}`;

  return (
    <main className="page page--fill">
      <PageHeader
        eyebrow="Asset Management"
        title="CCTV"
        subtitle={`${SUBTITLES[section]} · ${companyLabel === 'All' ? 'All companies' : companyLabel}${canManage ? '' : ' · view only'}`}
      />

      <div className="tabs-secondary" role="tablist" aria-label="CCTV sections">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={section === s.id}
            className={`tab-btn${section === s.id ? ' active' : ''}`}
            onClick={() => setSection(s.id)}
          >
            {s.label}
          </button>
        ))}
      </div>

      <div className="tabs-secondary cctv-company-tabs" role="tablist" aria-label="Company">
        {CCTV_COMPANY_TABS.map((t) => (
          <button
            key={t.id || 'all'}
            type="button"
            role="tab"
            aria-selected={companyTab === t.id}
            className={`tab-btn${companyTab === t.id ? ' active' : ''}`}
            onClick={() => setCompanyTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {section === 'overview' ? <CctvOverviewTab key={tabKey} scope={scope} locations={locations} /> : null}
      {section === 'recorders' || section === 'cameras' || section === 'network' || section === 'contacts' || section === 'maintenance' ? (
        <CctvInventoryTab
          key={tabKey}
          config={CCTV_ENTITIES[section]}
          scope={scope}
          companies={companies}
          locations={locations}
          canManage={canManage}
        />
      ) : null}
      {section === 'warranty' ? <CctvWarrantyTab key={tabKey} scope={scope} /> : null}
      {section === 'qr' ? <CctvQrTab key={tabKey} scope={scope} /> : null}
      {section === 'reports' ? <CctvReportsTab key={tabKey} scope={scope} /> : null}

      <style>{`
        .cctv-company-tabs .tab-btn { padding: 0.22rem 0.65rem; font-size: 0.76rem; }
        .cctv-filter-grid {
          grid-template-columns: minmax(14rem, 1.6fr) repeat(auto-fit, minmax(9rem, 1fr));
          align-items: end;
        }
        .cctv-phones { display: flex; flex-wrap: wrap; gap: 0.35rem 0.65rem; }
        .cctv-phone {
          color: var(--primary);
          font-weight: 650;
          text-decoration: none;
          white-space: nowrap;
        }
        .cctv-phone:hover { text-decoration: underline; }
        .cctv-sn {
          display: inline-block;
          max-width: 14rem;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          vertical-align: bottom;
          font-size: 0.8rem;
          font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        }
        .cctv-ip {
          font-size: 0.82rem;
          background: var(--neutral-soft);
          border-radius: 6px;
          padding: 0.12rem 0.4rem;
        }
        .cctv-actions { display: flex; gap: 0.35rem; flex-wrap: nowrap; justify-content: flex-end; }
        .cctv-btn-sm { padding: 0.2rem 0.55rem; font-size: 0.76rem; white-space: nowrap; }
        .cctv-row-muted td { opacity: 0.6; }
        .cctv-overview-grid {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(22rem, 1fr));
          gap: 0.9rem;
        }
        .cctv-toolbar { display: flex; align-items: center; gap: 0.75rem; flex-wrap: wrap; width: 100%; }
      `}</style>
    </main>
  );
}
