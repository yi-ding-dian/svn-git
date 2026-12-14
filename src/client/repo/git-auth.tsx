/** 推送认证弹窗（推送与克隆共用）：GitHub 用户名+Token / 服务器用户名+密码 / SSH 提示 */
import React, { useEffect, useState } from 'react';
import { get, post } from '../shared/api.js';
import { isImeComposing } from '../shared/utils.js';
import { ResizableModal } from '../ui/modal-shell.js';
import { HelpNote } from '../ui/ui.js';
import { ResultLine } from '../ui/result-line.js';
import { t } from '../../shared/i18n/index.js';

/** 推送认证弹窗：GitHub 用户名+Token / 服务器用户名+密码 / SSH 提示 */
export function GitPushAuthModal(props: {
  type: 'github' | 'server' | 'ssh';
  username?: string;
  /** 上次推送失败的认证错误（显示在窗口内提示用户检查） */
  error?: string;
  onClose: () => void;
  /** 保存成功（推送场景：已写入全局凭据）或确认使用本次凭据（获取场景：带 saveAs 交给调用方处理） */
  onSaved: (info?: { username: string; password: string; saveAs: 'none' | 'project' | 'global' }) => void;
  onToast: (m: string, err?: boolean) => void;
  /** 用途（默认 'push' 推送）：'get' = 获取仓库（克隆/检出），否则标题/按钮/提示会说错语境。
   *  传语义枚举而非文案：purpose 要拼进多句句子，各语言的语序/说法由语言包决定 */
  purpose?: 'push' | 'get';
  /** 该地址会被全局 insteadOf 改写成 SSH（HTTPS 令牌不生效）：显示警告与一键关闭 */
  sshRewrite?: { insteadOf: string; base: string };
  /** SSH 身份与仓库 owner 不一致（Permission denied to user）：提示切换密钥/加协作者 */
  sshIdentityMismatch?: { repo: string; user: string };
}) {
  const purpose = props.purpose ?? 'push';
  const [username, setUsername] = useState(props.username ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  /** 获取仓库场景：本次凭据克隆成功后的保存方式（默认项目专用，不碰全局） */
  const [saveAs, setSaveAs] = useState<'none' | 'project' | 'global'>('project');

  const isGithub = props.type === 'github';
  const isGet = purpose === 'get';
  // 打开时预填已保存的用户名（token 不回传，需重新输入）
  useEffect(() => {
    if (props.username) return;
    get
      .gitAuth()
      .then((r) => r.username && setUsername(r.username))
      .catch(() => {});
  }, [props.username]);

  const save = () => {
    if (!username.trim() || !password) {
      // 请填写用户名和密码
      props.onToast(t('repo.auth.needUserPass'), true);
      return;
    }
    // 获取仓库：不直接写全局（否则会覆盖已有账号）；把凭据与保存方式交给调用方，
    // 由它在克隆成功后才写入（项目专用/全局/仅本次）。
    if (isGet) {
      props.onSaved({ username: username.trim(), password, saveAs });
      return;
    }
    setBusy(true);
    void post
      .gitAuthSave(username.trim(), password)
      .then((r) => {
        props.onToast(r.message, !r.ok);
        if (r.ok) props.onSaved();
      })
      // 保存失败: {msg}
      .catch((e: Error) => props.onToast(t('repo.auth.saveFailed', { msg: (e as Error).message }), true))
      .finally(() => setBusy(false));
  };

  /** 一键关闭「GitHub 地址自动走 SSH」：关闭后若已填凭据，直接带着重试 */
  const disableRewrite = () => {
    void post
      .gitGithubSshSave(false)
      .then((r) => {
        if (!r.ok) {
          props.onToast(r.message || t('repo.auth.sshRewriteDisableFailed'), true);
          return;
        }
        props.onToast(t('repo.auth.sshRewriteDisabled'));
        if (!username.trim() || !password) {
          props.onClose();
          return;
        }
        if (isGet) {
          // 获取场景：凭据交给调用方随克隆保存（项目专用/全局/仅本次）
          props.onSaved({ username: username.trim(), password, saveAs });
        } else {
          // 推送场景：先存全局凭据，再重试推送
          setBusy(true);
          void post
            .gitAuthSave(username.trim(), password)
            .then((sr) => {
              if (sr.ok) props.onSaved();
              else props.onToast(sr.message, true);
            })
            .catch((e: Error) => props.onToast(t('repo.auth.saveFailed', { msg: e.message }), true))
            .finally(() => setBusy(false));
        }
      })
      .catch((e: Error) => props.onToast(`${t('repo.auth.sshRewriteDisableFailed')}: ${e.message}`, true));
  };

  return (
    <div className="modal-mask">
      <ResizableModal width={460} minWidth={420} onEsc={props.onClose}>
        <h3>
          {isGithub
            // 🔑 GitHub 获取仓库认证 / 🔑 GitHub 推送认证
            ? isGet ? t('repo.auth.titleGetGithub') : t('repo.auth.titlePushGithub')
            : props.type === 'ssh'
              // 🔑 SSH 获取仓库提示 / 🔑 SSH 推送提示
              ? isGet ? t('repo.auth.titleGetSsh') : t('repo.auth.titlePushSsh')
              // 🔑 Git 服务器获取仓库认证 / 🔑 Git 服务器推送认证
              : isGet ? t('repo.auth.titleGetServer') : t('repo.auth.titlePushServer')}
        </h3>
        <div className="body">
          {props.error && (
            <>
              {/* ⚠ 认证失败：{msg}（ResultLine 自带 × 可关闭） */}
              <div style={{ marginBottom: 10 }}>
                <ResultLine msg={t('repo.auth.failed', { msg: props.error })} err />
              </div>
            </>
          )}
          {/* 全局 insteadOf 把 HTTPS 改写成 SSH：此时令牌根本用不上，明确告知并可一键关闭 */}
          {props.sshRewrite && (
            <div
              style={{
                marginBottom: 10,
                padding: '8px 10px',
                border: '1px solid var(--warn)',
                borderRadius: 6,
                background: 'rgba(212,167,50,.12)',
              }}
            >
              <div className="small" style={{ color: 'var(--warn)' }}>
                {t('repo.auth.sshRewriteWarn', {
                  from: props.sshRewrite.insteadOf,
                  to: props.sshRewrite.base,
                })}
              </div>
              <button className="mini" style={{ marginTop: 6 }} onClick={disableRewrite}>
                {t('repo.auth.sshRewriteDisable')}
              </button>
            </div>
          )}
          {/* SSH 身份与仓库 owner 不一致：直接说清是谁被拒绝，避免误以为是 token/网络 */}
          {props.sshIdentityMismatch && (
            <div
              style={{
                marginBottom: 10,
                padding: '8px 10px',
                border: '1px solid var(--warn)',
                borderRadius: 6,
                background: 'rgba(212,167,50,.12)',
              }}
            >
              <div className="small" style={{ color: 'var(--warn)' }}>
                {t('repo.auth.sshIdentityMismatch', {
                  user: props.sshIdentityMismatch.user,
                  repo: props.sshIdentityMismatch.repo,
                })}
              </div>
            </div>
          )}
          {props.type === 'ssh' ? (
            <HelpNote>
              {/* 三段命令（ssh-keygen / ssh-add / ssh -T）是真实命令，不翻；文本按段取，保住 mono 样式 */}
              {/* 当前远程地址使用 / (git@…)。请确认本机已配置 SSH 密钥并已加入 ssh-agent（ */}
              {t('repo.auth.ssh1')} <b>SSH</b>{t('repo.auth.ssh2')}
              {/*  生成、 */}
              <span className="mono">ssh-keygen -t ed25519</span>{t('repo.auth.ssh3')}
              {/*  加入、 */}
              <span className="mono">ssh-add</span>{t('repo.auth.ssh4')}
              {/*  验证）。 */}
              <span className="mono">ssh -T git@github.com</span>{t('repo.auth.ssh5')}
              {/*  如需使用用户名密码获取仓库，请改用  /  如需使用用户名密码推送，请改用  /  地址（可在「Git 信息」中修改远程地址）。 */}
              {isGet ? t('repo.auth.ssh6Get') : t('repo.auth.ssh6Push')}<b>HTTPS</b>{t('repo.auth.ssh7')}
            </HelpNote>
          ) : (
            <>
              <div className="form-row">
                {/* GitHub 用户名 / 用户名 */}
                <label>{isGithub ? t('repo.auth.githubUser') : t('repo.auth.user')}</label>
                {/* your-github-username / 服务器用户名 */}
                <input type="text" placeholder={isGithub ? t('repo.auth.githubUserPlaceholder') : t('repo.auth.serverUserPlaceholder')} value={username} onChange={(e) => setUsername(e.target.value)} />
              </div>
              <div className="form-row">
                {/* Personal Access Token / 密码 / Token */}
                <label>{isGithub ? t('repo.auth.patLabel') : t('repo.auth.passLabel')}</label>
                <input
                  // GitHub Token 明文显示（用户定稿：方便核对粘贴）；服务器密码仍用圆点
                  type={isGithub ? 'text' : 'password'}
                  // ghp_xxx（Settings → Developer settings → Tokens） / 密码或访问令牌
                  placeholder={isGithub ? t('repo.auth.patPlaceholder') : t('repo.auth.passPlaceholder')}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposing(e)) return;
                    if (e.key === 'Enter') save();
                  }}
                />
              </div>
              {isGithub && (
                <div className="dim small">
                  {/* 在 GitHub 的 Settings → Developer settings → Personal access tokens 生成，勾选  /  权限即可获取仓库。 /  权限即可推送。 */}
                  {t('repo.auth.patHint1')}<b>repo</b>{isGet ? t('repo.auth.patHint2Get') : t('repo.auth.patHint2Push')}
                </div>
              )}
              {/* 获取仓库：克隆成功后的保存方式（不再默认覆盖全局） */}
              {isGet && (
                <div style={{ marginTop: 10 }}>
                  <div className="small" style={{ marginBottom: 4 }}>
                    {t('repo.get.saveAsLabel')}
                  </div>
                  {(
                    [
                      ['project', t('repo.get.saveAsProject')],
                      ['none', t('repo.get.saveAsNone')],
                      ['global', t('repo.get.saveAsGlobal')],
                    ] as const
                  ).map(([value, label]) => (
                    <label key={value} className="row" style={{ gap: 6, cursor: 'pointer' }}>
                      <input
                        type="radio"
                        checked={saveAs === value}
                        onChange={() => setSaveAs(value)}
                        style={{ width: 'auto' }}
                      />
                      <span className="small">{label}</span>
                    </label>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
        <div className="foot">
          {/* 取消 */}
          <button onClick={props.onClose}>{t('common.cancel')}</button>
          {props.type !== 'ssh' && (
            <button className="primary" disabled={busy} onClick={save}>
              {/* 保存中… / 继续获取 / 保存并推送 */}
              {busy ? t('repo.saving') : isGet ? t('repo.auth.continueGet') : t('repo.auth.saveAndPush')}
            </button>
          )}
        </div>
      </ResizableModal>
    </div>
  );
}
