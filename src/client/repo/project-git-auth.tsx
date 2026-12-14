/** 项目 Git 凭据：为当前项目单独指定推送/拉取账号（令牌），其他项目继续用全局。
 *
 *  只影响应用内发起的 git 操作（项目级优先于全局）；不写仓库 .git/config、不放 URL，
 *  令牌加密保存在本机应用配置。提交作者（user.name/email）是另一套仓库级配置，不在这里改。
 */
import React, { useEffect, useState } from 'react';
import { ModalShell } from '../ui/modal-shell.js';
import { get, post } from '../shared/api.js';
import { t } from '../../shared/i18n/index.js';

export function ProjectGitAuthModal(props: {
  /** 当前项目根（仅用于显示；服务端按当前项目写入） */
  repoRoot: string;
  onClose: () => void;
  onToast: (m: string, err?: boolean) => void;
  onSaved: () => void;
}) {
  const [loading, setLoading] = useState(true);
  /** inherit = 用全局凭据；project = 仅本项目专用 */
  const [mode, setMode] = useState<'inherit' | 'project'>('inherit');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [sshKeyPath, setSshKeyPath] = useState('');
  const [globalUsername, setGlobalUsername] = useState('');
  const [globalHasPassword, setGlobalHasPassword] = useState(false);
  /** 项目已保存过令牌：留空表示保持不变 */
  const [hasPassword, setHasPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    get
      .projectGitAuth()
      .then((r) => {
        setMode(r.own ? 'project' : 'inherit');
        setUsername(r.own ? r.username : r.globalUsername);
        setSshKeyPath(r.sshKeyPath);
        setGlobalUsername(r.globalUsername);
        setGlobalHasPassword(r.globalHasPassword);
        setHasPassword(r.hasPassword);
      })
      .catch((e: Error) => setErr(e.message))
      .finally(() => setLoading(false));
  }, []);

  const save = () => {
    setErr('');
    if (mode === 'project') {
      if (!username.trim()) {
        setErr(t('repo.projAuth.needUser'));
        return;
      }
      if (!password && !hasPassword) {
        setErr(t('repo.projAuth.needToken'));
        return;
      }
    }
    setBusy(true);
    void post
      .projectGitAuthSave({
        mode,
        username: mode === 'project' ? username.trim() : undefined,
        password: mode === 'project' ? password : undefined,
        sshKeyPath: mode === 'project' ? sshKeyPath.trim() : undefined,
      })
      .then((r) => {
        props.onToast(r.message, !r.ok);
        if (r.ok) {
          props.onSaved();
          props.onClose();
        }
      })
      .catch((e: Error) => setErr((e as Error).message))
      .finally(() => setBusy(false));
  };

  return (
    <ModalShell
      title={t('repo.projAuth.title')}
      width={560}
      onClose={props.onClose}
      foot={
        <>
          <button className="mini" onClick={props.onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button className="primary" onClick={save} disabled={busy || loading}>
            {t('repo.projAuth.save')}
          </button>
        </>
      }
    >
      <div className="small dim" style={{ marginBottom: 12 }}>
        {t('repo.projAuth.desc')}
      </div>
      <div className="dim small mono" style={{ marginBottom: 12, wordBreak: 'break-all' }}>
        {props.repoRoot}
      </div>

      {loading ? (
        <div className="dim small">{t('fs.loading')}</div>
      ) : (
        <>
          <label className="row" style={{ gap: 8, cursor: 'pointer', alignItems: 'flex-start' }}>
            <input
              type="radio"
              checked={mode === 'inherit'}
              onChange={() => setMode('inherit')}
              style={{ width: 'auto', marginTop: 3 }}
            />
            <span style={{ flex: 1 }}>
              <span style={{ fontWeight: 600 }}>{t('repo.projAuth.inherit')}</span>
              <div className="dim small" style={{ marginTop: 2 }}>
                {globalUsername
                  ? t('repo.projAuth.inheritUser', { user: globalUsername }) +
                    (globalHasPassword ? '' : ` · ${t('repo.projAuth.inheritNoPassword')}`)
                  : t('repo.projAuth.inheritNone')}
              </div>
            </span>
          </label>

          <label className="row" style={{ gap: 8, cursor: 'pointer', alignItems: 'flex-start', marginTop: 10 }}>
            <input
              type="radio"
              checked={mode === 'project'}
              onChange={() => setMode('project')}
              style={{ width: 'auto', marginTop: 3 }}
            />
            <span style={{ flex: 1 }}>
              <span style={{ fontWeight: 600 }}>{t('repo.projAuth.project')}</span>
              <div className="dim small" style={{ marginTop: 2 }}>
                {t('repo.projAuth.projectHint')}
              </div>
            </span>
          </label>

          {mode === 'project' && (
            <div style={{ marginTop: 12, marginLeft: 24 }}>
              <div className="small" style={{ marginBottom: 4 }}>
                {t('repo.projAuth.username')}
              </div>
              <input type="text" value={username} onChange={(e) => setUsername(e.target.value)} />
              <div className="small" style={{ margin: '10px 0 4px' }}>
                {t('repo.projAuth.token')}
              </div>
              <input
                // Token 明文显示（用户定稿）
                type="text"
                className="mono"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={hasPassword ? t('repo.projAuth.tokenKeep') : ''}
              />
              <div className="small" style={{ margin: '10px 0 4px' }}>
                {t('repo.projAuth.sshKey')}
              </div>
              <input
                type="text"
                value={sshKeyPath}
                onChange={(e) => setSshKeyPath(e.target.value)}
                placeholder={t('repo.projAuth.sshKeyHint')}
                className="mono"
              />
              <div className="dim small" style={{ marginTop: 6 }}>
                {t('repo.projAuth.tip')}
              </div>
            </div>
          )}
        </>
      )}

      {err ? (
        <div className="small" style={{ color: 'var(--err)', marginTop: 10 }}>
          {err}
        </div>
      ) : null}
    </ModalShell>
  );
}
