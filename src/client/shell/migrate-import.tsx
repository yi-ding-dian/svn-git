/** 导入迁移文件（.svnmig）：选文件 + 口令解密 → 预览 → 写回凭据/偏好/项目清单。
 *
 *  导入**不会自动克隆代码**：本机缺失的项目清单会列出来，由用户自己用「获取仓库」或
 *  GitHub 同步面板处理。界面偏好写入 localStorage 后需要刷新页面才生效。
 */
import React, { useRef, useState } from 'react';
import { ModalShell } from '../ui/modal-shell.js';
import { post } from '../shared/api.js';
import { t } from '../../shared/i18n/index.js';
import { decryptMigrateFile } from '../shared/migrate-crypto.js';
import { applyMigratePrefs } from '../shared/migrate-prefs.js';
import type { MigratePayload } from '../../shared/migrate.js';
import type { GetRepoParams } from '../repo/repo-create.js';
import type { PickDirRequest } from '../shared/modal-requests.js';

/** 解密错误 → 用户可读文案 */
function explain(err: Error): string {
  const code = err.message;
  if (code === 'bad-password') return t('migrate.errBadPassword');
  if (code === 'newer-version') return t('migrate.errNewerVersion');
  if (code === 'invalid-file') return t('migrate.errInvalidFile');
  return code;
}

