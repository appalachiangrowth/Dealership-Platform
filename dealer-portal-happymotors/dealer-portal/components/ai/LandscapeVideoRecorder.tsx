'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { isPortraitView, readOrientation, Snap } from '@/lib/ai';

type Props = {
  open: boolean;
  onClose: () => void;
  /** the recorded video, plus the photos snapped with the shutter while recording (empty for a phone-app video) */
  onVideoReady: (file: File, snaps?: Snap[]) => void;
};

/** what the pre-recording guide explains, in order */
const GUIDE_STEPS: { icon: string; title: string; text: string }[] = [
  { icon: '📱', title: 'Hold your phone sideways (landscape)', text: 'Keep the whole car in the frame, from the roof to the tyres. Don’t stand too close.' },
  { icon: '🚶', title: 'Walk slowly around the whole car', text: 'Front 3/4 → Front → Passenger Side → Rear 3/4 → Rear → Driver Side.' },
  { icon: '🚪', title: 'Open the door and film the inside', text: 'Dashboard & steering wheel, front seats, then rear seats: 1–2 seconds on each, moving smoothly.' },
  { icon: '📸', title: 'Tap “Capture Photo” any time', text: 'While recording, snap sharp photos of corners, the interior, wheels, the odometer or the VIN. They are added to the photos from your video automatically.' },
];

type Stage = 'guide' | 'camera' | 'fallback';

function pickRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  return candidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

function fmtSec(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** a phone / tablet (touch screen): only these must be turned sideways; a desktop records as it is */
function isTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return coarse || (navigator.maxTouchPoints || 0) > 0;
}

/** red when the phone is sideways, grey and locked while it is upright (styles kept in one place) */
const REC_BTN_CSS =
  '.lvr-rec{background:#DC2626;color:#fff;cursor:pointer;transition:background-color .15s,color .15s,box-shadow .15s}' +
  '.lvr-rec:hover{background:#B91C1C}' +
  '.lvr-rec:disabled{background:#A3A3A3;color:#E5E5E5;cursor:not-allowed;pointer-events:none;box-shadow:none}';

/** portrait? (any landscape signal wins, so the warning disappears the moment the phone turns) */
function checkPortrait(stream?: MediaStream | null): boolean {
  return isPortraitView(readOrientation(stream?.getVideoTracks?.()[0] || null));
}

