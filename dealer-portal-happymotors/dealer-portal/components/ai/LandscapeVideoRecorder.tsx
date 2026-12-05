'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { isPortraitView, readOrientation, Snap } from '@/lib/ai';

type Props = {
  open: boolean;
  onClose: () => void;
  /** the recorded video, plus the photos snapped with the shutter while recording (empty for a phone-app video) */
  onVideoReady: (file: File, snaps?: Snap[], meta?: RecordingMeta) => void;
};

/**
 * sidewaysLocked: recorded with the phone held sideways while the screen stayed in portrait (OS rotation lock).
 * The frames are then sideways in the file; the photo pipeline already turns every frame upright on its own
 * (its true bottom edge), so nothing else is needed: the flag is for the record (and the file name says it too).
 */
export type RecordingMeta = { sidewaysLocked: boolean };

/** what the pre-recording guide explains, in order */
const GUIDE_STEPS: { icon: string; title: string; text: string }[] = [
  { icon: '📱', title: 'Hold your phone sideways (landscape)', text: 'Keep the whole car in the frame, from the roof to the tyres. Don’t stand too close.' },
  { icon: '🚶', title: 'Walk slowly around the whole car', text: 'Front Right 3/4 → Front Left 3/4 → Front → Left Side → Rear Left 3/4 → Rear → Rear Right 3/4 → Right Side → Wheel.' },
  { icon: '🚪', title: 'Then the inside, trunk and engine', text: 'Cluster & Dashboard → Trunk (open) → Front & Rear Seats (straight and from the rear door) → Engine Bay (hood open): 1–2 seconds on each, moving smoothly.' },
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

/** full screen (hides the mobile URL bar) + landscape lock: works on Android Chrome, is ignored where unsupported */
async function enterFullscreenLandscape(el: HTMLElement | null) {
  try {
    if (el && !document.fullscreenElement) {
      const req = el.requestFullscreen || (el as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> }).webkitRequestFullscreen;
      await req?.call(el, { navigationUI: 'hide' } as FullscreenOptions);
    }
  } catch {
    /* iPhone Safari has no element full screen */
  }
  try {
    const so = window.screen?.orientation as (ScreenOrientation & { lock?: (o: string) => Promise<void> }) | undefined;
    await so?.lock?.('landscape');
  } catch {
    /* needs full screen / not supported: the rotation card explains what to do */
  }
}
function exitFullscreen() {
  try {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  } catch {
    /* ignore */
  }
}
/** iPhone: motion sensors need a tap-time permission; elsewhere they just work */
async function askMotionPermission() {
  try {
    const D = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
    if (typeof D?.requestPermission === 'function') await D.requestPermission();
  } catch {
    /* denied: the "stays in portrait" check still works */
  }
}
/** the phone is physically on its side (left/right tilt), whatever the screen reports */
export function isHeldSideways(beta: number | null | undefined, gamma: number | null | undefined) {
  return gamma != null && beta != null && Math.abs(gamma) > 55 && Math.abs(beta) < 35;
}
/** how long the screen may stay in portrait on a phone before the rotation-lock help appears */
const LOCK_HINT_MS = 3000;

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
  '.lvr-rec:disabled{background:#A3A3A3;color:#E5E5E5;cursor:not-allowed;pointer-events:none;box-shadow:none}' +
  // full screen camera: the whole dynamic viewport (browser bars included), notch / home bar kept clear by safe areas
  '.lvr-root{position:fixed;inset:0;box-sizing:border-box;width:100vw;height:100vh;height:100dvh;z-index:9999;overflow:hidden}';

/** portrait? (any landscape signal wins, so the warning disappears the moment the phone turns) */
function checkPortrait(stream?: MediaStream | null): boolean {
  return isPortraitView(readOrientation(stream?.getVideoTracks?.()[0] || null));
}

