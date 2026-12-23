'use client';

import { useEffect, useRef, useState } from 'react';
import { Rotate3d, Trash2, Upload } from 'lucide-react';
import { API_URL, api, auth, mediaUrl } from '@/lib/api';
import { useApi } from '@/lib/useApi';
import { useToast } from './toast';
import { Button, Modal } from './ui';

/**
 * One walkaround video → two separate things on the dealer's website: the 3D / 360° view and the "See video" player.
 *   vehicle editor (vehicleId)       upload / replace the video, preview both, remove each one on its own
 *   Add Manually (onWalkaround)      the vehicle is not saved yet: the video is uploaded now and its id goes with the save
 * Shown only when the dealership's design has them (the server decides: useSpin360Config).
 */
export type Spin360Config = { enabled: boolean; available: boolean; reason: string; maxMb: number; minSeconds: number; maxSeconds: number };
type State = 'none' | 'queued' | 'processing' | 'ready' | 'failed';
type Status = {
  status: State;
  frameCount: number;
  path: string;
  error: string;
  updatedAt: string | null;
  progress: { done: number; total: number } | null;
  video: { status: State; path: string; poster: string; seconds: number; error: string };
};

/** null while loading; { enabled: false } for every design without the viewer */
export function useSpin360Config() {
  return useApi<Spin360Config>('/dealer/vehicles/spin360').data;
}

const frameUrl = (s: Status, n: number) => mediaUrl(`${s.path}/${String(n).padStart(2, '0')}.webp`);

/** length of the chosen video in seconds; null = this browser cannot read it (the server checks again) */
function videoSeconds(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const el = document.createElement('video');
    const url = URL.createObjectURL(file);
    const done = (v: number | null) => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve(v);
    };
    const timer = setTimeout(() => done(null), 8000);
    el.preload = 'metadata';
    el.onloadedmetadata = () => done(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null);
    el.onerror = () => done(null);
    el.src = url;
  });
}

function sendVideo<T>(path: string, file: File, onProgress: (pct: number) => void, onStart: (x: XMLHttpRequest) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('video', file, file.name || 'walkaround.mp4');
    const x = new XMLHttpRequest();
    x.open('POST', `${API_URL}${path}`);
    const token = auth.token();
    if (token) x.setRequestHeader('Authorization', `Bearer ${token}`);
    const tenant = auth.supportTenant();
    if (tenant) x.setRequestHeader('X-Tenant-Id', tenant);
    x.timeout = 30 * 60 * 1000;
    x.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    x.onload = () => {
      let d: (T & { message?: string | string[] }) | null = null;
      try {
        d = JSON.parse(x.responseText);
      } catch {
        /* not JSON (e.g. an Nginx error page) */
      }
      if (x.status >= 200 && x.status < 300 && d) return resolve(d);
      const said = d && (Array.isArray(d.message) ? d.message.join(', ') : d.message);
      reject(new Error(said || (x.status === 413 ? 'The server does not accept a video this big yet. Please contact support.' : 'The video upload failed. Please try again.')));
    };
    x.onerror = () => reject(new Error('The video upload failed (network). Please try again.'));
    x.ontimeout = () => reject(new Error('The video upload took too long. Please try again on a faster connection.'));
    x.onabort = () => reject(new Error(''));
    onStart(x);
    x.send(form);
  });
}

/** the finished view: drag the slider to turn the car (frames load as they are needed) */
function Preview({ s }: { s: Status }) {
  const [n, setN] = useState(1);
  return (
    <div className="w-full max-w-[420px]">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={frameUrl(s, n)} alt={`360° view, picture ${n} of ${s.frameCount}`} className="block aspect-[4/3] w-full rounded-lg border border-[#E5E9F0] bg-[#F8FAFC] object-contain" />
      <input
        type="range"
        min={1}
        max={s.frameCount}
        value={n}
        onChange={(e) => setN(Number(e.target.value))}
        aria-label="Turn the vehicle"
        className="mt-2 w-full accent-[#2563EB]"
      />
    </div>
  );
}

const isBusy = (s?: State) => s === 'queued' || s === 'processing';

