/** 导入迁移文件（.svnmig）：选文件 + 口令解密 → 预览 → 写回凭据/偏好/项目清单。
 *
 *  导入**不会自动克隆代码**：本机缺失的项目清单会列出来，由用户自己用「获取仓库」或
 *  GitHub 同步面板处理。界面偏好写入 localStorage 后需要刷新页面才生效。
 */
import React, { useEffect, useRef, useState } from 'react';
import { ModalShell } from '../ui/modal-shell.js';
import { get, post } from '../shared/api.js';
import { t } from '../../shared/i18n/index.js';
import { decryptMigrateFile } from '../shared/migrate-crypto.js';
import { applyMigratePrefs } from '../shared/migrate-prefs.js';
import type { MigratePayload } from '../../shared/migrate.js';
import type { GetRepoParams } from '../repo/repo-create.js';
import type { PickDirRequest } from '../shared/modal-requests.js';
import { joinPath } from '../shared/utils.js';
import { useTasks } from '../shared/tasks.js';
import { formatSize } from '../shared/format-size.js';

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
  /** 克隆缺失项目：直接用迁移文件里的账号（gitCred 已带上），后台任务由宿主托管。
   *  返回任务 id；onDone 在任务结束（成功/失败/认证引导）后回调，用于恢复行内按钮状态。 */
  onClone: (p: GetRepoParams, onDone: () => void) => number;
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
  const [done, setDone] = useState<{
    n: number;
    missing: { path: string; url?: string }[];
    kept: boolean;
    imported: boolean;
  } | null>(null);
  /** 缺失项目克隆到哪个目录（默认用户主目录，可改/可选） */
  const [cloneDir, setCloneDir] = useState(props.home ?? '');
  /** 已发起克隆的缺失项目（防重复点；任务在后台跑） */
  const [cloning, setCloning] = useState<Set<string>>(new Set());
  /** 缺失项目当前克隆对应的后台任务 id（订阅 shared/tasks 显示行内实时进度） */
  const [cloneTaskIds, setCloneTaskIds] = useState<Record<string, number>>({});
  const tasks = useTasks();
  /** 本机已有全局凭据：预览时提示「导入不会覆盖」 */
  const [localHasGlobal, setLocalHasGlobal] = useState(false);

  useEffect(() => {
    get
      .gitAuth()
      .then((r) => setLocalHasGlobal(Boolean(r.username && r.hasPassword)))
      .catch(() => {});
  }, []);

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
      setDone({
        n: r.projectsImported,
        missing: r.missing ?? [],
        kept: r.credentialsKept === true,
        imported: r.credentialsImported === true,
      });
      props.onImported();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** 克隆缺失项目：**直接用迁移文件里的账号**（不弹窗、不再填），
   *  克隆成功后由服务端把这组凭据保存为该新项目的专用凭据（不碰全局）。
   *  文件里没带凭据时才回退本机全局。 */
  const doClone = (item: { path: string; url?: string }) => {
    if (!item.url) return;
    const name = item.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'repo';
    const cred = payload?.credentials.git;
    setCloning((prev) => new Set(prev).add(item.path));
    const onDone = () =>
      setCloning((prev) => {
        const next = new Set(prev);
        next.delete(item.path);
        return next;
      });
    const taskId = props.onClone(
      {
        type: 'git',
        dir: cloneDir.trim() || props.home || '',
        name,
        url: item.url,
        gitCred: cred ? { username: cred.username, password: cred.password, saveAs: 'project' } : undefined,
      },
      onDone,
    );
    setCloneTaskIds((prev) => ({ ...prev, [item.path]: taskId }));
  };

  const sourceName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p;

  /** 行内克隆状态：运行中显示实时进度（阶段/百分比/大小/速度），结束显示结果 */
  const cloneStatus = (path: string): React.ReactNode => {
    const id = cloneTaskIds[path];
    const task = id ? tasks.find((x) => x.id === id) : undefined;
    if (!task) return null;
    if (task.status === 'running') {
      const p = task.progress;
      const step = p?.steps?.length ? (p.steps[p.currentStep ?? 0] ?? '') : '';
      const pct = p?.total ? Math.min(100, Math.round((p.bytes / p.total) * 100)) : null;
      const parts = [
        t('migrate.cloneRunning'),
        step,
        pct != null ? `${pct}%` : '',
        p?.bytes ? formatSize(p.bytes) : '',
        p?.speed ? `${formatSize(p.speed)}/s` : '',
      ];
      return (
        <div className="small" style={{ color: 'var(--accent)', marginTop: 2, wordBreak: 'break-all' }}>
          {parts.filter(Boolean).join(' · ')}
        </div>
      );
    }
    if (task.status === 'done') {
      return (
        <div className="small" style={{ color: 'var(--ok)', marginTop: 2 }}>
          {t('migrate.cloneDoneShort')}
        </div>
      );
    }
    return (
      <div className="small" style={{ color: 'var(--err)', marginTop: 2, wordBreak: 'break-all' }}>
        {task.message ?? t('migrate.cloneFailedShort')}
      </div>
    );
  };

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
          {done.kept ? (
            <div className="dim small" style={{ marginBottom: 6 }}>
              {t('migrate.credentialsKept')}
            </div>
          ) : done.imported ? (
            <div className="dim small" style={{ marginBottom: 6 }}>
              {t('migrate.credentialsImported')}
            </div>
          ) : null}
          {done.missing.length > 0 ? (
            <div style={{ marginTop: 6 }}>
              <b className="small" style={{ color: 'var(--warn, #b45309)' }}>
                {t('migrate.missingTitle')}
              </b>
              {/* 克隆会用迁移文件里的账号（克隆成功后存为该项目的专用凭据，不碰全局） */}
              {payload?.credentials.git ? (
                <div className="dim small" style={{ marginTop: 4 }}>
                  {t('migrate.cloneWithCred', { user: payload.credentials.git.username })}
                </div>
              ) : null}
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
                      {/* 克隆位置预览：与获取仓库弹窗同一句，随「克隆到」输入实时变化 */}
                      {item.url ? (
                        <div className="dim small" style={{ wordBreak: 'break-all', marginTop: 2 }}>
                          {t('migrate.clonePreview', {
                            url: item.url,
                            path: joinPath(cloneDir.trim() || props.home || '', sourceName(item.path)),
                          })}
                        </div>
                      ) : null}
                      {cloneStatus(item.path)}
                    </span>
                    {item.url ? (
                      <button
                        className="mini primary"
                        disabled={cloning.has(item.path)}
                        onClick={() => doClone(item)}
                      >
                        {cloning.has(item.path) ? t('migrate.cloneStarted') : t('migrate.clone')}
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
              <div className="dim small" style={{ marginTop: 6 }}>
                {t('migrate.cloneAutoOpen')}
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
              {payload.credentials.git && localHasGlobal ? (
                <span className="small" style={{ color: 'var(--warn, #b45309)' }}>
                  {t('migrate.credentialsWillKeep')}
                </span>
              ) : null}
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
