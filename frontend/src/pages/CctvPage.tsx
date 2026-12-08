import { useMemo, useRef, useState } from 'react';
import PageHeader from '../components/ui/PageHeader';
import { EmptyState } from '../components/ui/EmptyState';
import { useAuth } from '../auth/AuthContext';
import { canAccessCctv, canManageCctv } from '../auth/permissions';
import CctvImportTab from './cctv/CctvImportTab';
import CctvInventoryTab, { type CctvInventoryTabHandle } from './cctv/CctvInventoryTab';
import CctvOverviewTab, { type OverviewNavigate } from './cctv/CctvOverviewTab';
import CctvQrTab from './cctv/CctvQrTab';
import CctvReportsTab from './cctv/CctvReportsTab';
import CctvWarrantyTab from './cctv/CctvWarrantyTab';
import { CCTV_ENTITIES, type EntityId } from './cctv/cctvEntities';
import { CCTV_COMPANY_TABS, type CctvCompanyTab } from './cctv/cctvUtils';
import { resolveCompany, useOrgMeta, type CctvScope } from './cctv/useCctv';

type SectionFilters = {
  status?: string;
  typeVal?: string;
  locationId?: string;
  warrantyFilter?: 'active' | 'expiring_30' | 'expiring_60' | 'expired';
};

type CctvSection =
  | 'overview'
  | 'recorders'
  | 'cameras'
  | 'network'
  | 'contacts'
  | 'maintenance'
  | 'warranty'
  | 'qr'
  | 'import'
  | 'reports';

/** Exact navigation labels from the CCTV module design. */
const SECTIONS: { id: CctvSection; label: string }[] = [
  { id: 'overview', label: 'CCTV Overview' },
  { id: 'recorders', label: 'DVR / NVR' },
  { id: 'cameras', label: 'Camera Inventory' },
  { id: 'network', label: 'Network Devices' },
  { id: 'contacts', label: 'Service Contacts' },
  { id: 'maintenance', label: 'Maintenance' },
  { id: 'warranty', label: 'Warranty' },
  { id: 'qr', label: 'QR Management' },
  { id: 'import', label: 'Import / Export' },
  { id: 'reports', label: 'Reports' },
];

const SECTION_TITLES: Record<CctvSection, string> = {
  overview: 'CCTV Overview',
  recorders: 'DVR / NVR',
  cameras: 'Camera Inventory',
  network: 'Network Devices',
  contacts: 'Service Contacts',
  maintenance: 'Maintenance',
  warranty: 'Warranty',
  qr: 'QR Management',
  import: 'Import / Export',
  reports: 'Reports',
};

const SECTION_SUBTITLES: Record<CctvSection, string> = {
  overview: 'Live CCTV fleet counts by company, branch, type and operational status',
  recorders: 'DVR / NVR register — channels, HDD, cameras, warranty and status',
  cameras: 'IP, analog and related cameras across all Indra Group locations',
  network: 'PoE switches and CCTV network equipment',
  contacts: 'Service contacts by company, branch and location',
  maintenance: 'Equipment maintenance history and repair tracking',
  warranty: 'Active, expiring and expired CCTV warranties',
  qr: 'Printable QR labels for CCTV equipment (no credentials)',
  import: 'Bulk import DVR / NVR records from CSV and export the current company (no passwords)',
  reports: 'Company / branch inventory, registers and CSV exports',
};

const ADD_LABEL: Partial<Record<CctvSection, string>> = {
  recorders: '+ Add DVR / NVR',
  cameras: '+ Add camera',
  network: '+ Add network device',
  contacts: '+ Add contact',
  maintenance: '+ Add maintenance',
};

const ENTITY_BY_SECTION: Partial<Record<CctvSection, EntityId>> = {
  recorders: 'recorders',
  cameras: 'cameras',
  network: 'network',
  contacts: 'contacts',
  maintenance: 'maintenance',
};

export default function CctvPage() {
  const { user } = useAuth();
  const [section, setSection] = useState<CctvSection>('overview');
  const [companyTab, setCompanyTab] = useState<CctvCompanyTab>('IT');
  const [sectionFilters, setSectionFilters] = useState<SectionFilters>({});
  const { companies, locations } = useOrgMeta();
  const inventoryRef = useRef<CctvInventoryTabHandle>(null);

  const company = useMemo(() => resolveCompany(companies, companyTab), [companies, companyTab]);
  const scope = useMemo<CctvScope>(
    () => ({ company: companyTab, companyId: company ? Number(company.id) : null }),
    [companyTab, company],
  );

  function goSection(id: CctvSection, filters: SectionFilters = {}) {
    setSectionFilters(filters);
    setSection(id);
  }

  function openFromOverview(target: OverviewNavigate) {
    goSection(target.section, {
      status: target.status,
      typeVal: target.typeVal,
      warrantyFilter: target.warrantyFilter,
    });
  }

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
  const entityId = ENTITY_BY_SECTION[section];
  const filterKey = [
    sectionFilters.status ?? '',
    sectionFilters.typeVal ?? '',
    sectionFilters.locationId ?? '',
    sectionFilters.warrantyFilter ?? '',
  ].join('|');
  const tabKey = `${section}:${companyTab}:${filterKey}`;
  const addLabel = ADD_LABEL[section];

  return (
    <main className="page page--fill">
      <PageHeader
        eyebrow="Asset Management"
        title={SECTION_TITLES[section]}
        subtitle={`${SECTION_SUBTITLES[section]} · ${companyLabel}${canManage ? '' : ' · view only'}`}
      />

      <div className="tabs-secondary" role="tablist" aria-label="CCTV sections">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={section === s.id}
            className={`tab-btn${section === s.id ? ' active' : ''}`}
            onClick={() => goSection(s.id)}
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
        {canManage && addLabel ? (
          <button
            type="button"
            className="btn btn-primary company-tabs-add"
            onClick={() => inventoryRef.current?.openCreate()}
          >
            {addLabel}
          </button>
        ) : null}
      </div>

      {section === 'overview' ? (
        <CctvOverviewTab key={tabKey} scope={scope} locations={locations} onOpenSection={openFromOverview} />
      ) : null}

      {entityId ? (
        <CctvInventoryTab
          key={tabKey}
          ref={inventoryRef}
          config={CCTV_ENTITIES[entityId]}
          scope={scope}
          companies={companies}
          locations={locations}
          canManage={canManage}
          hideInlineAdd
          initialStatus={sectionFilters.status ?? ''}
          initialType={sectionFilters.typeVal ?? ''}
          initialLocationId={sectionFilters.locationId ?? ''}
        />
      ) : null}

      {section === 'warranty' ? (
        <CctvWarrantyTab key={tabKey} scope={scope} initialFilter={sectionFilters.warrantyFilter ?? 'active'} />
      ) : null}
      {section === 'qr' ? <CctvQrTab key={tabKey} scope={scope} /> : null}
      {section === 'import' ? (
        <CctvImportTab key={tabKey} scope={scope} companyLabel={companyLabel} canManage={canManage} />
      ) : null}
      {section === 'reports' ? <CctvReportsTab key={tabKey} scope={scope} /> : null}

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
        /* Keep inventory readable at 100% width without horizontal scroll */
        .page--fill .asset-data-table td,
        .page--fill .asset-data-table th {
          white-space: nowrap;
        }
        .page--fill .asset-data-table .col-actions {
          width: 1%;
          white-space: nowrap;
        }
        .cctv-overview-grid {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(22rem, 1fr));
          gap: 0.9rem;
        }
      `}</style>
    </main>
  );
}
