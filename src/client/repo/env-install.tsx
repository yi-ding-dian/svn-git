/** 环境检测 / 安装弹窗：显示 svn/git 是否安装，缺失可一键安装（SSE 实时日志） */
import React, { useEffect, useRef, useState } from 'react';
import { ResizableModal } from '../ui/modal-shell.js';
import { HelpNote } from '../ui/ui.js';
import { IconOk, IconErr } from '../ui/icons.js';
import { t } from '../../shared/i18n/index.js';

/** 服务端 envInstall 推送的结构化进度（stage 未知时按安装处理） */
type EnvProgress = {
  stage: 'resolve' | 'probe' | 'download' | 'install';
  percent?: number;
  received?: number;
  total?: number;
  speed?: number;
  mirror?: string;
  label?: string;
};

function fmtSpeed(bps: number): string {
  if (bps >= 1024 * 1024) return `${(bps / 1024 / 1024).toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(bps / 1024))} KB/s`;
}

function fmtElapsed(sec: number): string {
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/** 环境检测 / 安装弹窗：显示 svn/git 是否安装，缺失可一键安装（SSE 实时日志 + 进度） */
export function EnvInstallModal(props: {
  env: { svn: { installed: boolean; version: string }; git: { installed: boolean; version: string } };
  onClose: () => void;
  onInstalled: () => void;
}) {
  const [logs, setLogs] = useState<string[]>([]);
  const [status, setStatus] = useState<'idle' | 'running' | 'done' | 'error' | 'opened'>('idle');
  const [manual, setManual] = useState('');
  const [busyTool, setBusyTool] = useState<'svn' | 'git' | ''>('');
  /** 下载/测速/安装的结构化进度（服务端 progress 事件） */
  const [progress, setProgress] = useState<EnvProgress | null>(null);
  /** 本次安装已用秒数：解析/安装阶段没有百分比，用它证明还在推进 */
  const [elapsed, setElapsed] = useState(0);
  const startedRef = useRef(0);
  const logRef = useRef<HTMLDivElement>(null);
  const esRef = useRef<EventSource | null>(null);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [logs]);

  // 安装中每秒刷新已用时间：解析/测速/安装阶段没有百分比，至少让用户看到还在推进
  useEffect(() => {
    if (status !== 'running') return;
    const timer = setInterval(
      () => setElapsed(Math.floor((Date.now() - startedRef.current) / 1000)),
      1000,
    );
    return () => clearInterval(timer);
  }, [status]);

  // 卸载时关闭 SSE（避免弹窗关闭后安装流还在后台跑）
  useEffect(() => () => esRef.current?.close(), []);

  const install = (tool: 'svn' | 'git') => {
    setStatus('running');
    setBusyTool(tool);
    setLogs([]);
    setManual('');
    startedRef.current = Date.now();
    setElapsed(0);
    setProgress({ stage: 'resolve' });
    const es = new EventSource(`/api/env-install/stream?tool=${tool}`);
    esRef.current = es;
    es.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d.line) setLogs((l) => [...l, d.line]);
        if (d.progress) setProgress(d.progress as EnvProgress);
        if (d.done) {
          es.close();
          esRef.current = null;
          setBusyTool('');
          setProgress(null);
          if (d.code === 0) {
            setStatus('done');
          } else if (d.taskOpened) {
            // 需要密码：已在系统终端打开安装命令（用户在终端里输密码执行完成），提示去终端
            setStatus('opened');
          } else {
            setStatus('error');
            if (d.manual) setManual(d.manual);
          }
        }
      } catch {
        /* ignore */
      }
    };
    es.onerror = () => {
      es.close();
      esRef.current = null;
      setBusyTool('');
      setProgress(null);
      setStatus('error');
    };
  };

  /** 取消安装：关闭 SSE 流（服务端会中断下载/安装），回到可重新安装状态 */
  const cancelInstall = () => {
    esRef.current?.close();
    esRef.current = null;
    setBusyTool('');
    setProgress(null);
    setStatus('idle');
    // 【已取消安装】
    setLogs((l) => [...l, t('repo.env.canceled')]);
  };

  const stageLabel = !progress
    ? t('repo.env.installing')
    : progress.stage === 'resolve'
      ? t('repo.env.stageResolve')
      : progress.stage === 'probe'
        ? t('repo.env.stageProbe')
        : progress.stage === 'install'
          ? `${t('repo.env.stageInstall')}${progress.label ? ` · ${progress.label}` : ''}`
          : `${t('repo.env.stageDownload')}${progress.label ? ` · ${progress.label}` : ''}`;
  const stageMeta = [
    progress?.percent != null ? `${Math.round(progress.percent)}%` : '',
    progress?.speed ? fmtSpeed(progress.speed) : '',
    progress?.mirror ? t('repo.env.progressMirror', { name: progress.mirror }) : '',
    t('repo.env.elapsed', { time: fmtElapsed(elapsed) }),
  ]
    .filter(Boolean)
    .join(' · ');

  const Row = (props: { name: string; info: { installed: boolean; version: string }; tool: 'svn' | 'git' }) => (
    <div className="vcs-row" style={{ cursor: 'default' }}>
      <span className={`badge ${props.tool}`} style={{ minWidth: 42, textAlign: 'center' }}>{props.name.toUpperCase()}</span>
      {props.info.installed ? (
        <span style={{ color: 'var(--ok)', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {/* 已安装 */}
          <IconOk size={12} />{t('repo.env.installed')}
        </span>
      ) : (
        <span style={{ color: 'var(--err)', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {/* 未安装 */}
          <IconErr size={12} />{t('repo.env.notInstalled')}
        </span>
      )}
      <span className="dim small" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {/* 仅影响 {tool} 仓库操作 */}
        {props.info.version || (props.info.installed ? '' : t('repo.env.onlyAffects', { tool: props.name.toUpperCase() }))}
      </span>
      {!props.info.installed && (
        <button className="mini primary" disabled={status === 'running'} onClick={() => install(props.tool)}>
          {/* 安装中… / 下载安装 */}
          {busyTool === props.tool && status === 'running' ? t('repo.env.installing') : t('repo.env.download')}
        </button>
      )}
    </div>
  );

  return (
    <div className="modal-mask">
      <ResizableModal width={560} onEsc={props.onClose}>
        {/* 环境检测 */}
        <h3>{t('repo.env.title')}</h3>
        <div className="body">
          <HelpNote>
            {/* 本工具同时支持  /  和  /  两种仓库。使用哪种仓库，系统需已安装对应的命令行工具；只用其中一种时，只需安装对应的一种即可，未安装的引擎仅影响该类仓库的操作。 */}
            {t('repo.env.help1')}<b>SVN</b>{t('repo.env.help2')}<b>Git</b>{t('repo.env.help3')}
          </HelpNote>
          <div className="vcs-list" style={{ marginTop: 12 }}>
            <Row name="svn" info={props.env.svn} tool="svn" />
            <Row name="git" info={props.env.git} tool="git" />
          </div>
          {(status === 'running' || status === 'done' || status === 'error' || status === 'opened') && (
            <>
              {status === 'running' && (
                <div className="env-progress">
                  <div className="env-progress-head">
                    <span className="small">{stageLabel}</span>
                    <span className="dim small">{stageMeta}</span>
                  </div>
                  <div
                    className={`env-progress-bar${progress?.percent == null ? ' indeterminate' : ''}`}
                    role="progressbar"
                    aria-valuenow={progress?.percent != null ? Math.round(progress.percent) : undefined}
                  >
                    <div
                      style={
                        progress?.percent != null
                          ? { width: `${Math.min(100, progress.percent)}%` }
                          : undefined
                      }
                    />
                  </div>
                </div>
              )}
              <div
                ref={logRef}
                className="install-log"
                style={{ marginTop: 12, height: 180, overflow: 'auto' }}
              >
                {logs.map((l, i) => (
                  <div key={i} className="small mono" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                    {l}
                  </div>
                ))}
              </div>
              {status === 'done' && (
                <div style={{ color: 'var(--ok)', marginTop: 10, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <IconOk size={13} />
                  {/* 安装完成，点击下方按钮刷新页面后即可使用 */}
                  {t('repo.env.done')}
                </div>
              )}
              {status === 'opened' && (
                <div style={{ color: 'var(--ok)', marginTop: 10, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <IconOk size={13} />
                  {/* 已在系统终端打开安装命令：请在终端里输入密码完成安装，完成后点下方刷新按钮 */}
                  {t('repo.env.terminalOpened')}
                </div>
              )}
              {status === 'error' && (
                <div className="error" style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    {/* 安装失败。请在终端手动执行： */}
                    {t('repo.env.failed')}<code className="mono">{manual || 'sudo apt-get install -y subversion git'}</code>
                  </span>
                  {/* ×：关掉这条提示（回到可重试安装的初始态） */}
                  <button className="mini" style={{ flexShrink: 0 }} title={t('common.close')} onClick={() => setStatus('idle')}>
                    ×
                  </button>
                </div>
              )}
            </>
          )}
        </div>
        <div className="foot">
          {/* 关闭 */}
          <button onClick={props.onClose} disabled={status === 'running'}>{t('common.close')}</button>
          {/* 取消安装 */}
          {status === 'running' && <button onClick={cancelInstall}>{t('repo.env.cancelInstall')}</button>}
          {/* 🔄 刷新页面 */}
          {(status === 'done' || status === 'opened') && <button className="primary" onClick={props.onInstalled}>{t('repo.env.reload')}</button>}
        </div>
      </ResizableModal>
    </div>
  );
}
