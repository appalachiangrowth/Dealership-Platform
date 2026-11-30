'use client';

/**
 * The photo upload banner shared by Add Vehicle and Edit Vehicle: a brand-blue spinner, "Uploading photos… (6 of 18)",
 * a percentage and an animated progress bar while photos are on their way; then "✓ 18 photos uploaded" for a moment.
 * Styled on its own (works on the Tailwind pages and on the Add Vehicle page alike).
 */
const UP_CSS = `
.upb{display:flex;flex-direction:column;gap:8px;margin:0 0 12px;padding:12px 14px;border-radius:10px;border:1px solid #93C5FD;background:#EFF6FF;color:#1E3A8A;font-size:14px}
.upb-row{display:flex;align-items:center;gap:10px;min-width:0}
.upb-spin{flex:none;width:20px;height:20px;border-radius:999px;border:2.5px solid #BFDBFE;border-top-color:#2563EB;animation:upb-rot .7s linear infinite}
.upb-t{flex:1;min-width:0;font-weight:600}
.upb-t small{font-weight:500;color:#1D4ED8}
.upb-pct{flex:none;padding:2px 8px;border-radius:999px;background:#2563EB;color:#fff;font-size:12px;font-weight:700;font-variant-numeric:tabular-nums}
.upb-bar{height:8px;border-radius:999px;background:#DBEAFE;overflow:hidden}
.upb-fill{position:relative;height:100%;min-width:6%;border-radius:999px;background:#2563EB;transition:width .35s ease;overflow:hidden}
.upb-fill::after{content:"";position:absolute;inset:0;background:linear-gradient(110deg,transparent 25%,rgba(255,255,255,.45) 50%,transparent 75%);background-size:200% 100%;animation:upb-sheen 1.2s linear infinite}
.upb.ok{border-color:#6EE7B7;background:#ECFDF5;color:#065F46}
.upb-ck{flex:none;display:flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:999px;background:#059669;color:#fff;font-size:12px;font-weight:800}
@keyframes upb-rot{to{transform:rotate(360deg)}}
@keyframes upb-sheen{from{background-position:200% 0}to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){.upb-spin{animation-duration:2s}.upb-fill::after{animation:none}}
`;

export function UploadProgress({
  done,
  total,
  label = 'Uploading photos',
  finished,
  finishedLabel = 'uploaded',
}: {
  /** photos finished so far (uploaded or failed) */
  done: number;
  total: number;
  label?: string;
  /** after a batch: how many photos made it (shows the ✓ state); null/undefined = nothing to confirm */
  finished?: number | null;
  finishedLabel?: string;
}) {
  const active = total > 0;
  if (!active && !finished) return null;
  const pct = active ? Math.round((Math.min(done, total) / total) * 100) : 100;
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: UP_CSS }} />
      {active ? (
        <div className="upb" role="status" aria-live="polite">
          <div className="upb-row">
            <span className="upb-spin" aria-hidden />
            <span className="upb-t">
              {label}… <small>({Math.min(done, total)} of {total})</small>
            </span>
            <span className="upb-pct">{pct}%</span>
          </div>
          <div className="upb-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label}>
            <div className="upb-fill" style={{ width: `${pct}%` }} />
          </div>
        </div>
      ) : (
        <div className="upb ok" role="status" aria-live="polite">
          <div className="upb-row">
            <span className="upb-ck" aria-hidden>
              ✓
            </span>
            <span className="upb-t">
              {finished} photo{finished === 1 ? '' : 's'} {finishedLabel}
            </span>
          </div>
        </div>
      )}
    </>
  );
}
