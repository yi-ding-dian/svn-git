/** 生成 SSH 密钥弹窗：生成 ed25519 密钥对 → 显示公钥供复制到 GitHub → 可测试连接。
 *
 *  私钥保存在 ~/.config/svngit/ssh/id_ed25519（由服务端生成并写入应用配置），
 *  前端只拿公钥文本；私钥内容永不显示、不进日志、不进迁移文件。
 */
import React, { useEffect, useState } from 'react';
import { ModalShell } from './modal-shell.js';
import { get, post } from '../shared/api.js';
import { t } from '../../shared/i18n/index.js';

export function SshKeyGenModal(props: {
  /** 默认是否勾选「同时用于终端 git」 */
  terminalDefault?: boolean;
  onClose: () => void;
  onToast: (m: string, err?: boolean) => void;
  /** 生成成功：让调用方刷新私钥回显（Git 信息弹窗） */
  onDone: () => void;
}) {
  const [useForTerminal, setUseForTerminal] = useState(Boolean(props.terminalDefault));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  /** 「重新生成」二次确认条是否展开（会替换当前正在用的 key，必须用户明确点确认） */
  const [confirming, setConfirming] = useState(false);
  /** 重新生成后旧密钥的备份路径（服务端返回，生成失败时不会替换） */
  const [backedUp, setBackedUp] = useState('');
  const [result, setResult] = useState<{
    keyPath?: string;
    publicKey?: string;
    existing?: boolean;
  } | null>(null);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  /** 当前全局 GitHub 账号登录名（显示"将添加到 GitHub 账号：xxx"；拿不到为空串） */
  const [ghLogin, setGhLogin] = useState('');
  const [adding, setAdding] = useState(false);
  const [addMsg, setAddMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    get
      .githubUser()
      .then((r) => {
        if (!cancelled && r.ok) setGhLogin(r.login ?? '');
      })
      .catch(() => {
        /* 查不到账号：保留手动复制的提示 */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /** 把当前公钥一键添加到 GitHub 账号（用已配置的全局 Token，无需额外登录）；
   *  失败时显示服务端原因（未配 Token / 缺权限 / 公钥已存在等） */
  const addToGithub = () => {
    const publicKey = result?.publicKey ?? '';
    if (!publicKey) return;
    setAdding(true);
    setAddMsg(null);
    void post
      .githubSshKeyAdd(publicKey)
      .then((r) => {
        if (!r.ok) {
          setAddMsg({ ok: false, text: r.message ?? '' });
          return;
        }
        setAddMsg({
          ok: true,
          text: r.alreadyExists ? t('repo.sshGen.addToGithubExists') : t('repo.sshGen.addToGithubDone'),
        });
      })
      .catch((e: Error) => setAddMsg({ ok: false, text: e.message }))
      .finally(() => setAdding(false));
  };

  /** 生成只落盘：**不修改应用私钥配置**，等测试连接成功后才设置（见 testConnection）。
   *  regenerate=true 会替换默认位置上的旧密钥（服务端先备份）。 */
  const generate = (regenerate = false) => {
    setErr('');
    setBusy(true);
    setConfirming(false);
    void post
      .sshKeyGenerate(regenerate)
      .then((r) => {
        setResult({ keyPath: r.keyPath, publicKey: r.publicKey, existing: r.existing });
        setBackedUp(r.backedUp ?? '');
        setTestMsg(null);
        setAddMsg(null);
      })
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  };

  const copyPublicKey = () => {
    const text = result?.publicKey ?? '';
    if (!text) return;
    void navigator.clipboard
      ?.writeText(text)
      .then(() => props.onToast(t('repo.sshGen.copied')))
      .catch(() => props.onToast(t('repo.sshGen.copied'), true));
  };

  /** 测试连接：成功才把这把私钥设为应用私钥（覆盖旧配置前先确认它真能用） */
  const testConnection = () => {
    const keyPath = result?.keyPath;
    if (!keyPath) return;
    setBusy(true);
    setTestMsg(null);
    void post
      .sshTest(keyPath)
      .then(async (r) => {
        setTestMsg({ ok: r.ok, text: r.message });
        if (!r.ok) return;
        const sr = await post.gitSshKeySave(keyPath, useForTerminal);
        if (!sr.ok) {
          props.onToast(sr.message, true);
          return;
        }
        props.onToast(t('repo.sshGen.applied'));
        props.onDone();
      })
      .catch((e: Error) => setTestMsg({ ok: false, text: e.message }))
      .finally(() => setBusy(false));
  };

  return (
    <ModalShell
      title={t('repo.sshGen.title')}
      width={560}
      onClose={props.onClose}
      foot={
        result ? (
          <button className="primary" onClick={props.onClose}>
            {t('common.close')}
          </button>
        ) : (
          <>
            <button className="mini" onClick={props.onClose} disabled={busy}>
              {t('common.cancel')}
            </button>
            <button className="primary" onClick={() => generate()} disabled={busy}>
              {busy ? t('repo.sshGen.generating') : t('repo.sshGen.generate')}
            </button>
          </>
        )
      }
    >
      {!result ? (
        <>
          <div className="small dim" style={{ marginBottom: 10 }}>
            {t('repo.sshGen.desc')}
          </div>
          <div className="dim small" style={{ marginBottom: 10 }}>
            {t('repo.sshGen.notApplied')}
          </div>
          <div className="dim small mono" style={{ marginBottom: 10 }}>
            {t('repo.sshGen.pathHint')}
          </div>
          <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={useForTerminal}
              onChange={(e) => setUseForTerminal(e.target.checked)}
            />
            <span className="small">{t('repo.sshGen.terminal')}</span>
          </label>
          {err ? (
            <div className="small" style={{ color: 'var(--err)', marginTop: 10 }}>
              {err}
            </div>
          ) : null}
        </>
      ) : (
        <>
          <div className="small" style={{ color: 'var(--ok)', fontWeight: 600, marginBottom: 8 }}>
            {result.existing ? t('repo.sshGen.existing') : t('repo.sshGen.done')}
          </div>
          <div className="dim small mono" style={{ marginBottom: 12, wordBreak: 'break-all' }}>
            {t('repo.sshGen.savedTo', { path: result.keyPath ?? '' })}
          </div>
          <div className="small" style={{ marginBottom: 4 }}>
            {t('repo.sshGen.publicKeyLabel')}
          </div>
          <textarea
            readOnly
            className="mono"
            rows={3}
            value={result.publicKey ?? ''}
            onFocus={(e) => e.currentTarget.select()}
            style={{ width: '100%', resize: 'vertical', wordBreak: 'break-all' }}
          />
          <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <button className="mini primary" onClick={copyPublicKey}>
              {t('repo.sshGen.copy')}
            </button>
            <button className="mini" disabled={busy || adding} onClick={addToGithub}>
              {adding ? t('repo.sshGen.addingToGithub') : t('repo.sshGen.addToGithub')}
            </button>
            <button className="mini" disabled={busy} onClick={testConnection}>
              {busy ? t('repo.sshGen.testing') : t('repo.sshGen.test')}
            </button>
            <button className="mini" disabled={busy} onClick={() => setConfirming(true)}>
              {t('repo.sshGen.regenerate')}
            </button>
          </div>
          <div className="dim small" style={{ marginTop: 6 }}>
            {ghLogin
              ? t('repo.sshGen.addToGithubTarget', { login: ghLogin })
              : t('repo.sshGen.addToGithubNoToken')}
          </div>
          {addMsg ? (
            <div
              className="small"
              style={{ marginTop: 8, color: addMsg.ok ? 'var(--ok)' : 'var(--err)', wordBreak: 'break-all' }}
            >
              {addMsg.text}
            </div>
          ) : null}
          {confirming ? (
            <div
              style={{
                marginTop: 8,
                border: '1px solid var(--warn)',
                borderRadius: 6,
                padding: '8px 10px',
              }}
            >
              <div className="small" style={{ color: 'var(--warn)' }}>
                {t('repo.sshGen.regenerateWarn')}
              </div>
              <div className="row" style={{ gap: 8, marginTop: 8 }}>
                <button
                  className="mini"
                  style={{ color: 'var(--err)' }}
                  disabled={busy}
                  onClick={() => generate(true)}
                >
                  {t('repo.sshGen.regenerateConfirm')}
                </button>
                <button className="mini" disabled={busy} onClick={() => setConfirming(false)}>
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          ) : null}
          {backedUp ? (
            <div className="dim small" style={{ marginTop: 8, wordBreak: 'break-all' }}>
              {t('repo.sshGen.backedUp', { path: backedUp })}
            </div>
          ) : null}
          {err ? (
            <div className="small" style={{ marginTop: 8, color: 'var(--err)', wordBreak: 'break-all' }}>
              {err}
            </div>
          ) : null}
          <label className="row" style={{ gap: 6, marginTop: 8, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={useForTerminal}
              onChange={(e) => setUseForTerminal(e.target.checked)}
            />
            <span className="small">{t('repo.sshGen.terminal')}</span>
          </label>
          {useForTerminal && (
            <div className="dim small" style={{ marginTop: 4, color: 'var(--warn)' }}>
              {t('repo.sshGen.terminalWarn')}
            </div>
          )}
          {testMsg ? (
            <div
              className="small"
              style={{
                marginTop: 8,
                color: testMsg.ok ? 'var(--ok)' : 'var(--err)',
                wordBreak: 'break-all',
              }}
            >
              {testMsg.ok
                ? t('repo.sshGen.testOk', { msg: testMsg.text })
                : t('repo.sshGen.testFail', { msg: testMsg.text })}
            </div>
          ) : null}
          <div className="dim small" style={{ marginTop: 12 }}>
            {t('repo.sshGen.hint')}
          </div>
        </>
      )}
    </ModalShell>
  );
}
