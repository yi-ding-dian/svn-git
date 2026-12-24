/** 远程部署面板（发布弹窗「远程部署」tab，仅开发机可用）。
 *
 *  后端 /api/deploy/* 复用仓库里的 deploy/wsl-preconfig.mjs（与 --ui / CLI 同一套逻辑）；
 *  应用根没有该脚本时（普通用户的发布版）release-hub 不显示本 tab。
 *  流程：填服务器/包/方式/访问设置 → 只读预览（确认弹窗）→ 执行（NDJSON 日志）→ 结果。 */
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ModalShell } from '../ui/modal-shell.js';
import { GridIcon, IconFolder } from '../ui/icons.js';
import {
  post,
  type DeployBrowseResult,
  type DeployMode,
  type DeployPayload,
  type DeployPreview,
  type DeploySsh,
  type DeployStatus,
} from '../shared/api.js';
import { t } from '../../shared/i18n/index.js';

type SshAuth = 'password' | 'key';
type AccessMode = 'lan' | 'custom' | 'password';
type Phase = 'idle' | 'previewing' | 'running' | 'done' | 'failed';

const ACCESS_LABELS = {
  lan: 'ops.deploy.accessLan',
  custom: 'ops.deploy.accessCustom',
  password: 'ops.deploy.accessPasswordMode',
} as const;

const DEPLOY_MODES = [
  { key: 'upgrade', title: 'ops.deploy.modeUpgrade', desc: 'ops.deploy.modeUpgradeDesc' },
  { key: 'package', title: 'ops.deploy.modePackage', desc: 'ops.deploy.modePackageDesc' },
  { key: 'apply', title: 'ops.deploy.modeApply', desc: 'ops.deploy.modeApplyDesc' },
] as const;

function joinDir(base: string, name: string): string {
  return `${base.replace(/\/+$/, '')}/${name}`;
}

/** 外层弹窗 foot 的「部署到服务器」按钮通过它触发预览 */
export interface RemoteDeployHandle {
  preview: () => void;
}

export const RemoteDeployPanel = forwardRef<
  RemoteDeployHandle,
  {
    /** 当前 tab 是否激活（常驻挂载 display:none 切换，运行中切 tab 不中断） */
    active?: boolean;
    status: DeployStatus;
    onRunningChange?: (running: boolean) => void;
    /** foot 按钮状态上报：是否禁用 + 进行中文案 */
    onStateChange?: (s: { disabled: boolean; busyText: string }) => void;
  }
