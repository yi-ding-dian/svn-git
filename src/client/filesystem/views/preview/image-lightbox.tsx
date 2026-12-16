/** 预览内图片放大灯箱（md 内嵌图片点击打开）：全屏深色遮罩 + 原图自适应。
 *  点击遮罩关闭；Esc 在捕获阶段拦截（只关灯箱，不连整个预览一起关）。 */
import React, { useEffect, useRef } from 'react';
import { t } from '../../../../shared/i18n/index.js';
import { Tooltip } from '../../../ui/tooltip.js';

export function ImageLightbox(props: { src: string; onClose: () => void }) {
  const onCloseRef = useRef(props.onClose);
  onCloseRef.current = props.onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <Tooltip content={t('fs.pv.clickClose')}>
      <div
        className="modal-mask"
        style={{
          background: 'rgba(0,0,0,.78)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'zoom-out',
          zIndex: 500,
        }}
        onClick={props.onClose}
        // 点击关闭（ESC）
      >
        <img
          src={props.src}
          style={{ maxWidth: '92vw', maxHeight: '92vh', objectFit: 'contain', borderRadius: 8, boxShadow: '0 12px 48px rgba(0,0,0,.55)' }}
          onClick={(e) => e.stopPropagation()}
        />
      </div>
    </Tooltip>
  );
}