export function MigrateImportDialog(props: {
  onClose: () => void;
  onToast: (m: string, err?: boolean) => void;
  /** 导入成功：让 App 重新拉最近项目（偏好刷新后生效由弹窗按钮负责） */
  onImported: () => void;
  /** 克隆位置默认值（用户主目录） */
  home?: string;
  /** 发起克隆：走宿主统一的「获取仓库」后台任务（进度/认证/收录都在宿主） */
  onClone: (p: GetRepoParams) => void;
  /** 选择克隆位置：宿主注入目录选择器 */
  onPickDir: (req: PickDirRequest) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [fileText, setFileText] = useState('');
  const [pw, setPw] = useState('');
  const [payload, setPayload] = useState<MigratePayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  /** 导入完成后的结果（非 null = 显示完成视图） */
  const [done, setDone] = useState<{ n: number; missing: { path: string; url?: string }[] } | null>(null);
  /** 缺失项目克隆到哪个目录（默认用户主目录，可改/可选） */
  const [cloneDir, setCloneDir] = useState(props.home ?? '');
  /** 已发起克隆的缺失项目（防重复点；任务在后台跑） */
  const [cloning, setCloning] = useState<Set<string>>(new Set());

  const onPickFile = (f: File | undefined) => {
    if (!f) return;
    setFileName(f.name);
    setPayload(null);
    setErr('');
    const reader = new FileReader();
    reader.onload = () => setFileText(String(reader.result ?? ''));
    reader.onerror = () => setErr(t('migrate.errInvalidFile'));
    reader.readAsText(f);
  };

  const doRead = async () => {
    setErr('');
    if (!fileText) {
      setErr(t('migrate.errInvalidFile'));
      return;
    }
    setBusy(true);
    try {
      const p = await decryptMigrateFile(fileText, pw);
      setPayload(p);
    } catch (e) {
      setErr(explain(e as Error));
    } finally {
      setBusy(false);
    }
  };

  const doImport = async () => {
    if (!payload) return;
    setErr('');
    setBusy(true);
    try {
      const r = await post.importData(payload.credentials, payload.projects);
      applyMigratePrefs(payload.prefs);
      setDone({ n: r.projectsImported, missing: r.missing ?? [] });
      props.onImported();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** 克隆一个缺失项目到 cloneDir（目录名取原仓库目录名；任务在宿主后台跑） */
  const doClone = (item: { path: string; url?: string }) => {
    if (!item.url || !cloneDir.trim()) return;
    const name = item.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'repo';
    setCloning((prev) => new Set(prev).add(item.path));
    props.onClone({ type: 'git', dir: cloneDir.trim(), name, url: item.url });
  };

  const sourceName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p;

  return (
    <ModalShell
      title={t('migrate.importTitle')}
      width={620}
      onClose={props.onClose}
      foot={
        done ? (
          <>
            <button className="mini" onClick={props.onClose}>
              {t('common.close')}
            </button>
            <button className="primary" onClick={() => location.reload()}>
              {t('migrate.reloadNow')}
            </button>
          </>
        ) : (
          <>
            <button className="mini" onClick={props.onClose} disabled={busy}>
              {t('common.cancel')}
            </button>
            {payload ? (
              <button className="primary" onClick={() => void doImport()} disabled={busy}>
                {busy ? t('migrate.importing') : t('migrate.importBtn')}
              </button>
            ) : (
              <button className="primary" onClick={() => void doRead()} disabled={busy || !fileText}>
                {busy ? t('migrate.reading') : t('migrate.readBtn')}
              </button>
            )}
          </>
        )
      }
    >
      {done ? (
        <>
          <div className="small" style={{ marginBottom: 10 }}>
            {t('migrate.importDone', { n: done.n })}
          </div>
          {done.missing.length > 0 ? (
            <div style={{ marginTop: 6 }}>
              <b className="small" style={{ color: 'var(--warn, #b45309)' }}>
                {t('migrate.missingTitle')}
              </b>
              {/* 克隆位置：默认用户主目录，可手改或点「选择…」 */}
              <div className="row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
                <span className="small nowrap">{t('migrate.cloneTo')}</span>
                <input
                  type="text"
                  className="mono"
                  value={cloneDir}
                  onChange={(e) => setCloneDir(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button
                  className="mini"
                  onClick={() =>
                    props.onPickDir({
                      title: t('migrate.cloneDirTitle'),
                      startDir: cloneDir || props.home || '',
                      onPick: (p) => setCloneDir(p),
                    })
                  }
                >
                  {t('migrate.pickDir')}
                </button>
              </div>
              <div
                className="small"
                style={{
                  marginTop: 8,
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  maxHeight: 220,
                  overflowY: 'auto',
                }}
              >
                {done.missing.map((item) => (
                  <div
                    key={item.path}
                    className="row"
                    style={{
                      gap: 8,
                      alignItems: 'center',
                      padding: '6px 10px',
                      borderBottom: '1px solid var(--border)',
                    }}
                  >
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600 }}>{sourceName(item.path)}</div>
                      <div className="dim mono" style={{ wordBreak: 'break-all' }}>
                        {item.path}
                      </div>
                      <div className="dim mono" style={{ wordBreak: 'break-all' }}>
                        {item.url ?? t('migrate.noUrl')}
                      </div>
                    </span>
                    {item.url ? (
                      <button
                        className="mini primary"
                        disabled={cloning.has(item.path) || !cloneDir.trim()}
                        onClick={() => doClone(item)}
                      >
                        {cloning.has(item.path) ? t('migrate.cloneStarted') : t('migrate.clone')}
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
              <div className="dim small" style={{ marginTop: 6 }}>
                {t('migrate.missingHint')}
              </div>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <div className="small dim" style={{ marginBottom: 12 }}>
            {t('migrate.importDesc')}
          </div>

          <input
            ref={fileRef}
            type="file"
            accept=".svnmig,application/json"
            style={{ display: 'none' }}
            onChange={(e) => onPickFile(e.target.files?.[0])}
          />
          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            <button className="mini" onClick={() => fileRef.current?.click()} disabled={busy}>
              {t('migrate.pickFile')}
            </button>
            <span className="dim small" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {fileName ? t('migrate.fileChosen', { name: fileName }) : ''}
            </span>
          </div>

          <div style={{ marginTop: 12 }}>
            <div className="small" style={{ marginBottom: 4 }}>
              {t('migrate.password')}
            </div>
            <input
              type="password"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !payload && fileText && !busy) void doRead();
              }}
            />
          </div>

          {payload ? (
            <div
              style={{
                marginTop: 14,
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <b className="small">{t('migrate.previewTitle')}</b>
              <span className="small dim">
                {payload.credentials.git
                  ? t('migrate.previewCredentials', { user: payload.credentials.git.username })
                  : t('migrate.previewNoCredentials')}
              </span>
              <span className="small dim">{t('migrate.previewProjects', { n: payload.projects.length })}</span>
              <span className="small dim">
                {t('migrate.previewPrefs', { n: Object.keys(payload.prefs ?? {}).length })}
              </span>
              {payload.projects.length > 0 ? (
                <div className="mono small dim" style={{ maxHeight: 120, overflowY: 'auto', marginTop: 2 }}>
                  {payload.projects.map((p) => (
                    <div key={p.path} style={{ wordBreak: 'break-all' }}>
                      {sourceName(p.path)} <span style={{ opacity: 0.7 }}>{p.path}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {err ? (
            <div className="small" style={{ color: 'var(--err)', marginTop: 8 }}>
              {err}
            </div>
          ) : null}
        </>
      )}
    </ModalShell>
  );
}