export function LandscapeVideoRecorder({ open, onClose, onVideoReady }: Props) {
  const [stage, setStage] = useState<Stage>('guide');
  const [isPortrait, setIsPortrait] = useState<boolean>(false);
  const [touch, setTouch] = useState(false);
  useEffect(() => setTouch(isTouchDevice()), []);
  /** upright phone: the warning shows and "Start Recording" stays grey and locked until it is turned sideways */
  const mustRotate = isPortrait && touch;
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [camErr, setCamErr] = useState('');
  const [starting, setStarting] = useState(false);
  // shutter photos snapped while recording
  const [snapCount, setSnapCount] = useState(0);
  const [lastSnapUrl, setLastSnapUrl] = useState('');
  const [flash, setFlash] = useState(0);
  const [snapToast, setSnapToast] = useState(false);
  const snapsRef = useRef<Snap[]>([]);
  const recStartRef = useRef(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopStream = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        /* ignore */
      }
    }
    recorderRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setRecording(false);
    setElapsed(0);
  }, []);

  const unlockOrientation = useCallback(() => {
    try {
      (window.screen?.orientation as { unlock?: () => void } | undefined)?.unlock?.();
    } catch {
      /* iOS Safari / desktop browsers may not support unlock */
    }
  }, []);

  useEffect(() => {
    if (!open) {
      stopStream();
      unlockOrientation();
      setStage('guide');
      setCamErr('');
      return;
    }
    // mobile browsers update the size, the media query and screen.orientation at different moments while the phone
    // turns: re-check on every one of them, and again on the next frames, so the warning goes the instant it is landscape
    const timers: ReturnType<typeof setTimeout>[] = [];
    const check = () => setIsPortrait(checkPortrait(streamRef.current));
    const updateOrientation = () => {
      check();
      requestAnimationFrame(check);
      timers.push(setTimeout(check, 120), setTimeout(check, 400));
    };
    updateOrientation();
    window.addEventListener('resize', updateOrientation);
    window.addEventListener('orientationchange', updateOrientation);
    window.visualViewport?.addEventListener('resize', updateOrientation);
    const so = window.screen?.orientation;
    so?.addEventListener?.('change', updateOrientation);
    const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(orientation: landscape)') : null;
    mq?.addEventListener?.('change', updateOrientation);
    return () => {
      window.removeEventListener('resize', updateOrientation);
      window.removeEventListener('orientationchange', updateOrientation);
      window.visualViewport?.removeEventListener('resize', updateOrientation);
      so?.removeEventListener?.('change', updateOrientation);
      mq?.removeEventListener?.('change', updateOrientation);
      timers.forEach(clearTimeout);
    };
  }, [open, stopStream, unlockOrientation]);

  useEffect(() => {
    if (stage === 'camera' && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      void videoRef.current.play().catch(() => {});
    }
  }, [stage]);

  useEffect(() => () => {
    stopStream();
    unlockOrientation();
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, [stopStream, unlockOrientation]);

  const handleClose = () => {
    resetSnaps();
    stopStream();
    unlockOrientation();
    onClose();
  };

  const startCamera = async () => {
    setStarting(true);
    setCamErr('');
    try {
      const lockFn = (window.screen?.orientation as { lock?: (o: string) => Promise<void> } | undefined)?.lock;
      if (typeof lockFn === 'function') {
        await lockFn.call(window.screen.orientation, 'landscape').catch(() => {});
      }
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        setCamErr('In-app camera recording is not supported in this browser. Use your phone camera app below.');
        setStage('fallback');
        return;
      }
      const videoConstraints: MediaTrackConstraints = {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        aspectRatio: { ideal: 16 / 9 },
      };
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: true });
      } catch {
        // Retry without audio if microphone permission is denied or unavailable
        stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
      }
      streamRef.current = stream;
      setIsPortrait(checkPortrait(stream));
      setStage('camera');
    } catch (e) {
      const msg = (e as Error)?.message || 'Camera permission was denied.';
      setCamErr(`${msg} You can still record using your phone's camera app below.`);
      setStage('fallback');
    } finally {
      setStarting(false);
    }
  };

  const resetSnaps = () => {
    snapsRef.current = [];
    setSnapCount(0);
    setLastSnapUrl((u) => {
      if (u) URL.revokeObjectURL(u);
      return '';
    });
  };

  /** a sharp photo from the live camera, without stopping the recording */
  const capturePhoto = () => {
    const el = videoRef.current;
    if (!el || !recording || !el.videoWidth) return;
    const sc = Math.min(1, 1920 / Math.max(el.videoWidth, el.videoHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(el.videoWidth * sc);
    c.height = Math.round(el.videoHeight * sc);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(el, 0, 0, c.width, c.height);
    const t = Math.max(0, (performance.now() - recStartRef.current) / 1000);
    setFlash((f) => f + 1);
    c.toBlob(
      (b) => {
        if (!b) return;
        snapsRef.current.push({ blob: b, t });
        setSnapCount(snapsRef.current.length);
        setLastSnapUrl((u) => {
          if (u) URL.revokeObjectURL(u);
          return URL.createObjectURL(b);
        });
        setSnapToast(true);
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setSnapToast(false), 1300);
      },
      'image/jpeg',
      0.95,
    );
  };

  const startRecording = () => {
    const stream = streamRef.current;
    if (!stream || recording || mustRotate) return;
    chunksRef.current = [];
    resetSnaps();
    const mimeType = pickRecorderMime();
    const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
    };
    rec.onstop = () => {
      const type = rec.mimeType || mimeType || 'video/webm';
      const blob = new Blob(chunksRef.current, { type });
      chunksRef.current = [];
      if (blob.size > 0) {
        const ext = type.includes('mp4') ? 'mp4' : 'webm';
        const file = new File([blob], `walkaround-${Date.now()}.${ext}`, { type });
        const snaps = snapsRef.current.slice();
        stopStream();
        unlockOrientation();
        resetSnaps();
        onClose();
        onVideoReady(file, snaps);
      }
    };
    recorderRef.current = rec;
    rec.start(500);
    recStartRef.current = performance.now();
    setRecording(true);
    setElapsed(0);
    timerRef.current = setInterval(() => setElapsed((s) => s + 1), 1000);
  };

  const stopRecording = () => {
    if (!recorderRef.current || recorderRef.current.state === 'inactive') return;
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    recorderRef.current.stop();
  };

  const handleNativeFile = (file?: File | null) => {
    if (!file) return;
    stopStream();
    unlockOrientation();
    onClose();
    onVideoReady(file);
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Walk-around video recorder"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 70,
        background: stage === 'camera' ? '#020617' : 'rgba(15, 23, 42, 0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: stage === 'camera' ? 0 : 16,
      }}
    >
      <style>{REC_BTN_CSS}</style>
      {stage !== 'camera' ? (
        <div
          style={{
            background: '#fff',
            borderRadius: 16,
            maxWidth: 560,
            width: '100%',
            maxHeight: '92vh',
            overflowY: 'auto',
            boxShadow: '0 24px 64px rgba(15, 23, 42, 0.35)',
            padding: 24,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <span
                style={{
                  display: 'inline-block',
                  fontSize: 11,
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  color: '#1D4ED8',
                  background: '#EFF6FF',
                  padding: '3px 9px',
                  borderRadius: 999,
                  marginBottom: 6,
                }}
              >
                Before You Record
              </span>
              <h2 style={{ margin: 0, fontSize: 20, color: '#0F172A' }}>How to Film the Walk-Around</h2>
            </div>
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close video guide"
              style={{
                border: '1px solid #E2E8F0',
                background: '#F8FAFC',
                color: '#334155',
                borderRadius: 999,
                width: 34,
                height: 34,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              ✕
            </button>
          </div>

          <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
            {GUIDE_STEPS.map((g, i) => (
              <li
                key={g.title}
                style={{
                  display: 'flex',
                  gap: 12,
                  alignItems: 'flex-start',
                  background: i === 0 ? '#EFF6FF' : '#F8FAFC',
                  border: `1px solid ${i === 0 ? '#BFDBFE' : '#E2E8F0'}`,
                  borderRadius: 12,
                  padding: '12px 14px',
                }}
              >
                <span
                  aria-hidden
                  style={{
                    flexShrink: 0,
                    width: 34,
                    height: 34,
                    borderRadius: 10,
                    background: '#fff',
                    border: '1px solid #CBD5E1',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 18,
                  }}
                >
                  {g.icon}
                </span>
                <div>
                  <div style={{ fontSize: 14.5, fontWeight: 700, color: '#0F172A' }}>
                    {i + 1}. {g.title}
                  </div>
                  <div style={{ fontSize: 13.5, lineHeight: 1.45, color: '#334155', marginTop: 2 }}>{g.text}</div>
                </div>
              </li>
            ))}
          </ol>

          {camErr && (
            <div
              style={{
                background: '#FEF2F2',
                border: '1px solid #FECACA',
                color: '#991B1B',
                borderRadius: 10,
                padding: '10px 12px',
                fontSize: 13,
              }}
            >
              {camErr}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {stage === 'guide' && (
              <>
                <button
                  type="button"
                  className="lvr-rec"
                  onClick={() => void startCamera()}
                  disabled={starting || mustRotate}
                  aria-disabled={starting || mustRotate}
                  style={{ width: '100%', minHeight: 46, fontSize: 15, fontWeight: 700, border: 0, borderRadius: 10 }}
                >
                  {starting ? 'Opening the camera…' : '● Start Recording'}
                </button>
                {mustRotate && (
                  <div
                    role="status"
                    style={{
                      background: '#FEF3C7',
                      border: '1px solid #FCD34D',
                      color: '#92400E',
                      borderRadius: 10,
                      padding: '9px 12px',
                      fontSize: 13.5,
                      fontWeight: 700,
                      textAlign: 'center',
                    }}
                  >
                    📱↻ Turn your phone horizontally to start recording
                  </div>
                )}
              </>
            )}

            <label
              className={stage === 'fallback' ? 'btn p' : 'btn'}
              style={{ width: '100%', minHeight: 44, justifyContent: 'center', cursor: 'pointer' }}
            >
              <input
                type="file"
                accept="video/*"
                capture="environment"
                className="sr"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  handleNativeFile(f);
                }}
              />
              {stage === 'fallback' ? '📱 Open Phone Camera App (Landscape)' : 'Use Phone Camera App instead'}
            </label>
          </div>
        </div>
      ) : (
        <div
          style={{
            position: 'relative',
            width: '100%',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            background: '#000',
            overflow: 'hidden',
          }}
        >
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
            }}
          />

          {/* shutter feedback: a white flash and "+1 Photo Captured" (the video keeps recording) */}
          {flash > 0 && (
            <div
              key={flash}
              aria-hidden
              style={{ position: 'absolute', inset: 0, zIndex: 5, background: '#fff', pointerEvents: 'none', animation: 'lvrFlash 260ms ease-out forwards' }}
            />
          )}
          {snapToast && (
            <div
              role="status"
              style={{
                position: 'absolute',
                top: '42%',
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 6,
                background: 'rgba(22,163,74,0.95)',
                color: '#fff',
                borderRadius: 999,
                padding: '8px 18px',
                fontSize: 14,
                fontWeight: 800,
                pointerEvents: 'none',
                boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
              }}
            >
              +1 Photo Captured{snapCount > 1 ? ` (${snapCount})` : ''}
            </div>
          )}
          <style>{'@keyframes lvrFlash{from{opacity:.85}to{opacity:0}}'}</style>

          {/* Top bar: close, REC status, and shot guide */}
          <div
            style={{
              position: 'relative',
              zIndex: 3,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: '12px 16px',
              background: 'linear-gradient(180deg, rgba(2,6,23,0.78) 0%, rgba(2,6,23,0) 100%)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <button
                type="button"
                onClick={handleClose}
                style={{
                  border: '1px solid rgba(255,255,255,0.3)',
                  background: 'rgba(15,23,42,0.75)',
                  color: '#fff',
                  borderRadius: 999,
                  padding: '6px 14px',
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                ✕ Cancel
              </button>

              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  background: 'rgba(15,23,42,0.78)',
                  color: '#fff',
                  borderRadius: 999,
                  padding: '6px 14px',
                  fontSize: 13,
                  fontWeight: 700,
                }}
              >
                <span
                  style={{
                    width: 10,
                    height: 10,
                    borderRadius: '50%',
                    background: recording ? '#EF4444' : '#94A3B8',
                  }}
                />
                {recording ? `REC ${fmtSec(elapsed)}` : 'LANDSCAPE READY (16:9)'}
              </div>
            </div>

            <div
              style={{
                alignSelf: 'center',
                background: 'rgba(15,23,42,0.68)',
                color: '#E2E8F0',
                fontSize: 11.5,
                fontWeight: 600,
                padding: '5px 12px',
                borderRadius: 999,
                maxWidth: '94vw',
                whiteSpace: 'nowrap',
                overflowX: 'auto',
              }}
            >
              Pause 1–2s: Front 3/4 → Front → Passenger → Rear 3/4 → Rear → Driver → Dashboard → Seats · 📸 Capture Photo any time
            </div>
          </div>

          {/* Non-blocking portrait orientation warning */}
          {mustRotate && (
            <div
              role="status"
              style={{
                position: 'relative',
                zIndex: 4,
                alignSelf: 'center',
                margin: '0 16px',
                background: 'rgba(217, 119, 6, 0.94)',
                color: '#fff',
                border: '1.5px solid #FDE68A',
                borderRadius: 12,
                padding: '12px 18px',
                fontSize: 14,
                fontWeight: 700,
                textAlign: 'center',
                boxShadow: '0 12px 30px rgba(0,0,0,0.4)',
                pointerEvents: 'none',
              }}
            >
              📱↻ Rotate your phone horizontally (Landscape) for full-car framing
            </div>
          )}

          {/* Bottom controls */}
          <div
            style={{
              position: 'relative',
              zIndex: 3,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 14,
              padding: '18px 16px 26px',
              background: 'linear-gradient(0deg, rgba(2,6,23,0.82) 0%, rgba(2,6,23,0) 100%)',
            }}
          >
            {!recording ? (
              <button
                type="button"
                className="lvr-rec"
                onClick={startRecording}
                disabled={mustRotate}
                aria-disabled={mustRotate}
                title={mustRotate ? 'Turn your phone horizontally to start' : undefined}
                style={{
                  border: '3px solid #fff',
                  borderRadius: 999,
                  padding: '12px 28px',
                  fontSize: 15,
                  fontWeight: 700,
                  boxShadow: mustRotate ? undefined : '0 6px 20px rgba(220,38,38,0.45)',
                }}
              >
                ● Start Recording
              </button>
            ) : (
              <>
              <button
                type="button"
                onClick={capturePhoto}
                aria-label="Capture photo (the video keeps recording)"
                title="Capture photo: the video keeps recording"
                style={{
                  position: 'relative',
                  width: 64,
                  height: 64,
                  borderRadius: '50%',
                  border: '4px solid #fff',
                  background: 'rgba(255,255,255,0.22)',
                  color: '#fff',
                  fontSize: 24,
                  cursor: 'pointer',
                  boxShadow: '0 6px 20px rgba(0,0,0,0.45)',
                  touchAction: 'manipulation',
                  flexShrink: 0,
                }}
              >
                📸
                {snapCount > 0 && (
                  <span
                    style={{
                      position: 'absolute',
                      top: -6,
                      right: -6,
                      minWidth: 22,
                      height: 22,
                      borderRadius: 999,
                      background: '#2563EB',
                      border: '2px solid #fff',
                      fontSize: 12,
                      fontWeight: 800,
                      lineHeight: '18px',
                      padding: '0 5px',
                    }}
                  >
                    {snapCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={stopRecording}
                style={{
                  border: '3px solid #fff',
                  background: '#16A34A',
                  color: '#fff',
                  borderRadius: 999,
                  padding: '12px 28px',
                  fontSize: 15,
                  fontWeight: 700,
                  cursor: 'pointer',
                  boxShadow: '0 6px 20px rgba(22,163,74,0.45)',
                }}
              >
                ■ Stop & Extract Photos ({fmtSec(elapsed)})
              </button>
              {lastSnapUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={lastSnapUrl}
                  alt={`${snapCount} photo${snapCount > 1 ? 's' : ''} captured`}
                  style={{ width: 64, height: 40, objectFit: 'cover', borderRadius: 8, border: '2px solid #fff', flexShrink: 0 }}
                />
              )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
