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
import { findTaskByChan, TaskProgressBlock } from '../ui/task-progress.js';
import { SshKeyGenModal } from '../ui/ssh-key-gen.js';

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
  /** 已发起克隆的缺失项目（点击后立即禁用；任务状态以 tasks store 为准） */
  const [cloning, setCloning] = useState<Set<string>>(new Set());
  const tasks = useTasks();
  /** 本机已有全局凭据：预览时提示「导入不会覆盖」 */
  const [localHasGlobal, setLocalHasGlobal] = useState(false);
  /** 本机开启了「GitHub 地址自动走 SSH」：导入的 HTTPS 令牌不会生效 */
  const [githubSsh, setGithubSsh] = useState(false);
  /** 本机是否有可用 SSH 密钥（应用配置的私钥，或系统默认 ~/.ssh / ssh-agent） */
  const [hasSshKey, setHasSshKey] = useState(false);
  /** 从导入页直接生成 SSH 密钥（生成并测试成功后警告消失，可立即克隆） */
  const [sshGenOpen, setSshGenOpen] = useState(false);

  useEffect(() => {
    get
      .gitAuth()
      .then((r) => setLocalHasGlobal(Boolean(r.username && r.hasPassword)))
      .catch(() => {});
    get
      .gitGithubSsh()
      .then((r) => setGithubSsh(Boolean(r.enabled)))
      .catch(() => {});
    get
      .gitSshKey()
      .then((r) => setHasSshKey(Boolean(r.path || r.hasSystemKey)))
      .catch(() => {});
  }, []);

  /** 一键关闭全局 insteadOf（否则导入的 HTTPS 令牌会被改写走 SSH） */
  const disableSshRewrite = () => {
    void post
      .gitGithubSshSave(false)
      .then((r) => {
        if (!r.ok) {
          props.onToast(r.message || t('migrate.sshRewriteDisabled'), true);
          return;
        }
        setGithubSsh(false);
        props.onToast(t('migrate.sshRewriteDisabled'));
      })
      .catch((e: Error) => props.onToast((e as Error).message, true));
  };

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
    // SSH 地址不用 HTTPS 令牌（也不把令牌保存为该项目的专用凭据）
    const isSsh = /^(git@|ssh:\/\/)/i.test(item.url);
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
        gitCred:
          isSsh || !cred
            ? undefined
            : { username: cred.username, password: cred.password, saveAs: 'project' },
      },
      onDone,
    );
    void taskId;
  };

  const sourceName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p;

  /** 本机开了「GitHub 自动走 SSH」的警告（预览与导入完成视图都要显示） */
  const sshRewriteWarn =
    githubSsh && payload?.credentials.git ? (
      <div
        style={{
          marginBottom: 12,
          padding: '8px 10px',
          border: '1px solid var(--warn)',
          borderRadius: 6,
          background: 'rgba(212,167,50,.12)',
        }}
      >
        <div className="small" style={{ color: 'var(--warn)' }}>
          {t('migrate.sshRewriteWarn')}
        </div>
        <button className="mini" style={{ marginTop: 6 }} onClick={disableSshRewrite}>
          {t('migrate.sshRewriteDisable')}
        </button>
      </div>
    ) : null;

  /** 行内克隆状态：运行中显示实时进度（阶段/百分比/大小/速度），结束显示结果。
   *  按任务的目标路径（chan）匹配——认证失败后点「继续获取」会新建任务（新 id 但同一路径），
   *  这样前台能自动接上新任务的进度，不需要用户再点一次克隆。 */
  const taskFor = (path: string) => {
    const target = joinPath(cloneDir.trim() || props.home || '', sourceName(path));
    return findTaskByChan(tasks, target);
  };

  const cloneStatus = (path: string): React.ReactNode => {
    const task = taskFor(path);
    if (!task) return null;
    if (task.status === 'running') {
      return (
        <div style={{ marginTop: 4 }}>
          <TaskProgressBlock task={task} runningLabel={t('migrate.cloneRunning')} />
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
          {sshRewriteWarn}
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
              {/* 克隆会用迁移文件里的账号（克隆成功后存为该项目的专用凭据，不碰全局）；SSH 地址不用令牌 */}
              {payload?.credentials.git &&
              done.missing.some((m) => !/^(git@|ssh:\/\/)/i.test(m.url ?? '')) ? (
                <div className="dim small" style={{ marginTop: 4 }}>
                  {t('migrate.cloneWithCred', { user: payload.credentials.git.username })}
                </div>
              ) : null}
              {/* 有 SSH 地址项目但本机没配 SSH 私钥：先提醒，否则克隆必失败；可直接生成 */}
              {done.missing.some((m) => /^(git@|ssh:\/\/)/i.test(m.url ?? '')) && !hasSshKey ? (
                <div style={{ marginTop: 4 }}>
                  <div className="small" style={{ color: 'var(--warn)' }}>
                    {t('migrate.sshKeyMissing')}
                  </div>
                  <button className="mini" style={{ marginTop: 6 }} onClick={() => setSshGenOpen(true)}>
                    {t('repo.sshGen.open')}
                  </button>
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
                {done.missing.map((item) => {
                  // 以任务状态为准：失败/完成即恢复按钮；任务还没出现在 store 的瞬间用点击标记兜底
                  const task = taskFor(item.path);
                  const running = task ? task.status === 'running' : cloning.has(item.path);
                  return (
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
                        disabled={running}
                        onClick={() => doClone(item)}
                      >
                        {running ? t('migrate.cloneStarted') : t('migrate.clone')}
                      </button>
                    ) : null}
                  </div>
                  );
                })}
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
          {sshRewriteWarn}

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

      {/* 从导入页直接生成 SSH 密钥：测试成功会设为应用私钥，警告消失后可立即克隆 */}
      {sshGenOpen && (
        <SshKeyGenModal
          terminalDefault={false}
          onClose={() => setSshGenOpen(false)}
          onToast={props.onToast}
          onDone={() => setHasSshKey(true)}
        />
      )}
    </ModalShell>
  );
}