/** shown above the grey "Start Recording" when the screen won't turn: how to unlock, try again, or record anyway */
function RotationLockCard({ dark, onCheck, onForce }: { dark?: boolean; onCheck: () => void; onForce: () => void }) {
  // the guide scrolls on a portrait phone: bring the card (and the button under it) into view when it appears
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    try {
      ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      /* ignore */
    }
  }, []);
  return (
    <div
      ref={ref}
      role="alert"
      style={{
        background: dark ? 'rgba(254, 243, 199, 0.97)' : '#FEF3C7',
        border: '1.5px solid #F59E0B',
        color: '#78350F',
        borderRadius: 14,
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        maxWidth: 520,
        width: '100%',
        boxShadow: dark ? '0 12px 30px rgba(0,0,0,0.45)' : undefined,
        pointerEvents: 'auto',
      }}
    >
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
        <span aria-hidden style={{ fontSize: 22, lineHeight: 1 }}>🔒</span>
        <div>
          <div style={{ fontWeight: 800, fontSize: 15 }}>Screen Rotation is Locked on Your Phone</div>
          <div style={{ fontSize: 13.5, lineHeight: 1.45, marginTop: 3 }}>
            Swipe down Control Center / Quick Settings and turn OFF Portrait Orientation Lock, then hold your phone sideways.
          </div>
        </div>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <button
          type="button"
          onClick={onCheck}
          style={{ flex: '1 1 160px', minHeight: 42, border: 0, borderRadius: 10, background: '#92400E', color: '#fff', fontWeight: 700, fontSize: 14, cursor: 'pointer' }}
        >
          ↻ Check Again / Refresh View
        </button>
        <button
          type="button"
          onClick={onForce}
          style={{ flex: '1 1 200px', minHeight: 42, borderRadius: 10, border: '1.5px solid #B45309', background: 'transparent', color: '#78350F', fontWeight: 700, fontSize: 13.5, cursor: 'pointer' }}
        >
          Can&apos;t unlock? Record Anyway (Auto-Rotate 90°)
        </button>
      </div>
    </div>
  );
}

