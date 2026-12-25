/** 音视频预览：视频用原生 <video>；音频用自定义播放器 AudioPlayer（流式走 /api/media，支持 Range）。
 *  两者都把播放现场（进度/播放状态/音量/静音/倍速）通过 onState 上报给预览面板写入会话，
 *  从「稍后看」胶囊恢复时按 restore 跳回进度并还原播放状态。 */
import React, { useRef } from 'react';
import { t } from '../../../../shared/i18n/index.js';
import { withTabParam } from '../../../shared/tab-context.js';
import type { MediaRestore, MediaState } from '../../../shared/file-sessions.js';
import { applyMediaRestore, readMediaState } from './media-state.js';
import { AudioPlayer } from './audio-player.js';

function VideoPlayer(props: {
  src: string;
  name: string;
  restore?: MediaRestore;
  onState?: (s: MediaState) => void;
  onError: (msg: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  /** 恢复只对当前 src 应用一次（切到别的视频后重新应用 / 不再重放旧恢复点） */
  const appliedSrcRef = useRef('');
  const onStateRef = useRef(props.onState);
  onStateRef.current = props.onState;
  const restoreRef = useRef(props.restore);
  restoreRef.current = props.restore;

  const report = () => {
    const v = videoRef.current;
    if (v) onStateRef.current?.(readMediaState(v));
  };

  return (
    <video
      ref={videoRef}
      className="media-video"
      controls
      preload="metadata"
      playsInline
      src={props.src}
      onLoadedMetadata={() => {
        const v = videoRef.current;
        if (v && appliedSrcRef.current !== props.src) {
          appliedSrcRef.current = props.src;
          applyMediaRestore(v, restoreRef.current);
        }
        report();
      }}
      onTimeUpdate={report}
      // seeking：拖到新位置还未缓冲完时也立刻记下目标进度（否则刚拖完就点稍后看/关闭会丢进度）
      onSeeking={report}
      onSeeked={report}
      onPlay={report}
      onPause={report}
      onEnded={report}
      onVolumeChange={report}
      onRateChange={report}
      onError={() => props.onError(t('fs.pv.mediaFailed', { name: props.name }))}
    />
  );
}

export function MediaView(props: {
  kind: 'audio' | 'video';
  rel: string;
  name: string;
  onError: (msg: string) => void;
  /** 从「稍后看」胶囊恢复：跳回进度并还原播放状态/音量/倍速 */
  restore?: MediaRestore;
  /** 播放状态变化（进度/播放暂停/音量/倍速）上报给预览面板写入会话 */
  onState?: (s: MediaState) => void;
}) {
  const src = withTabParam(`/api/media?path=${encodeURIComponent(props.rel)}`);
  return (
    <div className="media-view">
      {props.kind === 'video' ? (
        <VideoPlayer src={src} name={props.name} restore={props.restore} onState={props.onState} onError={props.onError} />
      ) : (
        <AudioPlayer
          src={src}
          restore={props.restore}
          onState={props.onState}
          onError={() => props.onError(t('fs.pv.mediaFailed', { name: props.name }))}
        />
      )}
    </div>
  );
}
