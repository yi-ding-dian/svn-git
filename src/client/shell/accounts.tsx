/** 账户配置（应用级，无项目也能打开）：
 *  - Git/GitHub：全局用户名 + Token（复用 TokenForm）
 *  - SSH 密钥：私钥路径、生成密钥、测试连接
 *  - SVN：用户名 / 密码（留空保持）/ 信任自签名证书
 *
 *  只维护全局凭据；项目级覆盖（项目 Git 凭据 / 仓库级 SSH 私钥）仍在各自入口。
 */
import React, { useEffect, useState } from 'react';
import { ModalShell } from '../ui/modal-shell.js';
import { FormRow } from '../ui/ui.js';
import { TokenForm } from '../ui/token-form.js';
import { GitHubAvatar } from '../ui/github-avatar.js';
import { SshKeyGenModal } from '../ui/ssh-key-gen.js';
import { get, post } from '../shared/api.js';
import { t } from '../../shared/i18n/index.js';

export function AccountsModal(props: {
  onClose: () => void;
  onToast: (m: string, err?: boolean) => void;
}) {
  // ---- SVN ----
  const [svnUser, setSvnUser] = useState('');
  const [svnPass, setSvnPass] = useState('');
  const [svnTrust, setSvnTrust] = useState(false);
  const [svnHasPass, setSvnHasPass] = useState(false);
  const [svnBusy, setSvnBusy] = useState(false);

  // ---- SSH ----
  const [sshKey, setSshKey] = useState('');
  const [sshTerminal, setSshTerminal] = useState(false);
  const [sshBusy, setSshBusy] = useState(false);
  const [sshTest, setSshTest] = useState<{ ok: boolean; msg: string } | null>(null);
  const [sshGenOpen, setSshGenOpen] = useState(false);
  /** github.com 当前 SSH 身份（ssh -T 检测）：身份与仓库 owner 不一致是推送失败最常见原因 */
  const [sshIdentity, setSshIdentity] = useState<{ checking: boolean; ok: boolean; user: string } | null>(null);

  const loadIdentity = () => {
    setSshIdentity({ checking: true, ok: false, user: '' });
    void get
      .sshIdentity()
      .then((r) => setSshIdentity({ checking: false, ok: r.ok, user: r.user }))
      .catch(() => setSshIdentity({ checking: false, ok: false, user: '' }));
  };

  /** 当前全局 GitHub 账号（头像 + 登录名）：没配 Token 或查询失败为 null，不显示 */
  const [githubUser, setGithubUser] = useState<{ login: string; avatarUrl: string } | null>(null);
  const loadGithubUser = () => {
    void get
      .githubUser()
      .then((r) => setGithubUser(r.ok ? { login: r.login ?? '', avatarUrl: r.avatarUrl ?? '' } : null))
      .catch(() => setGithubUser(null));
  };

  const loadSvn = () => {
    void get
      .config()
      .then((r) => {
        setSvnUser(r.username);
        setSvnTrust(r.trustServerCert);
        setSvnHasPass(Boolean(r.hasPassword));
      })
      .catch(() => {});
  };
  const loadSsh = () => {
    void get
      .gitSshKey()
      .then((r) => {
        setSshKey(r.path);
        setSshTerminal(r.useForTerminal);
      })
      .catch(() => {});
  };
  useEffect(() => {
    loadSvn();
    loadSsh();
    loadIdentity();
    loadGithubUser();
  }, []);

  const saveSvn = () => {
    setSvnBusy(true);
    void post
      .config({
        username: svnUser.trim(),
        password: svnPass,
        trustServerCert: svnTrust,
        // 留空且本机已有密码：保持原密码（退出登录走别的入口，不受影响）
        keepPassword: !svnPass && svnHasPass,
      })
      .then(() => {
        props.onToast(t('shell.accounts.svnSaved'));
        setSvnPass('');
        loadSvn();
      })
      .catch((e: Error) => props.onToast((e as Error).message, true))
      .finally(() => setSvnBusy(false));
  };

  const saveSsh = () => {
    setSshBusy(true);
    void post
      .gitSshKeySave(sshKey.trim(), sshTerminal)
      .then((r) => {
        props.onToast(r.message, !r.ok);
        if (r.ok) loadSsh();
      })
      .catch((e: Error) => props.onToast((e as Error).message, true))
      .finally(() => setSshBusy(false));
  };

  const testSsh = () => {
    setSshBusy(true);
    setSshTest(null);
    void post
      .sshTest()
      .then((r) => setSshTest({ ok: r.ok, msg: r.message }))
      .catch((e: Error) => setSshTest({ ok: false, msg: (e as Error).message }))
      .finally(() => setSshBusy(false));
  };

  return (
    <ModalShell
      title={t('shell.accounts.title')}
      width={600}
      onClose={props.onClose}
      foot={
        <button className="primary" onClick={props.onClose}>
          {t('common.close')}
        </button>
      }
    >
      {/* Git / GitHub */}
      <h4 style={{ margin: '0 0 6px' }}>{t('shell.accounts.gitSection')}</h4>
      {githubUser ? (
        <div className="row" style={{ gap: 6, alignItems: 'center', marginBottom: 8 }}>
          <GitHubAvatar url={githubUser.avatarUrl} size={22} title={githubUser.login} />
          <span className="small">{t('shell.accounts.githubAccount', { login: githubUser.login })}</span>
        </div>
      ) : null}
      <FormRow label={t('ops.gitInfo.authLabel')}>
        <TokenForm onToast={props.onToast} onSaved={loadGithubUser} />
      </FormRow>
      <div className="dim small" style={{ marginBottom: 14 }}>
        {t('shell.accounts.gitHint')}
      </div>

      {/* SSH */}
      <h4 style={{ margin: '0 0 6px' }}>{t('shell.accounts.sshSection')}</h4>
      <FormRow label={t('shell.accounts.sshPath')}>
        <div className="row" style={{ gap: 8 }}>
          <input
            type="text"
            className="mono"
            placeholder={t('ops.gitInfo.sshKeyPlaceholder')}
            value={sshKey}
            onChange={(e) => setSshKey(e.target.value)}
            style={{ flex: 1 }}
          />
          <button className="mini primary" disabled={sshBusy} onClick={saveSsh}>
            {t('common.save')}
          </button>
        </div>
      </FormRow>
      <div className="row" style={{ gap: 8, marginTop: 8 }}>
        <button className="mini" onClick={() => setSshGenOpen(true)}>
          {t('repo.sshGen.open')}
        </button>
        <button className="mini" disabled={sshBusy} onClick={testSsh}>
          {t('shell.accounts.sshTest')}
        </button>
      </div>
      <label className="row" style={{ gap: 6, marginTop: 8, cursor: 'pointer' }}>
        <input type="checkbox" checked={sshTerminal} onChange={(e) => setSshTerminal(e.target.checked)} />
        <span className="small">{t('ops.gitInfo.sshTerminal')}</span>
      </label>
      {sshTerminal && (
        <div className="dim small" style={{ marginTop: 4, color: 'var(--warn)' }}>
          {t('repo.sshGen.terminalWarn')}
        </div>
      )}
      <div className="dim small" style={{ marginTop: 6 }}>
        {!sshIdentity || sshIdentity.checking
          ? t('shell.accounts.sshChecking')
          : sshIdentity.ok
            ? t('shell.accounts.sshIdentity', { user: sshIdentity.user })
            : t('shell.accounts.sshNoIdentity')}
      </div>
      {sshTest ? (
        <div
          className="small"
          style={{ color: sshTest.ok ? 'var(--ok)' : 'var(--err)', marginTop: 6, wordBreak: 'break-all' }}
        >
          {sshTest.ok
            ? t('shell.accounts.sshTestOk', { msg: sshTest.msg })
            : t('shell.accounts.sshTestFail', { msg: sshTest.msg })}
        </div>
      ) : null}

      {/* SVN */}
      <h4 style={{ margin: '16px 0 6px' }}>{t('shell.accounts.svnSection')}</h4>
      <FormRow label={t('shell.accounts.svnUser')}>
        <input type="text" value={svnUser} onChange={(e) => setSvnUser(e.target.value)} />
      </FormRow>
      <FormRow label={t('shell.accounts.svnPassword')}>
        <input
          type="password"
          value={svnPass}
          onChange={(e) => setSvnPass(e.target.value)}
          placeholder={svnHasPass ? t('shell.accounts.svnPasswordKeep') : ''}
        />
      </FormRow>
      <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
        <input type="checkbox" checked={svnTrust} onChange={(e) => setSvnTrust(e.target.checked)} />
        <span className="small">{t('shell.accounts.svnTrust')}</span>
      </label>
      <div className="row" style={{ marginTop: 10, justifyContent: 'flex-end' }}>
        <button className="mini primary" disabled={svnBusy} onClick={saveSvn}>
          {t('shell.accounts.saveSvn')}
        </button>
      </div>

      {sshGenOpen && (
        <SshKeyGenModal
          terminalDefault={sshTerminal}
          onClose={() => setSshGenOpen(false)}
          onToast={props.onToast}
          onDone={loadSsh}
        />
      )}
    </ModalShell>
  );
}
