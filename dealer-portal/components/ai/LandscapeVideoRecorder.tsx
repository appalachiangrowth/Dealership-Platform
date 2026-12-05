'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type Props = {
  open: boolean;
  onClose: () => void;
  onVideoReady: (file: File) => void;
};

type Stage = 'guide' | 'camera' | 'fallback';

const SHOT_SEQUENCE = [
  'Front 3/4',
  'Front',
  'Passenger Side',
  'Rear 3/4',
  'Rear',
  'Driver Side',
  'Dashboard & Steering Wheel',
  'Front & Back Seats',
  'VIN Sticker & Odometer',
];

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

function checkPortrait(): boolean {
  if (typeof window === 'undefined') return false;
  const orientType = (window.screen?.orientation as { type?: string } | undefined)?.type;
  if (orientType && orientType.startsWith('portrait')) return window.innerHeight > window.innerWidth;
  return window.innerHeight > window.innerWidth;
}

export function LandscapeVideoRecorder({ open, onClose, onVideoReady }: Props) {
  const [stage, setStage] = useState<Stage>('guide');
  const [isPortrait, setIsPortrait] = useState<boolean>(false);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [camErr, setCamErr] = useState('');
  const [starting, setStarting] = useState(false);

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
    const updateOrientation = () => setIsPortrait(checkPortrait());
    updateOrientation();
    window.addEventListener('resize', updateOrientation);
    window.addEventListener('orientationchange', updateOrientation);
    const so = window.screen?.orientation;
    so?.addEventListener?.('change', updateOrientation);
    return () => {
      window.removeEventListener('resize', updateOrientation);
      window.removeEventListener('orientationchange', updateOrientation);
      so?.removeEventListener?.('change', updateOrientation);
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
  }, [stopStream, unlockOrientation]);

  const handleClose = () => {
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
      setIsPortrait(checkPortrait());
      setStage('camera');
    } catch (e) {
      const msg = (e as Error)?.message || 'Camera permission was denied.';
      setCamErr(`${msg} You can still record using your phone's camera app below.`);
      setStage('fallback');
    } finally {
      setStarting(false);
    }
  };

  const startRecording = () => {
    const stream = streamRef.current;
    if (!stream || recording) return;
    chunksRef.current = [];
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
        stopStream();
        unlockOrientation();
        onClose();
        onVideoReady(file);
      }
    };
    recorderRef.current = rec;
    rec.start(500);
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
                Landscape Recording Guide
              </span>
              <h2 style={{ margin: 0, fontSize: 20, color: '#0F172A' }}>Film a Horizontal Walk-Around</h2>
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

          <div
            style={{
              background: '#EFF6FF',
              border: '1px solid #BFDBFE',
              borderRadius: 12,
              padding: 14,
              display: 'flex',
              gap: 12,
              alignItems: 'center',
            }}
          >
            <div
              style={{
                width: 64,
                height: 40,
                borderRadius: 8,
                border: '2.5px solid #1D4ED8',
                background: '#DBEAFE',
                flexShrink: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 11,
                fontWeight: 800,
                color: '#1D4ED8',
              }}
            >
              16:9
            </div>
            <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.45, color: '#1E3A8A', fontWeight: 600 }}>
              Hold your phone horizontally (Landscape mode) so the entire car fits in frame without cutting off bumpers.
            </p>
          </div>

          <div
            style={{
              background: '#F8FAFC',
              border: '1px solid #E2E8F0',
              borderRadius: 12,
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.5, color: '#1E293B' }}>
              Walk slowly around the car, pausing <b>1–2 seconds</b> at:
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              {SHOT_SEQUENCE.map((step, i) => (
                <span key={step} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: '#0F172A',
                      background: '#fff',
                      border: '1px solid #CBD5E1',
                      borderRadius: 999,
                      padding: '3px 9px',
                    }}
                  >
                    {step}
                  </span>
                  {i < SHOT_SEQUENCE.length - 1 && <span style={{ color: '#64748B', fontWeight: 700 }}>→</span>}
                </span>
              ))}
            </div>
          </div>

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
              <button
                type="button"
                className="btn p"
                onClick={() => void startCamera()}
                disabled={starting}
                style={{ width: '100%', minHeight: 46, fontSize: 15 }}
              >
                {starting ? 'Opening landscape camera…' : '🎥 Open Landscape Camera'}
              </button>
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
              Pause 1–2s: Front 3/4 → Front → Passenger → Rear 3/4 → Rear → Driver → Dashboard → Seats → VIN & Odo
            </div>
          </div>

          {/* Non-blocking portrait orientation warning */}
          {isPortrait && (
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
                onClick={startRecording}
                style={{
                  border: '3px solid #fff',
                  background: '#DC2626',
                  color: '#fff',
                  borderRadius: 999,
                  padding: '12px 28px',
                  fontSize: 15,
                  fontWeight: 700,
                  cursor: 'pointer',
                  boxShadow: '0 6px 20px rgba(220,38,38,0.45)',
                }}
              >
                ● Start Recording
              </button>
            ) : (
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
            )}
          </div>
        </div>
      )}
    </div>
  );
}
