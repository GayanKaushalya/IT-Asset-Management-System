import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Modal } from '../../components/ui/Modal';
import { api } from '../../services/client';
import {
  buildCctvQrText,
  cctvQrFileName,
  dash,
  EQUIPMENT_TYPE_LABEL,
  unwrapObject,
  type CctvQrSource,
  type CctvRow,
  type EquipmentType,
} from './cctvUtils';

type Props = {
  open: boolean;
  type: EquipmentType | null;
  row: CctvRow | null;
  onClose: () => void;
};

async function buildLabelPng(qrDataUrl: string, item: CctvQrSource): Promise<string> {
  const qrImg = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load QR image'));
    img.src = qrDataUrl;
  });
  const typeKey = String(item.type ?? '') as EquipmentType;
  const rows: [string, string][] = [
    ['Asset ID', dash(item.asset_tag)],
    ['Type', EQUIPMENT_TYPE_LABEL[typeKey] ?? dash(item.type)],
    ['SN', dash(item.serial_number)],
    ['Brand', dash(item.brand)],
    ['Model', dash(item.model)],
  ];
  const pad = 28;
  const qrSize = 280;
  const gap = 28;
  const labelColW = 90;
  const valueColW = 320;
  const lineH = 34;
  const titleH = 36;
  const contentH = Math.max(qrSize, titleH + rows.length * lineH);
  const width = pad + qrSize + gap + labelColW + valueColW + pad;
  const height = pad + contentH + pad;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas not available');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, width - 2, height - 2);
  ctx.drawImage(qrImg, pad, pad + (contentH - qrSize) / 2, qrSize, qrSize);
  const textX = pad + qrSize + gap;
  let y = pad + 8;
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 20px Segoe UI, Arial, sans-serif';
  ctx.fillText('Indra Group CCTV Equipment', textX, y + 18);
  y += titleH + 8;
  for (const [label, value] of rows) {
    ctx.font = '600 15px Segoe UI, Arial, sans-serif';
    ctx.fillStyle = '#64748b';
    ctx.fillText(label, textX, y + 18);
    ctx.fillStyle = '#0f172a';
    ctx.fillText(value.length > 34 ? `${value.slice(0, 33)}…` : value, textX + labelColW, y + 18);
    y += lineH;
  }
  return canvas.toDataURL('image/png');
}

