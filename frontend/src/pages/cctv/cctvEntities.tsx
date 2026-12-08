import type { ReactNode } from 'react';
import StatusBadge from '../../components/ui/StatusBadge';
import {
  dash,
  fmtDate,
  fmtMoney,
  formatLkPhone,
  phoneTelHref,
  statusLabel,
  statusTone,
  str,
  type CctvRow,
  type EquipmentType,
} from './cctvUtils';

export type FieldType =
  | 'text'
  | 'number'
  | 'date'
  | 'textarea'
  | 'select'
  | 'company'
  | 'location'
  | 'lookup_recorder'
  | 'lookup_network'
  | 'lookup_equipment';

export type FieldDef = {
  key: string;
  label: string;
  type?: FieldType;
  options?: { value: string; label: string }[];
  required?: boolean;
  full?: boolean;
  placeholder?: string;
  /** Only editable while creating. */
  createOnly?: boolean;
};

export type ColumnDef = {
  key: string;
  label: string;
  render?: (row: CctvRow) => ReactNode;
};

export type EntityId = 'recorders' | 'cameras' | 'network' | 'contacts' | 'maintenance';

export type EntityConfig = {
  id: EntityId;
  singular: string;
  plural: string;
  path: string;
  equipmentType?: EquipmentType;
  /** Name of the status field on the row (used for filter/decommission). */
  statusKey?: string;
  statusOptions?: { value: string; label: string }[];
  typeFilter?: { key: string; label: string; options: string[] };
  searchPlaceholder: string;
  columns: ColumnDef[];
  fields: FieldDef[];
  /** Fields pre-filled when adding a new record. */
  defaults?: Record<string, string>;
  canDelete?: boolean;
};

const OPERATIONAL: { value: string; label: string }[] = [
  { value: 'working', label: 'Working' },
  { value: 'not_working', label: 'Not working' },
  { value: 'under_maintenance', label: 'Under maintenance' },
  { value: 'decommissioned', label: 'Decommissioned' },
];

const MAINT_STATUS: { value: string; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
];

const opts = (xs: string[]) => xs.map((x) => ({ value: x, label: x }));

function site(r: CctvRow): ReactNode {
  const name = str(r.site_name) || str(r.location_name);
  return <strong>{dash(name)}</strong>;
}

function pair(a: unknown, b: unknown): ReactNode {
  return (
    <>
      <div>{dash(a)}</div>
      <div style={{ color: 'var(--muted)', fontSize: '0.8rem' }}>{dash(b)}</div>
    </>
  );
}

function sn(v: unknown): ReactNode {
  return (
    <span className="cctv-sn" title={str(v)}>
      {dash(v)}
    </span>
  );
}

function ip(v: unknown): ReactNode {
  return str(v) ? <code className="cctv-ip">{str(v)}</code> : '—';
}

function opStatus(r: CctvRow): ReactNode {
  const s = r.operational_status;
  return <StatusBadge tone={statusTone(s)} label={statusLabel(s)} />;
}

/** Recording column: days when known, text fallback, otherwise a muted "Missing" badge. */
function recordingCell(r: CctvRow): ReactNode {
  const days = r.recording_duration_days;
  if (days != null && str(days) !== '') return `${days} days`;
  if (str(r.recording_duration)) return str(r.recording_duration);
  return <StatusBadge tone="neutral" label="Missing" />;
}

function tag(r: CctvRow): ReactNode {
  return <span className="cctv-sn">{dash(r.asset_tag)}</span>;
}

const COMMON_SITE_FIELDS: FieldDef[] = [
  { key: 'company_id', label: 'Company', type: 'company' },
  { key: 'location_id', label: 'Location', type: 'location' },
  { key: 'site_name', label: 'Site / branch name', required: true },
  { key: 'asset_tag', label: 'Asset tag', placeholder: 'Auto-generated if blank', createOnly: true },
];

