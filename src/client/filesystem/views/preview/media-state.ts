/** 媒体播放现场读写工具（视频 <video> 与音频 AudioPlayer 共用）：
 *  - readMediaState：从媒体元素读取当前进度/播放状态/音量/倍速，上报给会话；
 *  - applyMediaRestore：从「稍后看」胶囊恢复时把进度、音量/静音/倍速应用到媒体元素。 */
import type { MediaRestore, MediaState } from '../../../shared/file-sessions.js';

/** 从 <video>/<audio> 元素读取当前播放现场 */
export function readMediaState(el: HTMLMediaElement): MediaState {
  return {
    time: Number.isFinite(el.currentTime) ? el.currentTime : 0,
    duration: Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0,
    playing: !el.paused && !el.ended,
    volume: el.volume,
    muted: el.muted,
    rate: el.playbackRate,
  };
}

/** 把恢复现场应用到媒体元素：跳回进度、还原音量/静音/倍速；离开时在播放则尝试继续播放（被浏览器拦下就停在进度处） */
export function applyMediaRestore(el: HTMLMediaElement, restore: MediaRestore | undefined): void {
  if (!restore) return;
  if (restore.time != null && restore.time > 0) {
    // 落在末尾 0.5s 内会被当成播完直接结束：收一点余量，停在终帧前
    const max = Number.isFinite(el.duration) && el.duration > 0 ? Math.max(0, el.duration - 0.5) : restore.time;
    el.currentTime = Math.min(restore.time, max);
  }
  if (restore.volume != null) el.volume = Math.min(1, Math.max(0, restore.volume));
  if (restore.muted != null) el.muted = restore.muted;
  if (restore.rate != null && restore.rate > 0) el.playbackRate = restore.rate;
  if (restore.playing) void el.play().catch(() => {});
}