export default function CctvQrModal({ open, type, row, onClose }: Props) {
  const [item, setItem] = useState<CctvQrSource | null>(null);
  const [dataUrl, setDataUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (!open || !row || !type) {
      setItem(null);
      setDataUrl('');
      setError('');
      return;
    }
    let cancelled = false;
    const fallback: CctvQrSource = {
      asset_tag: row.asset_tag,
      brand: row.brand,
      model: row.model,
      serial_number: row.serial_number,
      type,
    };
    setBusy(true);
    setError('');
    setDataUrl('');
    void (async () => {
      let payload: CctvQrSource = fallback;
      try {
        const res = await api<unknown>(`/api/cctv/equipment/${type}/${row.id}/qr`);
        payload = { ...fallback, ...unwrapObject<CctvQrSource>(res) };
        if (!payload.type) payload.type = type;
      } catch {
        /* fall back to row data so the label can still be printed */
      }
      try {
        const url = await QRCode.toDataURL(buildCctvQrText(payload), {
          errorCorrectionLevel: 'M',
          margin: 2,
          width: 360,
          color: { dark: '#0f172a', light: '#ffffff' },
        });
        if (!cancelled) {
          setItem(payload);
          setDataUrl(url);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not generate QR');
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, row, type]);

  async function download() {
    if (!dataUrl || !item) return;
    setDownloading(true);
    setError('');
    try {
      const labelUrl = await buildLabelPng(dataUrl, item);
      const a = document.createElement('a');
      a.href = labelUrl;
      a.download = cctvQrFileName(item);
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Download failed');
    } finally {
      setDownloading(false);
    }
  }

  async function print() {
    if (!dataUrl || !item) return;
    try {
      const labelUrl = await buildLabelPng(dataUrl, item);
      const w = window.open('', '_blank', 'width=720,height=420');
      if (!w) throw new Error('Pop-up blocked — allow pop-ups to print');
      w.document.write(
        `<!doctype html><title>CCTV QR</title><style>body{margin:0;display:grid;place-items:center;min-height:100vh}img{max-width:100%}@media print{@page{margin:8mm}}</style><img src="${labelUrl}" onload="window.focus();window.print()">`,
      );
      w.document.close();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Print failed');
    }
  }

  const typeLabel = type ? EQUIPMENT_TYPE_LABEL[type] : 'Equipment';

  return (
    <Modal
      open={open && !!row}
      title="Equipment QR code"
      eyebrow={String(row?.asset_tag ?? typeLabel)}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-soft" onClick={onClose}>
            Close
          </button>
          <button type="button" className="btn btn-soft" disabled={!dataUrl || busy} onClick={() => void print()}>
            Print
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!dataUrl || busy || downloading}
            onClick={() => void download()}
          >
            {downloading ? 'Preparing…' : 'Download QR'}
          </button>
        </>
      }
    >
      <div className="cctv-qr-modal">
        <div className="asset-qr-preview">
          {busy ? <p className="asset-qr-muted">Generating…</p> : null}
          {error ? <p className="error-text">{error}</p> : null}
          {dataUrl ? <img src={dataUrl} alt={`QR for ${String(item?.asset_tag ?? 'equipment')}`} width={220} height={220} /> : null}
        </div>
        <div className="asset-qr-details">
          <p className="asset-qr-muted">When scanned, the phone shows:</p>
          <dl>
            <div>
              <dt>Asset ID</dt>
              <dd>{dash(item?.asset_tag)}</dd>
            </div>
            <div>
              <dt>Type</dt>
              <dd>{typeLabel}</dd>
            </div>
            <div>
              <dt>SN</dt>
              <dd>{dash(item?.serial_number)}</dd>
            </div>
            <div>
              <dt>Brand</dt>
              <dd>{dash(item?.brand)}</dd>
            </div>
            <div>
              <dt>Model</dt>
              <dd>{dash(item?.model)}</dd>
            </div>
          </dl>
          <p className="asset-qr-hint">Passwords and credentials are never encoded. Print or stick this label on the device.</p>
        </div>
      </div>
      <style>{`
        .cctv-qr-modal {
          display: grid;
          grid-template-columns: minmax(200px, 240px) 1fr;
          gap: 1.1rem;
          align-items: start;
        }
        @media (max-width: 640px) { .cctv-qr-modal { grid-template-columns: 1fr; } }
        .cctv-qr-modal .asset-qr-preview {
          display: flex; align-items: center; justify-content: center;
          min-height: 220px; padding: 0.75rem;
          border: 1px solid var(--border); border-radius: 12px; background: #fff;
        }
        .cctv-qr-modal .asset-qr-preview img { display: block; width: 220px; height: 220px; }
        .cctv-qr-modal .asset-qr-details dl { margin: 0; display: grid; gap: 0.45rem; }
        .cctv-qr-modal .asset-qr-details dl > div {
          display: grid; grid-template-columns: 5.5rem 1fr; gap: 0.4rem; font-size: 0.9rem;
        }
        .cctv-qr-modal .asset-qr-details dt { margin: 0; color: var(--muted); font-weight: 600; }
        .cctv-qr-modal .asset-qr-details dd { margin: 0; word-break: break-word; }
        .cctv-qr-modal .asset-qr-muted { margin: 0 0 0.65rem; color: var(--muted); font-size: 0.88rem; }
        .cctv-qr-modal .asset-qr-hint { margin: 0.85rem 0 0; color: var(--muted); font-size: 0.82rem; }
      `}</style>
    </Modal>
  );
}
