import { useMemo, useRef, useState } from 'react';
import PageHeader from '../components/ui/PageHeader';
import { EmptyState } from '../components/ui/EmptyState';
import { useAuth } from '../auth/AuthContext';
import { canAccessCctv, canManageCctv } from '../auth/permissions';
import CctvImportTab from './cctv/CctvImportTab';
import CctvInventoryTab, { type CctvInventoryTabHandle } from './cctv/CctvInventoryTab';
import { CCTV_ENTITIES } from './cctv/cctvEntities';
import { CCTV_COMPANY_TABS, type CctvCompanyTab } from './cctv/cctvUtils';
import { resolveCompany, useOrgMeta, type CctvScope } from './cctv/useCctv';

type CctvSection = 'inventory' | 'import';

const SECTIONS: { id: CctvSection; label: string }[] = [
  { id: 'inventory', label: 'CCTV Inventory' },
  { id: 'import', label: 'Import / Export' },
];

export default function CctvPage() {
  const { user } = useAuth();
  const [section, setSection] = useState<CctvSection>('inventory');
  const [companyTab, setCompanyTab] = useState<CctvCompanyTab>('IT');
  const { companies, locations } = useOrgMeta();
  const inventoryRef = useRef<CctvInventoryTabHandle>(null);

  const company = useMemo(() => resolveCompany(companies, companyTab), [companies, companyTab]);
  const scope = useMemo<CctvScope>(
    () => ({ company: companyTab, companyId: company ? Number(company.id) : null }),
    [companyTab, company],
  );

  if (!canAccessCctv(user)) {
    return (
      <main className="page page--fill">
        <PageHeader eyebrow="Asset Management" title="CCTV" subtitle="Authorised IT Department access only" />
        <EmptyState
          title="Access Denied"
          description="CCTV is restricted to IT Department users. Sign in with an IT admin / IT staff account."
        />
      </main>
    );
  }

  const canManage = canManageCctv(user);
  const companyLabel = CCTV_COMPANY_TABS.find((t) => t.id === companyTab)?.label ?? 'ITL';
  const tabKey = `${section}:${companyTab}`;

  return (
    <main className="page page--fill">
      <PageHeader
        eyebrow="Asset Management"
        title={section === 'import' ? 'Import / Export' : 'CCTV Inventory'}
        subtitle={
          section === 'import'
            ? `Bulk import DVR / NVR records from CSV and export the current company (no passwords) · ${companyLabel}`
            : `Essential CCTV equipment by location · click a row for full details, IP and QR · ${companyLabel}${
                canManage ? '' : ' · view only'
              }`
        }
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

      <div className="tabs-secondary company-tabs-row">
        {CCTV_COMPANY_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`tab-btn${companyTab === tab.id ? ' active' : ''}`}
            onClick={() => setCompanyTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
        {canManage && section === 'inventory' ? (
          <button
            type="button"
            className="btn btn-primary company-tabs-add"
            onClick={() => inventoryRef.current?.openCreate()}
          >
            + Add equipment
          </button>
        ) : null}
      </div>

      {section === 'inventory' ? (
        <CctvInventoryTab
          key={tabKey}
          ref={inventoryRef}
          config={CCTV_ENTITIES.recorders}
          scope={scope}
          companies={companies}
          locations={locations}
          canManage={canManage}
          hideInlineAdd
          rowClickOpensView
        />
      ) : null}

      {section === 'import' ? (
        <CctvImportTab key={tabKey} scope={scope} companyLabel={companyLabel} canManage={canManage} />
      ) : null}

      <style>{`
        .tabs-secondary {
          display: flex;
          flex-wrap: wrap;
          gap: 0.45rem;
          margin-bottom: 1rem;
        }
        .company-tabs-row {
          align-items: center;
        }
        .company-tabs-add {
          margin-left: auto;
          white-space: nowrap;
          padding: 0.28rem 0.75rem;
          font-size: 0.8rem;
          line-height: 1.2;
          border-radius: 999px;
          font-weight: 650;
        }
        .cctv-filter-grid {
          grid-template-columns: minmax(14rem, 1.6fr) repeat(auto-fit, minmax(9rem, 1fr));
          align-items: end;
        }
        .cctv-sn {
          display: inline-block;
          max-width: 100%;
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
        .cctv-row-click { cursor: pointer; }
        .cctv-row-click:hover td { background: var(--primary-muted); }
        .page--fill .asset-data-table td,
        .page--fill .asset-data-table th {
          white-space: nowrap;
        }
        .page--fill .asset-data-table .col-actions {
          width: 1%;
          white-space: nowrap;
        }
      `}</style>
    </main>
  );
}
