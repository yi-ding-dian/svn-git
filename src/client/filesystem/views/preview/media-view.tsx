/** 音视频预览：视频用原生 <video>；音频用自定义播放器 AudioPlayer（流式走 /api/media，支持 Range）。 */
import React from 'react';
import { t } from '../../../../shared/i18n/index.js';
import { withTabParam } from '../../../shared/tab-context.js';
import { AudioPlayer } from './audio-player.js';

export function MediaView(props: {
  kind: 'audio' | 'video';
  rel: string;
  name: string;
  onError: (msg: string) => void;
}) {
  const src = withTabParam(`/api/media?path=${encodeURIComponent(props.rel)}`);
  return (
    <div className="media-view">
      {props.kind === 'video' ? (
        <video
          className="media-video"
          controls
          preload="metadata"
          playsInline
          src={src}
          onError={() => props.onError(t('fs.pv.mediaFailed', { name: props.name }))}
        />
      ) : (
        <AudioPlayer src={src} onError={() => props.onError(t('fs.pv.mediaFailed', { name: props.name }))} />
      )}
    </div>
  );
}