export function LandscapeVideoRecorder({ open, onClose, onVideoReady }: Props) {
  const [stage, setStage] = useState<Stage>('guide');
  const [isPortrait, setIsPortrait] = useState<boolean>(false);
  const [touch, setTouch] = useState(false);
  useEffect(() => setTouch(isTouchDevice()), []);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const startButtonRef = useRef<HTMLButtonElement | null>(null);
  // rotation lock: the phone is held sideways but the screen stays portrait (OS lock), or it simply stays portrait
  const [tiltSideways, setTiltSideways] = useState(false);
  const [portraitLong, setPortraitLong] = useState(false);
  /** "Record Anyway": the dealer can't turn the OS rotation lock off, so recording is allowed in portrait */
  const [forceSideways, setForceSideways] = useState(false);
  /** upright phone: the warning shows and "Start Recording" stays grey and locked until it is turned sideways */
  const mustRotate = isPortrait && touch && !forceSideways;
  /** show the rotation-lock card: the screen can't follow the phone (tilted but portrait), or it stayed portrait a while */
  const lockSuspected = mustRotate && (tiltSideways || portraitLong);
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
      exitFullscreen();
      setForceSideways(false);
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

  // the recorder's onstop runs later: it reads the "Record Anyway" choice from a ref
  const forcedRef = useRef(false);
  useEffect(() => {
    forcedRef.current = forceSideways;
  }, [forceSideways]);

  // the phone physically on its side while the screen says portrait = the OS rotation lock is on
  useEffect(() => {
    if (!open || !touch) return;
    const onTilt = (e: DeviceOrientationEvent) => setTiltSideways(isHeldSideways(e.beta, e.gamma));
    window.addEventListener('deviceorientation', onTilt);
    return () => window.removeEventListener('deviceorientation', onTilt);
  }, [open, touch]);
  // or it simply stays portrait for a few seconds: offer the same help
  useEffect(() => {
    if (!mustRotate) {
      setPortraitLong(false);
      return;
    }
    const t = setTimeout(() => setPortraitLong(true), LOCK_HINT_MS);
    return () => clearTimeout(t);
  }, [mustRotate, stage]);
  // landscape again: the "Record Anyway" mode is no longer needed
  useEffect(() => {
    if (!isPortrait && forceSideways && !recording) setForceSideways(false);
  }, [isPortrait, forceSideways, recording]);

  // the guide on a phone: the moment "Start Recording" unlocks (turned sideways, or opened already sideways, or
  // "Record Anyway"), scroll the guide down to it once the turn has finished re-laying out the page
  useEffect(() => {
    if (!open || stage !== 'guide' || !touch || mustRotate) return;
    const t = setTimeout(() => {
      try {
        startButtonRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch {
        /* ignore */
      }
    }, 120);
    return () => clearTimeout(t);
  }, [open, stage, touch, mustRotate]);

  /** "Check Again": full screen + landscape lock once more, and read the orientation right now */
  const checkAgain = async () => {
    await enterFullscreenLandscape(containerRef.current);
    await askMotionPermission();
    setIsPortrait(checkPortrait(streamRef.current));
    setPortraitLong(false);
  };

  const handleClose = () => {
    resetSnaps();
    exitFullscreen();
    setForceSideways(false);
    stopStream();
    unlockOrientation();
    onClose();
  };

  const startCamera = async () => {
    setStarting(true);
    setCamErr('');
    try {
      // full screen must be asked inside the tap itself: before anything else is awaited
      const fs = enterFullscreenLandscape(containerRef.current);
      void askMotionPermission();
      await fs;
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
      // widest normal view: no digital zoom left on (1x, or the lowest the camera allows)
      try {
        const track = stream.getVideoTracks()[0];
        const caps = (track?.getCapabilities?.() || {}) as MediaTrackCapabilities & { zoom?: { min: number; max: number } };
        if (track && caps.zoom && typeof caps.zoom.min === 'number') {
          const z = Math.max(caps.zoom.min, Math.min(1, caps.zoom.max));
          await track.applyConstraints({ advanced: [{ zoom: z } as MediaTrackConstraintSet] });
        }
      } catch {
        /* zoom not adjustable here */
      }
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
        const sideways = forcedRef.current;
        stopStream();
        unlockOrientation();
        exitFullscreen();
        resetSnaps();
        setForceSideways(false);
        onClose();
        onVideoReady(sideways ? new File([file], file.name.replace('walkaround-', 'walkaround-rot90-'), { type: file.type }) : file, snaps, { sidewaysLocked: sideways });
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
    exitFullscreen();
    stopStream();
    unlockOrientation();
    onClose();
    onVideoReady(file);
  };

  if (!open) return null;

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label="Walk-around video recorder"
      className="lvr-root"
      style={{
        background: stage === 'camera' ? '#000' : 'rgba(15, 23, 42, 0.72)',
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

          {/* display: contents: these join the card's own column, so the Start Recording bar can stick to the card */}
          <div style={{ display: 'contents' }}>
            {stage === 'guide' && (
              <>
                {lockSuspected && <RotationLockCard onCheck={() => void checkAgain()} onForce={() => setForceSideways(true)} />}
                {/* sticky bar: on a short landscape screen "Start Recording" stays visible, one tap away */}
                <div
                  style={{
                    position: 'sticky',
                    bottom: -24,
                    zIndex: 2,
                    margin: '0 -24px',
                    padding: '8px 24px',
                    background: 'rgba(255,255,255,0.95)',
                    backdropFilter: 'blur(6px)',
                    WebkitBackdropFilter: 'blur(6px)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                <button
                  ref={startButtonRef}
                  type="button"
                  className="lvr-rec"
                  onClick={() => void startCamera()}
                  disabled={starting || mustRotate}
                  aria-disabled={starting || mustRotate}
                  style={{ width: '100%', minHeight: 46, fontSize: 15, fontWeight: 700, border: 0, borderRadius: 10 }}
                >
                  {starting ? 'Opening the camera…' : '● Start Recording'}
                </button>
                {mustRotate && !lockSuspected && (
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
                </div>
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
              paddingTop: 'max(12px, env(safe-area-inset-top))',
              paddingLeft: 'max(16px, env(safe-area-inset-left))',
              paddingRight: 'max(16px, env(safe-area-inset-right))',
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
              Pause 1–2s: Front R 3/4 → Front L 3/4 → Front → Left → Rear L 3/4 → Rear → Rear R 3/4 → Right → Wheel → Cluster & Dash → Trunk → Seats → Engine · 📸 any time
            </div>
          </div>

          {/* the screen won't turn: rotation-lock help (just above the grey Start Recording) */}
          {lockSuspected && !recording && (
            <div style={{ position: 'relative', zIndex: 4, alignSelf: 'center', margin: '0 16px', display: 'flex', justifyContent: 'center', width: 'calc(100% - 32px)' }}>
              <RotationLockCard dark onCheck={() => void checkAgain()} onForce={() => setForceSideways(true)} />
            </div>
          )}

          {/* "Record Anyway": a quiet reminder that the sideways video is turned upright later */}
          {forceSideways && isPortrait && (
            <div
              role="status"
              style={{
                position: 'relative',
                zIndex: 4,
                alignSelf: 'center',
                margin: '0 16px',
                background: 'rgba(15,23,42,0.72)',
                color: '#E2E8F0',
                border: '1px solid rgba(255,255,255,0.25)',
                borderRadius: 999,
                padding: '7px 14px',
                fontSize: 13,
                fontWeight: 600,
                pointerEvents: 'none',
              }}
            >
              ↻ Hold phone sideways — video will auto-rotate 90°
            </div>
          )}

          {/* Non-blocking portrait orientation warning */}
          {mustRotate && !lockSuspected && (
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
              paddingBottom: 'max(26px, env(safe-area-inset-bottom))',
              paddingLeft: 'max(16px, env(safe-area-inset-left))',
              paddingRight: 'max(16px, env(safe-area-inset-right))',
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