export const CCTV_ENTITIES: Record<EntityId, EntityConfig> = {
  recorders: {
    id: 'recorders',
    singular: 'DVR / NVR',
    plural: 'DVR / NVR',
    path: '/api/cctv/recorders',
    equipmentType: 'recorder',
    statusKey: 'operational_status',
    statusOptions: OPERATIONAL,
    typeFilter: {
      key: 'device_type',
      label: 'Type',
      options: ['DVR', 'NVR', 'XVR', 'Hybrid', 'SIM Camera', 'IP Camera'],
    },
    searchPlaceholder: 'Search location, model, serial, brand…',
    defaults: { device_type: 'DVR', operational_status: 'working' },
    columns: [
      { key: 'site_name', label: 'Location', render: site },
      { key: 'device_type', label: 'Device type', render: (r) => dash(r.device_type) },
      { key: 'brand', label: 'Brand', render: (r) => dash(r.brand) },
      { key: 'model', label: 'Model', render: (r) => dash(r.model) },
      { key: 'hdd_capacity', label: 'HDD', render: (r) => dash(r.hdd_capacity) },
      { key: 'channel_capacity', label: 'Channels', render: (r) => dash(r.channel_capacity) },
      { key: 'connected_camera_count', label: 'Cameras', render: (r) => dash(r.connected_camera_count) },
      {
        key: 'recording_duration',
        label: 'Recording',
        render: recordingCell,
      },
      { key: 'serial_number', label: 'S/N', render: (r) => sn(r.serial_number) },
      { key: 'operational_status', label: 'Status', render: opStatus },
    ],
    fields: [
      ...COMMON_SITE_FIELDS,
      {
        key: 'device_type',
        label: 'Device type',
        type: 'select',
        options: opts(['DVR', 'NVR', 'XVR', 'Hybrid', 'SIM Camera', 'IP Camera']),
      },
      { key: 'brand', label: 'Brand' },
      { key: 'model', label: 'Model number' },
      { key: 'serial_number', label: 'Serial number' },
      { key: 'channel_capacity', label: 'Channels', type: 'number' },
      { key: 'connected_camera_count', label: 'Camera count', type: 'number' },
      { key: 'hdd_capacity', label: 'HDD capacity', placeholder: 'e.g. 4TB' },
      { key: 'additional_hdd_info', label: 'Additional HDD info', type: 'textarea', full: true },
      { key: 'recording_duration_days', label: 'Recording duration (days)', type: 'number', placeholder: 'e.g. 19' },
      { key: 'recording_duration', label: 'Recording duration (text)', placeholder: 'e.g. 19 Days' },
      {
        key: 'additional_specification',
        label: 'Additional specification',
        placeholder: 'Preserved spreadsheet value (e.g. 2.8MM)',
      },
      { key: 'imei', label: 'IMEI (SIM cameras)' },
      { key: 'ip_address', label: 'IP address' },
      { key: 'installation_date', label: 'Installation date', type: 'date' },
      { key: 'warranty_expiry', label: 'Warranty expiry', type: 'date' },
      { key: 'supplier', label: 'Supplier' },
      { key: 'operational_status', label: 'Status', type: 'select', options: OPERATIONAL },
      { key: 'remarks', label: 'Remarks', type: 'textarea', full: true },
    ],
  },

  cameras: {
    id: 'cameras',
    singular: 'Camera',
    plural: 'Camera Inventory',
    path: '/api/cctv/cameras',
    equipmentType: 'camera',
    statusKey: 'operational_status',
    statusOptions: OPERATIONAL,
    typeFilter: {
      key: 'camera_type',
      label: 'Type',
      options: ['IP', 'Analog', 'PTZ', 'Dome', 'Bullet', 'Wireless', 'SIM'],
    },
    searchPlaceholder: 'Search tag, location, IP, serial, floor…',
    defaults: { camera_type: 'IP', operational_status: 'working' },
    columns: [
      { key: 'site_name', label: 'Location', render: site },
      { key: 'camera_type', label: 'Type', render: (r) => dash(r.camera_type) },
      { key: 'brand', label: 'Brand / Model', render: (r) => pair(r.brand, r.model) },
      { key: 'serial_number', label: 'S/N', render: (r) => sn(r.serial_number) },
      { key: 'physical_location', label: 'Placement', render: (r) => pair(r.physical_location, r.floor) },
      {
        key: 'recorder_id',
        label: 'Recorder',
        render: (r) => dash(r.recorder_asset_tag ?? r.recorder_name ?? r.recorder_id),
      },
      { key: 'imei', label: 'IMEI', render: (r) => dash(r.imei) },
      { key: 'operational_status', label: 'Status', render: opStatus },
    ],
    fields: [
      ...COMMON_SITE_FIELDS,
      {
        key: 'camera_type',
        label: 'Camera type',
        type: 'select',
        options: opts(['IP', 'Analog', 'PTZ', 'Dome', 'Bullet', 'Wireless', 'SIM']),
      },
      { key: 'floor', label: 'Floor' },
      { key: 'department', label: 'Department' },
      { key: 'physical_location', label: 'Physical location / area', placeholder: 'e.g. Front entrance' },
      { key: 'brand', label: 'Brand' },
      { key: 'model', label: 'Model' },
      { key: 'serial_number', label: 'Serial number' },
      { key: 'resolution', label: 'Resolution' },
      { key: 'lens_specification', label: 'Lens specification' },
      {
        key: 'additional_specification',
        label: 'Additional specification',
        placeholder: 'Preserved spreadsheet value (e.g. 2.8MM)',
      },
      { key: 'imei', label: 'IMEI (SIM cameras)' },
      { key: 'ip_address', label: 'IP address' },
      { key: 'mac_address', label: 'MAC address' },
      { key: 'recorder_id', label: 'Recorder', type: 'lookup_recorder' },
      { key: 'network_device_id', label: 'Network device / switch', type: 'lookup_network' },
      { key: 'switch_port', label: 'Switch port' },
      { key: 'installation_date', label: 'Installation date', type: 'date' },
      { key: 'warranty_expiry', label: 'Warranty expiry', type: 'date' },
      { key: 'invoice_no', label: 'Invoice no.' },
      { key: 'invoice_date', label: 'Invoice date', type: 'date' },
      { key: 'operational_status', label: 'Status', type: 'select', options: OPERATIONAL },
      { key: 'remarks', label: 'Remarks', type: 'textarea', full: true },
    ],
  },

  network: {
    id: 'network',
    singular: 'Network Device',
    plural: 'Network Devices',
    path: '/api/cctv/network-devices',
    equipmentType: 'network',
    statusKey: 'operational_status',
    statusOptions: OPERATIONAL,
    typeFilter: {
      key: 'device_type',
      label: 'Type',
      options: ['PoE Switch', 'Switch', 'Router', 'Access Point', 'Media Converter', 'Other'],
    },
    searchPlaceholder: 'Search tag, site, model, serial, IP…',
    defaults: { device_type: 'PoE Switch', operational_status: 'working' },
    columns: [
      { key: 'asset_tag', label: 'Asset tag', render: tag },
      { key: 'site_name', label: 'Site', render: site },
      { key: 'floor', label: 'Floor', render: (r) => dash(r.floor) },
      { key: 'device_type', label: 'Type', render: (r) => dash(r.device_type) },
      { key: 'brand', label: 'Brand / Model', render: (r) => pair(r.brand, r.model) },
      { key: 'serial_number', label: 'S/N', render: (r) => sn(r.serial_number) },
      { key: 'port_capacity', label: 'Ports', render: (r) => dash(r.port_capacity) },
      { key: 'ip_address', label: 'IP', render: (r) => ip(r.ip_address) },
      { key: 'invoice_no', label: 'Invoice', render: (r) => pair(r.invoice_no, fmtDate(r.invoice_date)) },
      { key: 'warranty_expiry', label: 'Warranty', render: (r) => fmtDate(r.warranty_expiry) },
      { key: 'operational_status', label: 'Status', render: opStatus },
    ],
    fields: [
      ...COMMON_SITE_FIELDS,
      {
        key: 'device_type',
        label: 'Device type',
        type: 'select',
        options: opts(['PoE Switch', 'Switch', 'Router', 'Access Point', 'Media Converter', 'Other']),
      },
      { key: 'brand', label: 'Brand' },
      { key: 'model', label: 'Model' },
      { key: 'serial_number', label: 'Serial number' },
      { key: 'ip_address', label: 'IP address' },
      { key: 'port_capacity', label: 'Port capacity', type: 'number' },
      { key: 'floor', label: 'Floor' },
      { key: 'installation_date', label: 'Installation date', type: 'date' },
      { key: 'warranty_expiry', label: 'Warranty expiry', type: 'date' },
      { key: 'invoice_no', label: 'Invoice no.' },
      { key: 'invoice_date', label: 'Invoice date', type: 'date' },
      { key: 'operational_status', label: 'Status', type: 'select', options: OPERATIONAL },
      { key: 'remarks', label: 'Remarks', type: 'textarea', full: true },
    ],
  },

  contacts: {
    id: 'contacts',
    singular: 'Service Contact',
    plural: 'Service Contacts',
    path: '/api/cctv/contacts',
    searchPlaceholder: 'Search site, person, phone, provider…',
    canDelete: true,
    columns: [
      { key: 'site_name', label: 'Site', render: site },
      { key: 'service_person', label: 'Service person', render: (r) => dash(r.service_person) },
      { key: 'service_provider', label: 'Provider', render: (r) => dash(r.service_provider) },
      {
        key: 'phone_primary',
        label: 'Contact numbers',
        render: (r) => {
          const phones = [r.phone_primary, r.phone_secondary].map(str).filter(Boolean);
          if (!phones.length) return '—';
          return (
            <div className="cctv-phones">
              {phones.map((p) => (
                <a key={p} className="cctv-phone" href={phoneTelHref(p)}>
                  {formatLkPhone(p)}
                </a>
              ))}
            </div>
          );
        },
      },
      { key: 'remarks', label: 'Remarks', render: (r) => dash(r.remarks) },
    ],
    fields: [
      { key: 'company_id', label: 'Company', type: 'company' },
      { key: 'location_id', label: 'Location', type: 'location' },
      { key: 'site_name', label: 'Site / branch name', required: true },
      { key: 'service_person', label: 'Service person' },
      { key: 'phone_primary', label: 'Primary phone' },
      { key: 'phone_secondary', label: 'Secondary phone' },
      { key: 'service_provider', label: 'Service provider' },
      { key: 'remarks', label: 'Remarks', type: 'textarea', full: true },
    ],
  },

  maintenance: {
    id: 'maintenance',
    singular: 'Maintenance',
    plural: 'Maintenance',
    path: '/api/cctv/maintenance',
    statusKey: 'maintenance_status',
    statusOptions: MAINT_STATUS,
    typeFilter: { key: 'equipment_type', label: 'Equipment', options: ['recorder', 'camera', 'network'] },
    searchPlaceholder: 'Search tag, problem, technician, provider…',
    canDelete: true,
    defaults: { equipment_type: 'recorder', maintenance_status: 'open' },
    columns: [
      { key: 'asset_tag', label: 'Equipment', render: (r) => pair(r.asset_tag, r.equipment_type) },
      { key: 'problem', label: 'Problem', render: (r) => <span title={str(r.problem)}>{dash(r.problem)}</span> },
      { key: 'reported_date', label: 'Reported', render: (r) => fmtDate(r.reported_date) },
      { key: 'assigned_technician', label: 'Technician', render: (r) => pair(r.assigned_technician, r.service_provider) },
      { key: 'repair_cost', label: 'Cost', render: (r) => fmtMoney(r.repair_cost) },
      { key: 'completion_date', label: 'Completed', render: (r) => fmtDate(r.completion_date) },
      {
        key: 'maintenance_status',
        label: 'Status',
        render: (r) => <StatusBadge tone={statusTone(r.maintenance_status)} label={statusLabel(r.maintenance_status)} />,
      },
    ],
    fields: [
      {
        key: 'equipment_type',
        label: 'Equipment type',
        type: 'select',
        required: true,
        createOnly: true,
        options: [
          { value: 'recorder', label: 'Recorder' },
          { value: 'camera', label: 'Camera' },
          { value: 'network', label: 'Network device' },
        ],
      },
      { key: 'equipment_id', label: 'Equipment', type: 'lookup_equipment', required: true, createOnly: true },
      { key: 'problem', label: 'Problem', type: 'textarea', required: true, full: true },
      { key: 'reported_date', label: 'Reported date', type: 'date' },
      { key: 'maintenance_status', label: 'Status', type: 'select', options: MAINT_STATUS },
      { key: 'assigned_technician', label: 'Assigned technician' },
      { key: 'service_provider', label: 'Service provider' },
      { key: 'repair_cost', label: 'Repair cost', type: 'number' },
      { key: 'completion_date', label: 'Completion date', type: 'date' },
      { key: 'next_maintenance_date', label: 'Next maintenance date', type: 'date' },
      { key: 'equipment_label', label: 'Equipment label', placeholder: 'e.g. Front gate DVR' },
      { key: 'action_taken', label: 'Action taken', type: 'textarea', full: true },
      { key: 'remarks', label: 'Remarks', type: 'textarea', full: true },
    ],
  },
};