>(function RemoteDeployPanel(props, ref) {
  const pkgs = props.status.packages;
  const [pkgSel, setPkgSel] = useState(pkgs[0]?.path ?? '');
  const [pkgCustom, setPkgCustom] = useState('');
  const saved = props.status.saved;
  const [host, setHost] = useState(saved?.host ?? '');
  const [port, setPort] = useState(String(saved?.port ?? 22));
  const [user, setUser] = useState(saved?.user ?? '');
  const [auth, setAuth] = useState<SshAuth>('password');
  const [sshPassword, setSshPassword] = useState('');
  const [keyPath, setKeyPath] = useState(props.status.defaultKey ?? '');
  const [keyPass, setKeyPass] = useState('');
  const [remoteDir, setRemoteDir] = useState('~/svn-git-wsl');
  const [deployMode, setDeployMode] = useState<DeployMode>('upgrade');
  const [accessMode, setAccessMode] = useState<AccessMode>('password');
  const [accessPassword, setAccessPassword] = useState('');
  const [allowText, setAllowText] = useState('');
  const [readOnly, setReadOnly] = useState(true);
  const [maxViewers, setMaxViewers] = useState('2');
  const [allowTerminal, setAllowTerminal] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [preview, setPreview] = useState<DeployPreview | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [error, setError] = useState('');
  const [logs, setLogs] = useState('');
  const [resultLine, setResultLine] = useState('');
  const logRef = useRef<HTMLPreElement>(null);
  // 远程目录选择弹窗
  const [dirOpen, setDirOpen] = useState(false);
  const [dirData, setDirData] = useState<DeployBrowseResult | null>(null);
  const [dirInput, setDirInput] = useState('');
  const [dirError, setDirError] = useState('');
  const [dirLoading, setDirLoading] = useState(false);
  const dirSeq = useRef(0);

  const running = phase === 'previewing' || phase === 'running';
  const pkg = pkgCustom.trim() || pkgSel;
  const onRunningChange = props.onRunningChange;

  useEffect(() => {
    onRunningChange?.(phase === 'running');
  }, [phase, onRunningChange]);

  const onStateChange = props.onStateChange;
  useEffect(() => {
    onStateChange?.({
      disabled: running,
      busyText: phase === 'running' ? t('ops.deploy.running') : phase === 'previewing' ? t('ops.deploy.previewing') : '',
    });
  }, [running, phase, onStateChange]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logs]);

  const buildSsh = useCallback(
    (): DeploySsh => ({
      host: host.trim(),
      port: Number(port) || 22,
      user: user.trim(),
      auth,
      keyPath: auth === 'key' ? keyPath.trim() : undefined,
      keyPassphrase: auth === 'key' ? keyPass : undefined,
      password: auth === 'password' ? sshPassword : undefined,
    }),
    [host, port, user, auth, keyPath, keyPass, sshPassword],
  );

  const buildPayload = useCallback((): DeployPayload => {
    const mv = maxViewers.trim() === '' ? 2 : Number(maxViewers);
    return {
      pkg,
      mode: accessMode,
      // 仅「密码访问」模式才带访问密码；局域网 / 自定义 IP 不设密码
      password: accessMode === 'password' ? accessPassword : '',
      readOnly,
      maxViewers: Number.isFinite(mv) ? mv : 2,
      allowText,
      allowRemoteTerminal: !readOnly && allowTerminal,
      deployMode,
      ssh: buildSsh(),
      remoteDir: remoteDir.trim() || undefined,
    };
  }, [pkg, accessMode, accessPassword, readOnly, maxViewers, allowText, allowTerminal, deployMode, buildSsh, remoteDir]);

  const testConnection = async () => {
    if (testing || running) return;
    setTesting(true);
    setTestResult(null);
    try {
      const r = await post.deployTest(buildSsh());
      if (auth === 'key' && !keyPath.trim() && r.keyPath) setKeyPath(r.keyPath);
      setTestResult({
        ok: true,
        text: t('ops.deploy.testOk', { target: `${r.user ?? user}@${r.host ?? host}:${r.port ?? port}`, home: r.home ?? '' }),
      });
    } catch (e) {
      setTestResult({ ok: false, text: t('ops.deploy.testFail', { msg: (e as Error).message }) });
    } finally {
      setTesting(false);
    }
  };

  const startPreview = async () => {
    if (!pkg) {
      setError(t('ops.deploy.noPkg'));
      return;
    }
    setError('');
    setPreviewError('');
    setPreview(null);
    setLogs('');
    setResultLine('');
    setPhase('previewing');
    try {
      const r = await post.deployPreview(buildPayload());
      if (!r.ok || !r.preview) {
        setPreviewError(r.error || t('ops.deploy.previewFail'));
        return;
      }
      setPreview(r.preview);
    } catch (e) {
      setPreviewError((e as Error).message);
    } finally {
      setPhase('idle');
    }
  };

  useImperativeHandle(ref, () => ({
    preview: () => {
      void startPreview();
    },
  }));

  const runDeploy = async () => {
    setPreview(null);
    setError('');
    setResultLine('');
    setLogs('');
    setPhase('running');
    const buf: string[] = [];
    let errMsg = '';
    let warnMsg = '';
    const final = { version: '', commit: '', dirty: false };
    try {
      await post.deployRun(buildPayload(), (ev) => {
        if (ev.type === 'log') {
          buf.push(ev.line);
          setLogs(buf.join('\n'));
        } else if (ev.type === 'error') {
          errMsg = ev.message;
        } else if (ev.type === 'done') {
          if (ev.warning) warnMsg = ev.warning;
          const info = ev.summary?.info;
          if (info?.version) {
            final.version = info.version;
            final.commit = info.commit ?? '';
            final.dirty = Boolean(info.dirty);
          }
        }
      });
    } catch (e) {
      errMsg = (e as Error).message;
    }
    if (errMsg) {
      setError(errMsg);
      setPhase('failed');
      return;
    }
    if (final.version) {
      const ver = `svn-git ${final.version}${final.dirty ? '*' : ''}${final.commit ? ` (${final.commit})` : ''}`;
      setResultLine(t('ops.deploy.resultDone', { v: ver }));
    } else {
      setResultLine(t('ops.deploy.resultDoneNoInfo'));
    }
    if (warnMsg) {
      setError(t('ops.deploy.verifyWarn'));
      setPhase('failed');
      return;
    }
    setPhase('done');
  };

  // ---------- 远程目录选择弹窗 ----------
  const browseRemote = async (dir: string): Promise<boolean> => {
    const seq = ++dirSeq.current;
    setDirLoading(true);
    setDirError('');
    try {
      const r = await post.deployBrowse(buildSsh(), dir);
      if (seq !== dirSeq.current) return true;
      if (!r.ok) {
        setDirError(r.error || t('ops.deploy.dirFail'));
        return false;
      }
      setDirData(r);
      setDirInput(r.path);
      return true;
    } catch (e) {
      if (seq !== dirSeq.current) return true;
      setDirError((e as Error).message);
      return false;
    } finally {
      if (seq === dirSeq.current) setDirLoading(false);
    }
  };

  const openDirPicker = () => {
    const start = remoteDir.trim();
    setDirOpen(true);
    setDirData(null);
    setDirError('');
    setDirInput(start);
    void browseRemote(start).then((ok) => {
      // 起始路径无效（如默认 ~/svn-git-wsl 尚未创建）：回退到远程用户 HOME
      if (!ok && start) {
        setDirError('');
        void browseRemote('');
      }
    });
  };

  const field = (label: string, node: React.ReactNode) => (
    <label className="deploy-field">
      <span>{label}</span>
      {node}
    </label>
  );

  return (
    <>
      <div
        className="deploy-scroll"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          flex: 1,
          minHeight: 0,
          overflow: 'auto',
          paddingRight: 4,
        }}
      >
        {/* 服务器 */}
        <div className="dim small" style={{ fontWeight: 700 }}>{t('ops.deploy.sshSection')}</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 84px 1fr', gap: 8 }}>
          {field(t('ops.deploy.host'), <input type="text" value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.0.20" disabled={running} />)}
          {field(t('ops.deploy.port'), <input type="text" value={port} onChange={(e) => setPort(e.target.value)} disabled={running} />)}
          {field(t('ops.deploy.user'), <input type="text" value={user} onChange={(e) => setUser(e.target.value)} placeholder="valwell" disabled={running} />)}
        </div>
        <div className="row" style={{ gap: 14, flexWrap: 'wrap' }}>
          <span className="dim small">{t('ops.deploy.auth')}</span>
          <label className="row" style={{ gap: 4 }}>
            <input type="radio" name="deploy-auth" checked={auth === 'password'} onChange={() => setAuth('password')} disabled={running} />
            <span className="small">{t('ops.deploy.authPassword')}</span>
          </label>
          <label className="row" style={{ gap: 4 }}>
            <input type="radio" name="deploy-auth" checked={auth === 'key'} onChange={() => setAuth('key')} disabled={running} />
            <span className="small">{t('ops.deploy.authKey')}</span>
          </label>
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: auth === 'password' ? 'minmax(0, 1fr) auto' : 'minmax(0, 1fr) minmax(0, 1fr) auto',
            gap: 8,
            alignItems: 'end',
          }}
        >
          {auth === 'password' ? (
            field(
              t('ops.deploy.sshPassword'),
              <input
                type="password"
                autoComplete="new-password"
                value={sshPassword}
                onChange={(e) => setSshPassword(e.target.value)}
                disabled={running}
              />,
            )
          ) : (
            <>
              {field(
                t('ops.deploy.keyPath'),
                <input type="text" value={keyPath} onChange={(e) => setKeyPath(e.target.value)} placeholder={t('ops.deploy.keyPathPlaceholder')} disabled={running} />,
              )}
              {field(
                t('ops.deploy.keyPass'),
                <input type="password" autoComplete="new-password" value={keyPass} onChange={(e) => setKeyPass(e.target.value)} disabled={running} />,
              )}
            </>
          )}
          <button
            className="mini"
            onClick={() => void testConnection()}
            disabled={running || testing}
            style={{ whiteSpace: 'nowrap', marginBottom: 3 }}
          >
            {testing ? t('ops.deploy.testing') : t('ops.deploy.testBtn')}
          </button>
        </div>
        {testResult && (
          <div className="small" style={{ color: testResult.ok ? 'var(--ok)' : 'var(--err)' }}>
            {testResult.text}
          </div>
        )}
        <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            {field(
              t('ops.deploy.remoteDir'),
              <input type="text" value={remoteDir} onChange={(e) => setRemoteDir(e.target.value)} placeholder="~/svn-git-wsl" disabled={running} />,
            )}
          </div>
          <button className="mini" onClick={openDirPicker} disabled={running} title={t('ops.deploy.pickDirTip')}>
            <IconFolder size={14} /> {t('ops.deploy.pickDir')}
          </button>
        </div>

        {/* 部署包 */}
        <div className="dim small" style={{ fontWeight: 700 }}>{t('ops.deploy.pkgSection')}</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          {field(
            t('ops.deploy.pkg'),
            <select value={pkgSel} onChange={(e) => setPkgSel(e.target.value)} disabled={running || pkgs.length === 0}>
              {pkgs.length === 0 && <option value="">{t('ops.deploy.pkgEmpty')}</option>}
              {pkgs.map((p) => (
                <option key={p.path} value={p.path}>
                  {p.name}（{p.mtime}）
                </option>
              ))}
            </select>,
          )}
          {field(
            t('ops.deploy.pkgCustom'),
            <input type="text" value={pkgCustom} onChange={(e) => setPkgCustom(e.target.value)} placeholder={t('ops.deploy.pkgCustomPlaceholder')} disabled={running} />,
          )}
        </div>

        {/* 部署方式 */}
        <div className="dim small" style={{ fontWeight: 700 }}>{t('ops.deploy.modeSection')}</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
          {DEPLOY_MODES.map((m) => (
            <label
              key={m.key}
              className="row"
              style={{
                gap: 6,
                alignItems: 'flex-start',
                padding: '7px 9px',
                border: `1px solid ${deployMode === m.key ? 'var(--accent)' : 'var(--border)'}`,
                borderRadius: 8,
                cursor: running ? 'default' : 'pointer',
                fontSize: 12,
              }}
            >
              <input
                type="radio"
                name="deploy-mode"
                checked={deployMode === m.key}
                onChange={() => setDeployMode(m.key)}
                disabled={running}
                style={{ marginTop: 2 }}
              />
              <span style={{ minWidth: 0 }}>
                <b style={{ display: 'block' }}>{t(m.title)}</b>
                <span className="dim small" style={{ display: 'block', lineHeight: 1.45 }}>{t(m.desc)}</span>
              </span>
            </label>
          ))}
        </div>
        {deployMode === 'upgrade' && <div className="dim small">{t('ops.deploy.upgradeHint')}</div>}

        {/* 访问设置 */}
        {deployMode !== 'upgrade' && (
          <>
            <div className="dim small" style={{ fontWeight: 700 }}>{t('ops.deploy.accessSection')}</div>
            <div className="row" style={{ gap: 14, flexWrap: 'wrap' }}>
              <span className="dim small">{t('ops.deploy.accessMode')}</span>
              {(['lan', 'custom', 'password'] as AccessMode[]).map((m) => (
                <label key={m} className="row" style={{ gap: 4 }}>
                  <input type="radio" name="deploy-access-mode" checked={accessMode === m} onChange={() => setAccessMode(m)} disabled={running} />
                  <span className="small">{t(ACCESS_LABELS[m])}</span>
                </label>
              ))}
            </div>
            {accessMode !== 'lan' && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {accessMode === 'password' &&
                  field(
                    t('ops.deploy.accessPassword'),
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={accessPassword}
                      onChange={(e) => setAccessPassword(e.target.value)}
                      placeholder={t('ops.deploy.accessPasswordPlaceholder')}
                      disabled={running}
                    />,
                  )}
                {accessMode === 'custom' &&
                  field(
                    t('ops.deploy.allow'),
                    <textarea rows={2} value={allowText} onChange={(e) => setAllowText(e.target.value)} placeholder="192.168.1.20, 10.0.0.0/24" disabled={running} />,
                  )}
              </div>
            )}
            <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
              <label className="row" style={{ gap: 5 }}>
                <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} disabled={running} />
                <span className="small">{t('ops.deploy.readOnly')}</span>
              </label>
              <label className="row" style={{ gap: 5 }}>
                <span className="small">{t('ops.deploy.maxViewers')}</span>
                <input type="text" value={maxViewers} onChange={(e) => setMaxViewers(e.target.value)} style={{ width: 56 }} disabled={running} />
              </label>
              <label className="row" style={{ gap: 5 }}>
                <input
                  type="checkbox"
                  checked={!readOnly && allowTerminal}
                  onChange={(e) => setAllowTerminal(e.target.checked)}
                  disabled={running || readOnly}
                />
                <span className="small">{t('ops.deploy.allowTerminal')}</span>
              </label>
            </div>
          </>
        )}

        {/* 错误 / 结果 / 日志 */}
        {previewError && <div className="error">⚠ {previewError}</div>}
        {error && <div className="error">⚠ {error}</div>}
        {resultLine && (
          <div className="small" style={{ color: phase === 'done' ? 'var(--ok)' : 'var(--warn)', fontWeight: 600 }}>
            {resultLine}
          </div>
        )}
        {logs && (
          <pre
            ref={logRef}
            className="mono small"
            style={{
              margin: 0,
              padding: 8,
              background: 'var(--panel2)',
              border: '1px solid var(--border)',
              borderRadius: 6,
              maxHeight: 180,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
            }}
          >
            {logs}
          </pre>
        )}
      </div>

      {/* 部署预览确认弹窗 */}
      {preview && (
        <ModalShell
          title={t('ops.deploy.previewTitle')}
          width={560}
          onClose={() => setPreview(null)}
          foot={
            <>
              <button className="mini" onClick={() => setPreview(null)}>
                {t('common.cancel')}
              </button>
              <button className="primary" onClick={() => void runDeploy()}>
                {t('ops.deploy.confirm')}
              </button>
            </>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, lineHeight: 1.7 }}>
            <div>
              <div className="dim small" style={{ fontWeight: 700 }}>{t('ops.deploy.targetSection')}</div>
              <div>{t('ops.deploy.svServer')}：<b>{preview.user}@{preview.host}:{preview.port}</b></div>
              <div>{t('ops.deploy.svHome')}：<span className="mono small">{preview.home}</span></div>
              <div>
                {t('ops.deploy.svDir')}：<span className="mono small">{preview.remoteDir}</span>
                {!preview.remoteDirExists && <span className="tag warn" style={{ marginLeft: 6 }}>{t('ops.deploy.dirNotExist')}</span>}
              </div>
            </div>
            <div>
              <div className="dim small" style={{ fontWeight: 700 }}>
                {t('ops.deploy.previewSection')}（
                {preview.deployMode === 'upgrade'
                  ? t('ops.deploy.modeUpgrade')
                  : preview.deployMode === 'package'
                    ? t('ops.deploy.modePackage')
                    : t('ops.deploy.modeApply')}
                ）
              </div>
              <div>
                {t('ops.deploy.svPkg')}：<b className="mono small">{preview.packageName}</b>
              </div>
              <div>
                {t('ops.deploy.svTarget')}：<span className="mono small">{preview.targetDir || preview.remoteDir}</span>
                {preview.targetExists && <span className="tag warn" style={{ marginLeft: 6 }}>{t('ops.deploy.targetBackup')}</span>}
              </div>
              <div>
                {t('ops.deploy.svSteps')}：
                {preview.deployMode === 'apply'
                  ? t('ops.deploy.stepsApply')
                  : preview.deployMode === 'upgrade'
                    ? t('ops.deploy.stepsUpgrade')
                    : t('ops.deploy.stepsPackage')}
              </div>
              <div>
                {t('ops.deploy.svService')}：
                {preview.runningService ? (
                  <b>
                    svn-git {preview.runningService.version}
                    {preview.runningService.dirty ? '*' : ''}（{preview.runningService.commit}）
                  </b>
                ) : (
                  <span className="dim">{t('ops.deploy.noService')}</span>
                )}
              </div>
            </div>
            <div>
              <div className="dim small" style={{ fontWeight: 700 }}>{t('ops.deploy.accessSection')}</div>
              {preview.access ? (
                <>
                  <div>
                    {t('ops.deploy.svAccessMode')}：<b>{t(ACCESS_LABELS[preview.access.mode])}</b>
                  </div>
                  <div>
                    {t('ops.deploy.svReadOnly')}：<b>{preview.access.readOnly ? t('ops.deploy.roYes') : t('ops.deploy.roNo')}</b>
                  </div>
                  <div>
                    {t('ops.deploy.svPassword')}：<b>{preview.access.passwordSet ? t('ops.deploy.pwdSet') : t('ops.deploy.pwdUnset')}</b>
                  </div>
                  <div>
                    {t('ops.deploy.svMax')}：<b>{preview.access.maxViewers}</b>
                  </div>
                  {preview.access.mode === 'custom' && (
                    <div>
                      {t('ops.deploy.svAllow')}：<span className="mono small">{preview.access.allow.join(', ')}</span>
                    </div>
                  )}
                  {preview.access.allowRemoteTerminal && (
                    <div style={{ color: 'var(--err)' }}>{t('ops.deploy.svTerminal')}</div>
                  )}
                </>
              ) : (
                <div>
                  <b>{t('ops.deploy.keepConfig')}</b>
                  <span className="dim small" style={{ marginLeft: 6 }}>{t('ops.deploy.keepConfigHint')}</span>
                </div>
              )}
            </div>
            {preview.warnings.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {preview.warnings.map((w) => (
                  <div
                    key={w}
                    className="small"
                    style={{
                      color: 'var(--warn)',
                      background: 'rgba(154,103,0,.12)',
                      border: '1px solid rgba(154,103,0,.35)',
                      borderRadius: 6,
                      padding: '5px 8px',
                      lineHeight: 1.5,
                    }}
                  >
                    ⚠ {w}
                  </div>
                ))}
              </div>
            )}
          </div>
        </ModalShell>
      )}

      {/* 远程目录选择弹窗（仿「打开项目」目录浏览器） */}
      {dirOpen && (
        <ModalShell
          title={t('ops.deploy.dirTitle')}
          width={600}
          height={480}
          onClose={() => setDirOpen(false)}
          foot={
            <>
              <button className="mini" onClick={() => setDirOpen(false)}>
                {t('common.cancel')}
              </button>
              <button
                className="primary"
                disabled={!dirData?.path}
                onClick={() => {
                  if (!dirData?.path) return;
                  setRemoteDir(dirData.path);
                  setDirOpen(false);
                }}
              >
                {t('ops.deploy.dirSelect')}
              </button>
            </>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minHeight: 0, flex: 1 }}>
            <div className="row" style={{ gap: 6 }}>
              <button className="mini" disabled={!dirData?.parent || dirLoading} onClick={() => dirData?.parent && void browseRemote(dirData.parent)}>
                {t('ops.deploy.dirUp')}
              </button>
              <input
                style={{ flex: 1, minWidth: 0 }}
                className="mono"
                type="text"
                value={dirInput}
                placeholder={t('ops.deploy.dirPlaceholder')}
                disabled={dirLoading}
                onChange={(e) => {
                  setDirInput(e.target.value);
                  dirSeq.current++;
                  setDirLoading(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void browseRemote(dirInput.trim());
                  }
                }}
              />
              <button className="mini" disabled={dirLoading} onClick={() => void browseRemote(dirInput.trim())}>
                {t('ops.deploy.dirOpen')}
              </button>
            </div>
            <div className="row" style={{ gap: 6 }}>
              <span className="dim small">{t('ops.deploy.dirCurrent')}</span>
              <span className="mono small" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {dirData?.path ?? ''}
              </span>
            </div>
            {dirData && (
              <div className={`deploy-banner ${dirData.hasRunWsl ? 'ok' : 'info'}`}>
                {dirData.hasRunWsl ? t('ops.deploy.dirBannerOk') : t('ops.deploy.dirBannerInfo')}
              </div>
            )}
            {dirError && <div className="error" style={{ marginBottom: 0 }}>⚠ {dirError}</div>}
            {dirLoading && <div className="loading" style={{ padding: '10px 0' }}>{t('ops.deploy.dirLoading')}</div>}
            {!dirLoading && dirData && (
              <div className="open-grid" style={{ maxHeight: 'none', flex: 1, minHeight: 0, alignContent: 'start' }}>
                {dirData.dirs.length === 0 && !dirData.parent && (
                  <div className="dim small" style={{ gridColumn: '1 / -1', padding: 8 }}>{t('ops.deploy.dirEmpty')}</div>
                )}
                {dirData.parent && (
                  <div className="open-grid-item dir" onClick={() => void browseRemote(dirData.parent ?? '')} title={t('ops.deploy.dirUp')}>
                    <GridIcon isDir name=".." size={36} />
                    <span className="open-grid-name">../</span>
                  </div>
                )}
                {dirData.dirs.map((name) => (
                  <div
                    key={name}
                    className="open-grid-item dir"
                    onClick={() => void browseRemote(joinDir(dirData.path, name))}
                    title={name}
                  >
                    <GridIcon isDir name={name} size={36} />
                    <span className="open-grid-name">{name}/</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </ModalShell>
      )}
    </>
  );
});
