/** 音视频预览：原生 <video>/<audio> 播放（流式走 /api/media，支持 Range 拖动进度/分段加载）。 */
import React from 'react';
import { t } from '../../../../shared/i18n/index.js';

export function MediaView(props: {
  kind: 'audio' | 'video';
  rel: string;
  name: string;
  onError: (msg: string) => void;
}) {
  const src = `/api/media?path=${encodeURIComponent(props.rel)}`;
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
        <audio
          className="media-audio"
          controls
          preload="metadata"
          src={src}
          onError={() => props.onError(t('fs.pv.mediaFailed', { name: props.name }))}
        />
      )}
    </div>
  );
}
