/** 修改文件/目录权限弹窗（详情卡片 →「修改权限…」）：
 *  - 所有者/同组/其他 × 读/写/执行三组勾选 + 常用预设（可读可写/只读/仅所有者可读写）；
 *  - 非当前用户拥有的文件（如 root）显示 sudo 密码框：密码只用于本次请求，不留存、不打印；
 *  - 远程共享访问时提示密码会经 HTTP 明文发送，请仅在可信局域网使用；
 *  - 只修改权限位（chmod），不改所有者/属组。 */
import React, { useState } from 'react';
import { ModalShell } from '../ui/modal-shell.js';
import { isImeComposing } from '../shared/utils.js';
import { post } from '../shared/api.js';
import { t } from '../../shared/i18n/index.js';

export interface ChmodResult {
  perm?: string;
  owner?: string;
  mode?: number;
  readable?: boolean;
  writable?: boolean;
  executable?: boolean;
  needSudo?: boolean;
}

/** 权限位 → `-rw-r--r--` / `drwxr-xr-x` */
export function formatPerm(mode: number, isDir: boolean): string {
  const rwx = (r: number, w: number, x: number) =>
    `${mode & r ? 'r' : '-'}${mode & w ? 'w' : '-'}${mode & x ? 'x' : '-'}`;
  return `${isDir ? 'd' : '-'}${rwx(0o400, 0o200, 0o100)}${rwx(0o040, 0o020, 0o010)}${rwx(0o004, 0o002, 0o001)}`;
}

const oct = (m: number): string => m.toString(8).padStart(3, '0');