export function Spin360Uploader({ vehicleId, onWalkaround }: { vehicleId?: string; onWalkaround?: (walkaroundId: string) => void }) {
  const toast = useToast();
  const config = useSpin360Config();
  const on = !!config?.enabled;
  const { data, setData, error: loadError, reload } = useApi<Status>(on && vehicleId ? `/dealer/vehicles/${vehicleId}/spin360` : null);
  const [pct, setPct] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<'' | 'spin360' | 'walk-video'>('');
  const [removing, setRemoving] = useState(false);
  /** Add Manually: the uploaded video that waits for the save */
  const [held, setHeld] = useState<{ name: string; seconds: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const request = useRef<XMLHttpRequest | null>(null);

  // the server works in the background: look every few seconds until both are finished
  const working = isBusy(data?.status) || isBusy(data?.video.status);
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => void reload(), 4000);
    return () => clearInterval(t);
  }, [working, reload]);

  // leaving the page stops an upload that is still running
  useEffect(() => () => request.current?.abort(), []);
  const uploading = pct !== null;
  useEffect(() => {
    if (!uploading) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [uploading]);

  if (!config || !on || (!vehicleId && !onWalkaround)) return null;

  const pick = async (file?: File) => {
    if (input.current) input.current.value = '';
    if (!file || uploading) return;
    setError('');
    if (file.type && !file.type.startsWith('video/')) return setError('Please choose a video file.');
    if (file.size > config.maxMb * 1024 * 1024) return setError(`This video is too big (at most ${config.maxMb} MB).`);
    setPct(0);
    try {
      const sec = await videoSeconds(file);
      if (sec !== null && (sec < config.minSeconds || sec > config.maxSeconds)) {
        throw new Error(`This video is ${Math.round(sec)} seconds long. Walk one full circle in 20–40 seconds.`);
      }
      const start = (x: XMLHttpRequest) => (request.current = x);
      if (vehicleId) {
        setData(await sendVideo<Status>(`/dealer/vehicles/${vehicleId}/spin360`, file, setPct, start));
        toast.ok('Video uploaded. The 360° view and the video are being made.');
      } else {
        const d = await sendVideo<{ walkaroundId: string; seconds: number }>('/dealer/vehicles/spin360/video', file, setPct, start);
        setHeld({ name: file.name || 'Walkaround video', seconds: d.seconds });
        onWalkaround?.(d.walkaroundId);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      request.current = null;
      setPct(null);
    }
  };

  const remove = async () => {
    setRemoving(true);
    try {
      setData(await api<Status>(`/dealer/vehicles/${vehicleId}/${confirm}`, { method: 'DELETE' }));
      toast.ok(confirm === 'spin360' ? '360° view removed.' : 'Video removed.');
      setConfirm('');
      setError('');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRemoving(false);
    }
  };

  const spinLive = !!data?.path && data.frameCount > 0;
  const video = data?.video;
  const videoLive = !!video?.path;
  const percent = uploading ? pct : data?.progress ? Math.round((data.progress.done / data.progress.total) * 100) : null;
  // the same reason for both (an unreadable video …) is said once
  const spinError = data?.status === 'failed' ? data.error : '';
  const videoError = video?.status === 'failed' && video.error !== spinError ? video.error : '';
  const label = 'text-[13px] font-semibold text-[#334155]';

  return (
    <div className="mt-5 border-t border-[#E5E9F0] pt-4">
      <h3 className="m-0 flex items-center gap-2 text-sm font-bold text-[#0F172A]">
        <Rotate3d className="h-[18px] w-[18px] text-[#2563EB]" aria-hidden />
        3D / 360° view and video <span className="font-medium text-[#64748B]">(optional)</span>
      </h3>
      <p className="mt-1 text-[13px] text-[#526077]">Walk slowly in one steady 20–40 second full circle around the exterior for the best 360° spin.</p>
      <p className="mt-0.5 text-[13px] text-[#526077]">Visitors can also play this video with its sound.</p>

      {!config.available ? (
        <p className="mt-3 text-[13px] text-[#92400E]">Not available on this server yet: {config.reason}</p>
      ) : (
        <div className="mt-3 space-y-3">
          {(spinLive || videoLive) && (
            <div className="grid max-w-[860px] gap-4 md:grid-cols-2">
              {spinLive && data && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className={label}>3D / 360° view</span>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setConfirm('spin360')}>
                      <Trash2 className="h-4 w-4" /> Remove
                    </Button>
                  </div>
                  <Preview key={data.path} s={data} />
                </div>
              )}
              {videoLive && video && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className={label}>Video</span>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setConfirm('walk-video')}>
                      <Trash2 className="h-4 w-4" /> Remove
                    </Button>
                  </div>
                  <video
                    key={video.path}
                    src={mediaUrl(video.path)}
                    poster={mediaUrl(video.poster)}
                    controls
                    playsInline
                    preload="none"
                    className="block aspect-[4/3] w-full max-w-[420px] rounded-lg border border-[#E5E9F0] bg-[#0F172A] object-contain"
                  />
                </div>
              )}
            </div>
          )}

          {(uploading || working) && (
            <div role="status" className="max-w-[420px]">
              <div className="flex justify-between gap-3 text-[13px] font-medium text-[#1E3A8A]">
                <span>
                  {uploading
                    ? pct >= 100
                      ? 'Finishing the upload…'
                      : 'Uploading the video. Keep this page open.'
                    : data?.status === 'processing'
                      ? 'Making the 360° view. You can leave this page.'
                      : video?.status === 'processing'
                        ? 'Preparing the video. You can leave this page.'
                        : 'Waiting for its turn. You can leave this page.'}
                </span>
                {percent !== null && <span className="tabular-nums">{percent}%</span>}
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[#DBEAFE]">
                <div className={`h-full rounded-full bg-[#2563EB] transition-[width] duration-300${percent === null ? ' animate-pulse' : ''}`} style={{ width: `${percent ?? 100}%` }} />
              </div>
            </div>
          )}

          {held && !uploading && (
            <p role="status" className="text-[13px] font-medium text-[#166534]">
              ✓ {held.name} ({held.seconds} s) is uploaded. The 360° view and the video are made after you save the vehicle.
            </p>
          )}

          {!uploading && (error || loadError || spinError || videoError) && (
            <div role="alert" className="space-y-1 text-[13px] font-medium text-[#B91C1C]">
              {(error || loadError) && <p>{error || loadError}</p>}
              {spinError && !error && (
                <p>
                  {spinError}
                  {spinLive && ' The previous 360° view is still on your website.'}
                </p>
              )}
              {videoError && !error && (
                <p>
                  Video: {videoError}
                  {videoLive && ' The previous video is still on your website.'}
                </p>
              )}
            </div>
          )}

          <input ref={input} type="file" accept="video/*" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />
          <div className="flex flex-wrap gap-2">
            {uploading ? (
              <Button type="button" variant="secondary" size="sm" onClick={() => request.current?.abort()}>
                Cancel upload
              </Button>
            ) : (
              <>
                <Button type="button" variant="secondary" size="sm" disabled={working || (!!vehicleId && !data)} onClick={() => input.current?.click()}>
                  <Upload className="h-4 w-4" /> {spinLive || videoLive || held ? 'Replace Video for 3D View' : 'Upload Video for 3D View'}
                </Button>
                {held && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setHeld(null);
                      onWalkaround?.('');
                    }}
                  >
                    <Trash2 className="h-4 w-4" /> Remove
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      <Modal
        open={!!confirm}
        onClose={() => setConfirm('')}
        title={confirm === 'walk-video' ? 'Remove the video?' : 'Remove the 360° view?'}
        footer={
          <>
            <Button type="button" variant="secondary" onClick={() => setConfirm('')}>
              Cancel
            </Button>
            <Button type="button" variant="danger" loading={removing} onClick={() => void remove()}>
              Remove
            </Button>
          </>
        }
      >
        <p>{confirm === 'walk-video' ? 'It is taken off your website. The 360° view and the photos stay.' : 'It is taken off your website. The video and the photos stay.'}</p>
      </Modal>
    </div>
  );
}
