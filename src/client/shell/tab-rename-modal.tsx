/** 重命名标签页弹窗（顶栏 logo 双击 / ⋯ 菜单「重命名标签页…」打开）。
 *  - 预填当前自定义名并全选：直接打字即替换；
 *  - 留空保存 = 恢复自动跟随当前项目名；
 *  - 自定义名只对当前标签页生效（sessionStorage），刷新保留。 */
import React, { useState } from 'react';
import { ResizableModal } from '../ui/modal-shell.js';
import { isImeComposing } from '../shared/utils.js';
import { t } from '../../shared/i18n/index.js';
import { TAB_NAME_MAX } from './tab-title.js';

export function TabRenameModal(props: {
  /** 没有自定义名时浏览器标签页显示的自动标题 */
  autoTitle: string;
  /** 当前自定义名；没有则传空串 */
  current: string;
  onConfirm: (name: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(props.current);
  const trimmed = text.trim().slice(0, TAB_NAME_MAX);
  const noop = trimmed === props.current;
  const submit = () => {
    if (!noop) props.onConfirm(trimmed);
  };
  return (
    <div className="modal-mask">
      <ResizableModal width={440} minWidth={420} onEsc={props.onCancel}>
        <h3>{t('shell.tabTitle.title')}</h3>
        <div className="body">
          <div className="dim small" style={{ marginBottom: 8 }}>
            {t('shell.tabTitle.intro', { title: props.autoTitle })}
          </div>
          <input
            autoFocus
            type="text"
            value={text}
            maxLength={TAB_NAME_MAX}
            placeholder={t('shell.tabTitle.placeholder')}
            onChange={(e) => setText(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === 'Enter' && !noop) submit();
            }}
            style={{ width: '100%' }}
          />
          <div className="dim small" style={{ marginTop: 8, display: 'flex' }}>
            <span>{t('shell.tabTitle.clearHint')}</span>
            <span style={{ marginLeft: 'auto' }}>
              {trimmed.length}/{TAB_NAME_MAX}
            </span>
          </div>
        </div>
        <div className="foot">
          <button onClick={props.onCancel}>{t('common.cancel')}</button>
          <button className="primary" disabled={noop} onClick={submit}>
            {t('common.save')}
          </button>
        </div>
      </ResizableModal>
    </div>
  );
}