export function ChmodDialog(props: {
  /** 相对仓库根的路径（提交给 /api/chmod） */
  rel: string;
  name: string;
  isDir: boolean;
  /** 当前权限位（0..0o777） */
  currentMode: number;
  owner?: string;
  /** 非所有者且非 root：需要 sudo 密码 */
  needSudo: boolean;
  /** 当前运行用户及其在该文件上命中的权限类别（展示"可读/可写"到底看哪一组 bits） */
  currentUser?: string;
  permClass?: 'owner' | 'group' | 'other';
  /** 远程共享访问：提示密码明文传输风险 */
  remote?: boolean;
  onClose: () => void;
  onDone: (res: ChmodResult) => void;
}) {
  const initMode = props.currentMode & 0o777;
  const [mode, setMode] = useState(initMode);
  const [needPassword, setNeedPassword] = useState(props.needSudo);
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const toggle = (bit: number) => {
    setMode((m) => m ^ bit);
    setErr('');
  };
  const setPreset = (m: number) => {
    setMode(m);
    setErr('');
  };
  const submit = () => {
    if (busy || mode === initMode) return;
    setBusy(true);
    setErr('');
    void post
      .chmod(props.rel, mode, needPassword ? password : undefined)
      .then((r) => {
        if (r.ok) {
          setPassword(''); // 立即清掉内存中的密码
          props.onDone(r);
          return;
        }
        if (r.needPassword) setNeedPassword(true);
        setErr(r.error || t('fs.chmod.failed'));
      })
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  };

  const groups = [
    { key: 'owner' as const, label: t('fs.chmod.owner'), r: 0o400, w: 0o200, x: 0o100 },
    { key: 'group' as const, label: t('fs.chmod.group'), r: 0o040, w: 0o020, x: 0o010 },
    { key: 'other' as const, label: t('fs.chmod.other'), r: 0o004, w: 0o002, x: 0o001 },
  ];
  /** 当前运行用户命中的权限组（决定预览里的可读/可写看哪一行） */
  const activeGroup = groups.find((g) => g.key === props.permClass);
  const effectiveRead = activeGroup ? (mode & activeGroup.r) !== 0 : false;
  const effectiveWrite = activeGroup ? (mode & activeGroup.w) !== 0 : false;
  const presets: { label: string; mode: number }[] = [
    { label: t('fs.chmod.presetRW'), mode: props.isDir ? 0o755 : 0o644 },
    { label: t('fs.chmod.presetRO'), mode: props.isDir ? 0o555 : 0o444 },
    { label: t('fs.chmod.presetOwner'), mode: props.isDir ? 0o700 : 0o600 },
  ];

  return (
    <ModalShell
      title={t('fs.chmod.title')}
      width={500}
      onClose={() => {
        if (busy) return;
        setPassword('');
        props.onClose();
      }}
      foot={
        <>
          <button
            onClick={() => {
              setPassword('');
              props.onClose();
            }}
            disabled={busy}
          >
            {t('common.cancel')}
          </button>
          <button className="primary" onClick={submit} disabled={busy || mode === initMode}>
            {busy ? t('fs.chmod.applying') : t('fs.chmod.apply')}
          </button>
        </>
      }
    >
      <div className="dim small" style={{ marginBottom: 8, wordBreak: 'break-all' }}>
        {props.name}
        {props.owner ? ` · ${props.owner}` : ''}
      </div>
      <div className="chmod-perm">
        <div>{t('fs.chmod.current', { perm: `${formatPerm(initMode, props.isDir)} (${oct(initMode)})` })}</div>
        <div className="chmod-perm-after">
          {t('fs.chmod.after', { perm: `${formatPerm(mode, props.isDir)} (${oct(mode)})` })}
        </div>
      </div>
      {activeGroup && (
        <div className="chmod-effective">
          {t('fs.chmod.effective', {
            user: props.currentUser || '?',
            cls: activeGroup.label,
            r: effectiveRead ? '✓' : '✗',
            w: effectiveWrite ? '✓' : '✗',
          })}
        </div>
      )}
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        {presets.map((p) => (
          <button
            key={p.label}
            className={`mini${mode === p.mode ? ' primary' : ''}`}
            disabled={busy}
            onClick={() => setPreset(p.mode)}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="chmod-grid">
        <span />
        <span className="chmod-h">{t('fs.chmod.read')}</span>
        <span className="chmod-h">{t('fs.chmod.write')}</span>
        <span className="chmod-h">{t('fs.chmod.exec')}</span>
        {groups.map((g) => (
          <React.Fragment key={g.label}>
            <span className={`chmod-h chmod-row-label${g.key === props.permClass ? ' chmod-row-active' : ''}`}>
              {g.label}
            </span>
            {[g.r, g.w, g.x].map((bit) => (
              <label key={bit} className={`chmod-cell${g.key === props.permClass ? ' chmod-row-active' : ''}`}>
                <input type="checkbox" checked={(mode & bit) !== 0} disabled={busy} onChange={() => toggle(bit)} />
              </label>
            ))}
          </React.Fragment>
        ))}
      </div>
      {props.isDir && (
        <div className="dim small" style={{ marginBottom: 6, lineHeight: 1.6 }}>
          {t('fs.chmod.dirHint')}
        </div>
      )}
      <div className="dim small" style={{ marginBottom: 8, lineHeight: 1.6 }}>
        {t('fs.chmod.execHint')}
      </div>
      {needPassword && (
        <div className="chmod-sudo">
          <div className="small" style={{ color: 'var(--warn)', marginBottom: 6, lineHeight: 1.6 }}>
            {t('fs.chmod.sudoNeed', { owner: props.owner || 'root' })}
          </div>
          {props.remote && (
            <div className="small" style={{ color: 'var(--err)', marginBottom: 6, lineHeight: 1.6 }}>
              {t('fs.chmod.sudoRemoteWarn')}
            </div>
          )}
          <input
            type="password"
            autoComplete="off"
            autoFocus
            placeholder={t('fs.chmod.passwordPlaceholder')}
            value={password}
            disabled={busy}
            onChange={(e) => {
              setPassword(e.target.value);
              setErr('');
            }}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === 'Enter') submit();
            }}
            style={{ width: '100%' }}
          />
        </div>
      )}
      {err && (
        <div className="error small" style={{ marginTop: 8, wordBreak: 'break-word' }}>
          {err}
        </div>
      )}
    </ModalShell>
  );
}
