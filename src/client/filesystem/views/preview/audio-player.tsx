/** 自定义音频播放器（替代浏览器原生 audio controls）：
 *  播放/暂停、可点击/拖动的进度条（缓冲进度 + 悬浮时间提示）、时间显示、
 *  静音与音量滑块（悬浮展开）、倍速循环；聚焦卡片后支持键盘：空格播放/暂停 · ←/→ ±5 秒 · ↑/↓ 音量。
 *  底层仍是原生 <audio>（隐藏控件），复用浏览器解码与 /api/media 的流式 Range。 */
import React, { useEffect, useRef, useState } from 'react';
import { t } from '../../../../shared/i18n/index.js';
import type { MediaRestore, MediaState } from '../../../shared/file-sessions.js';
import { applyMediaRestore, readMediaState } from './media-state.js';

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
const SEEK_STEP = 5;
const VOLUME_STEP = 0.05;

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

function formatRate(rate: number): string {
  return `${Number.isInteger(rate) ? rate.toFixed(1) : String(rate)}x`;
}

function PlayGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8.5 5.2v13.6L19.5 12z" />
    </svg>
  );
}

function PauseGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6.5" y="5.2" width="4" height="13.6" rx="1.2" />
      <rect x="13.5" y="5.2" width="4" height="13.6" rx="1.2" />
    </svg>
  );
}

function VolumeGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 9.5h3.4L12 5.6v12.8l-4.6-3.9H4z" fill="currentColor" />
      <path d="M15.2 9.2a4.1 4.1 0 0 1 0 5.6M17.8 6.8a7.6 7.6 0 0 1 0 10.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function MuteGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 9.5h3.4L12 5.6v12.8l-4.6-3.9H4z" fill="currentColor" />
      <path d="M15.8 9.6l5 5M20.8 9.6l-5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function AudioPlayer(props: {
  src: string;
  onError?: () => void;
  /** 从「稍后看」胶囊恢复：跳回进度并还原播放状态/音量/倍速 */
  restore?: MediaRestore;
  /** 播放状态变化上报给预览面板写入会话 */
  onState?: (s: MediaState) => void;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const progressRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const onErrorRef = useRef(props.onError);
  onErrorRef.current = props.onError;
  const onStateRef = useRef(props.onState);
  onStateRef.current = props.onState;
  const restoreRef = useRef(props.restore);
  restoreRef.current = props.restore;
  /** 恢复只对当前 src 应用一次 */
  const appliedSrcRef = useRef('');
  const report = () => {
    const a = audioRef.current;
    if (a) onStateRef.current?.(readMediaState(a));
  };

  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [duration, setDuration] = useState(0);
  const [current, setCurrent] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const [dragging, setDragging] = useState(false);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);

  // 换文件：重置进度/状态并把键盘焦点交给卡片，空格/方向键立即可用
  useEffect(() => {
    appliedSrcRef.current = '';
    setPlaying(false);
    setLoading(false);
    setDuration(0);
    setCurrent(0);
    setBuffered(0);
    setRate(1);
    setDragging(false);
    setDragRatio(null);
    setHoverRatio(null);
    draggingRef.current = false;
    if (audioRef.current) audioRef.current.playbackRate = 1;
    rootRef.current?.focus({ preventScroll: true });
  }, [props.src]);

  const syncDuration = () => {
    const a = audioRef.current;
    if (!a) return;
    setDuration(Number.isFinite(a.duration) && a.duration > 0 ? a.duration : 0);
  };
  const syncBuffered = () => {
    const a = audioRef.current;
    if (!a) return;
    let end = 0;
    for (let i = 0; i < a.buffered.length; i++) end = Math.max(end, a.buffered.end(i));
    setBuffered(end);
  };
  const togglePlay = () => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) void a.play().catch(() => {});
    else a.pause();
  };
  const seekRatio = (ratio: number) => {
    const a = audioRef.current;
    if (!a || duration <= 0) return;
    const next = Math.min(duration, Math.max(0, ratio * duration));
    a.currentTime = next;
    setCurrent(next);
  };
  const seekBy = (delta: number) => {
    const a = audioRef.current;
    if (!a || duration <= 0) return;
    const next = Math.min(duration, Math.max(0, a.currentTime + delta));
    a.currentTime = next;
    setCurrent(next);
  };
  const ratioAt = (clientX: number): number | null => {
    const el = progressRef.current;
    if (!el || duration <= 0) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0) return null;
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width));
  };
  const setVol = (v: number) => {
    const a = audioRef.current;
    if (!a) return;
    const next = Math.min(1, Math.max(0, v));
    a.muted = false;
    a.volume = next;
    setVolume(next);
    setMuted(false);
  };
  const toggleMute = () => {
    const a = audioRef.current;
    if (!a) return;
    if (a.muted || a.volume === 0) {
      a.muted = false;
      if (a.volume === 0) a.volume = 1;
    } else {
      a.muted = true;
    }
    setVolume(a.volume);
    setMuted(a.muted);
  };
  const cycleRate = () => {
    const a = audioRef.current;
    if (!a) return;
    const idx = SPEEDS.indexOf(rate);
    const next = SPEEDS[(idx + 1) % SPEEDS.length]!;
    a.playbackRate = next;
    setRate(next);
  };

  const onProgressDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const ratio = ratioAt(e.clientX);
    if (ratio == null) return;
    e.preventDefault();
    rootRef.current?.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    setDragging(true);
    setDragRatio(ratio);
    setHoverRatio(ratio);
  };
  const onProgressMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const ratio = ratioAt(e.clientX);
    if (ratio == null) return;
    setHoverRatio(ratio);
    if (draggingRef.current) setDragRatio(ratio);
  };
  const finishDrag = (e: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
    if (!draggingRef.current) return;
    const ratio = ratioAt(e.clientX);
    draggingRef.current = false;
    setDragging(false);
    setDragRatio(null);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (commit && ratio != null) seekRatio(ratio);
  };
  const onProgressLeave = () => {
    if (!draggingRef.current) setHoverRatio(null);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Ctrl/⌘/Alt 组合键（如 Ctrl+← 返回列表）留给预览面板的全局监听
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.key === ' ' || e.code === 'Space') {
      if (tag === 'BUTTON') return; // 按钮自身空格触发 click
      e.preventDefault();
      e.stopPropagation();
      togglePlay();
      return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      seekBy(e.key === 'ArrowLeft' ? -SEEK_STEP : SEEK_STEP);
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      const a = audioRef.current;
      const base = a?.muted ? 0 : volume;
      setVol(base + (e.key === 'ArrowUp' ? VOLUME_STEP : -VOLUME_STEP));
    }
  };

  const shownRatio = dragRatio != null ? dragRatio : duration > 0 ? Math.min(1, Math.max(0, current / duration)) : 0;
  const bufferedRatio = duration > 0 ? Math.min(1, buffered / duration) : 0;
  const shownCurrent = dragRatio != null ? dragRatio * duration : current;
  const tipRatio = dragRatio ?? hoverRatio;
  const volShown = muted ? 0 : volume;
  const mutedNow = muted || volume === 0;
  const playLabel = playing ? t('fs.pv.pause') : t('fs.pv.play');

  return (
    <div
      ref={rootRef}
      className="audio-player"
      tabIndex={0}
      role="group"
      aria-label={t('fs.pv.audioPlayer')}
      onKeyDown={onKeyDown}
    >
      <audio
        ref={audioRef}
        src={props.src}
        preload="metadata"
        onLoadedMetadata={() => {
          syncDuration();
          const a = audioRef.current;
          if (a) {
            if (appliedSrcRef.current !== props.src) {
              appliedSrcRef.current = props.src;
              applyMediaRestore(a, restoreRef.current);
              // 音量/静音/倍速是元素属性：同步回 UI 状态，否则恢复后显示 100%/1x 与实听不符
              setVolume(a.volume);
              setMuted(a.muted);
              setRate(a.playbackRate);
            }
            report();
          }
        }}
        onDurationChange={syncDuration}
        onTimeUpdate={() => {
          const a = audioRef.current;
          if (a && !draggingRef.current) setCurrent(a.currentTime);
          report();
        }}
        onSeeking={report}
        onSeeked={report}
        onProgress={syncBuffered}
        onPlay={() => {
          setPlaying(true);
          setLoading(false);
          report();
        }}
        onPause={() => {
          setPlaying(false);
          report();
        }}
        onEnded={() => {
          setPlaying(false);
          report();
        }}
        onWaiting={() => setLoading(true)}
        onCanPlay={() => setLoading(false)}
        onPlaying={() => {
          setLoading(false);
          setPlaying(true);
          report();
        }}
        onVolumeChange={() => {
          const a = audioRef.current;
          if (!a) return;
          setVolume(a.volume);
          setMuted(a.muted);
          report();
        }}
        onRateChange={() => {
          const a = audioRef.current;
          if (a) setRate(a.playbackRate);
          report();
        }}
        onError={() => {
          setLoading(false);
          setPlaying(false);
          onErrorRef.current?.();
        }}
      />
      <div className="ap-row">
        <button type="button" className="ap-play" onClick={togglePlay} aria-label={playLabel} title={playLabel}>
          {loading ? <span className="ap-spinner" aria-hidden="true" /> : playing ? <PauseGlyph /> : <PlayGlyph />}
        </button>
        <span className="ap-time">
          <span className="ap-time-cur">{formatTime(shownCurrent)}</span>
          <span className="ap-time-sep"> / </span>
          <span className="ap-time-dur">{duration > 0 ? formatTime(duration) : '--:--'}</span>
        </span>
        <div
          ref={progressRef}
          className={`ap-progress${dragging ? ' dragging' : ''}`}
          role="slider"
          aria-label={t('fs.pv.progress')}
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(shownCurrent)}
          aria-valuetext={`${formatTime(shownCurrent)} / ${duration > 0 ? formatTime(duration) : '--:--'}`}
          onPointerDown={onProgressDown}
          onPointerMove={onProgressMove}
          onPointerUp={(e) => finishDrag(e, true)}
          onPointerCancel={(e) => finishDrag(e, false)}
          onPointerLeave={onProgressLeave}
        >
          <div className="ap-track">
            <div className="ap-buffered" style={{ width: `${bufferedRatio * 100}%` }} />
            <div className="ap-fill" style={{ width: `${shownRatio * 100}%` }} />
            <div className="ap-thumb" style={{ left: `${shownRatio * 100}%` }} />
          </div>
          {tipRatio != null && duration > 0 && (
            <span className="ap-tip" style={{ left: `${tipRatio * 100}%` }}>
              {formatTime(tipRatio * duration)}
            </span>
          )}
        </div>
        <div className="ap-volume">
          <button
            type="button"
            className="ap-icon-btn"
            onClick={toggleMute}
            aria-label={mutedNow ? t('fs.pv.unmute') : t('fs.pv.mute')}
            title={mutedNow ? t('fs.pv.unmute') : t('fs.pv.mute')}
          >
            {mutedNow ? <MuteGlyph /> : <VolumeGlyph />}
          </button>
          <div className="ap-volume-pop">
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={volShown}
              aria-label={t('fs.pv.volume')}
              onChange={(e) => setVol(Number(e.target.value))}
            />
          </div>
        </div>
        <button type="button" className="ap-rate" onClick={cycleRate} title={t('fs.pv.speed')} aria-label={t('fs.pv.speed')}>
          {formatRate(rate)}
        </button>
      </div>
    </div>
  );
}
