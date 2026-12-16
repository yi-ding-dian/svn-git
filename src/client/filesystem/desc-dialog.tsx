/** 单条「说明」编辑弹窗（注入描述）：右键文件/文件夹「添加说明…/修改说明…」打开。
 *  修改只更新 module-index 注入索引快照，不回写源 md 文件；重新「注入描述」会按 md 覆盖。 */
import React, { useState } from 'react';
import { t } from '../../shared/i18n/index.js';
import { post } from '../shared/api.js';
import { isImeComposing } from '../shared/utils.js';
import { ModalShell } from '../ui/modal-shell.js';

const MAX_LEN = 120;

export function DescDialog(props: {
  rel: string;
  name: string;
  /** 当前已有说明（空串 = 还没有） */
  desc: string;
  onClose: () => void;
  /** 保存成功后刷新模块索引缓存 */
  onDone: () => void;
  onToast: (msg: string, err?: boolean) => void;
}) {
  const [text, setText] = useState(() => props.desc.slice(0, MAX_LEN));
  const [busy, setBusy] = useState(false);
  const trimmed = text.replace(/\r?\n/g, ' ').trim();
  const unchanged = trimmed === props.desc.trim();
  const submit = async () => {
    if (unchanged || busy) return;
    setBusy(true);
    try {
      await post.moduleIndexEntry(props.rel, trimmed);
      props.onToast(trimmed ? t('fs.desc.saved') : t('fs.desc.removed'));
      props.onDone();
      props.onClose();
    } catch (e) {
      props.onToast(t('fs.desc.saveFailed', { msg: (e as Error).message }), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <ModalShell
      title={props.desc ? t('fs.desc.titleEdit') : t('fs.desc.titleAdd')}
      width={460}
      minWidth={400}
      closeIcon
      onClose={props.onClose}
      foot={
        <>
          <button onClick={props.onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button className="primary" disabled={unchanged || busy} onClick={() => void submit()}>
            {trimmed ? t('common.save') : t('common.delete')}
          </button>
        </>
      }
    >
      <div className="form-row">
        <label>{t('fs.desc.label', { name: props.name })}</label>
        <input
          autoFocus
          type="text"
          value={text}
          maxLength={MAX_LEN}
          placeholder={t('fs.desc.placeholder')}
          onChange={(e) => setText(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === 'Enter' && !unchanged && !busy) {
              e.preventDefault();
              void submit();
            }
          }}
          style={{ width: '100%' }}
        />
        <div className="dim small" style={{ marginTop: 8, display: 'flex', gap: 8 }}>
          {/* 保存在注入索引中；重新「注入描述」会按 md 覆盖 */}
          <span>{t('fs.desc.hint')}</span>
          <span style={{ marginLeft: 'auto', whiteSpace: 'nowrap' }}>
            {trimmed.length}/{MAX_LEN}
          </span>
        </div>
      </div>
    </ModalShell>
  );
}
