/** 导出迁移文件（.svnmig）：选择 Git 项目 + 凭据/偏好范围，设置口令后加密下载。
 *
 *  项目列表只列 **Git** 项目：导入后靠 GitHub 克隆恢复，SVN / 文件夹项目不在迁移范围内。
 *  默认勾选当前打开的项目；凭据与界面偏好默认勾选。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { ModalShell } from '../ui/modal-shell.js';
import { get, post } from '../shared/api.js';
import { t } from '../../shared/i18n/index.js';
import { encryptMigratePayload } from '../shared/migrate-crypto.js';
import { collectMigratePrefs } from '../shared/migrate-prefs.js';
import type { MigratePayload } from '../../shared/migrate.js';

/** GitHub HTTPS 地址转 SSH：https://github.com/owner/repo(.git) → git@github.com:owner/repo.git */
function toSshUrl(u?: string): string | undefined {
  if (!u) return u;
  const m = /^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(u.trim());
  return m ? `git@github.com:${m[1]}/${m[2]}.git` : u;
}

/** 文件名时间戳：20261211-1745 */
function stamp(): string {  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

export function MigrateExportDialog(props: {
  /** 当前打开的项目根：默认勾选它（不在最近项目里时不预选） */
  currentRoot?: string | null;
  appVersion?: string;
  onClose: () => void;
  onToast: (m: string, err?: boolean) => void;
}) {
  const [items, setItems] = useState<{ path: string; lastOpened: number; fav?: boolean; remark?: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [includeCred, setIncludeCred] = useState(true);
  const [includePrefs, setIncludePrefs] = useState(true);
  /** GitHub 项目地址改用 SSH 形式（默认关，记住选择） */
  const [useSsh, setUseSsh] = useState<boolean>(() => {
    try {
      return localStorage.getItem('svngit-migrate-ssh-urls') === '1';
    } catch {
      return false;
    }
  });
  const setUseSshPersist = (v: boolean) => {
    setUseSsh(v);
    try {
      localStorage.setItem('svngit-migrate-ssh-urls', v ? '1' : '0');
    } catch {
      /* 隐私模式：本次会话生效即可 */
    }
  };
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    let cancelled = false;
    get
      .history()
      .then((r) => {
        if (cancelled) return;
        // 只迁移 Git 项目（迁移后靠克隆恢复；SVN/文件夹不在此范围）
        const gits = (r.items ?? []).filter((h) => h.type === 'git');
        setItems(gits.map((h) => ({ path: h.path, lastOpened: h.lastOpened, fav: h.fav, remark: h.remark })));
        const cur = props.currentRoot;
        if (cur && gits.some((h) => h.path === cur)) setSelected(new Set([cur]));
      })
      .catch((e: Error) => setErr(e.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [props.currentRoot]);

  const allSelected = items.length > 0 && items.every((it) => selected.has(it.path));
  const toggle = (p: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };
  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(items.map((it) => it.path)));
  };

  const canSubmit = useMemo(
    () => !busy && (selected.size > 0 || includeCred || includePrefs),
    [busy, selected.size, includeCred, includePrefs],
  );

  const doExport = async () => {
    setErr('');
    if (pw.length < 6) {
      setErr(t('migrate.errPasswordShort'));
      return;
    }
    if (pw !== pw2) {
      setErr(t('migrate.errPasswordMismatch'));
      return;
    }
    setBusy(true);
    try {
      const r = await post.exportData([...selected]);
      const payload: MigratePayload = {
        exportedAt: new Date().toISOString(),
        appVersion: props.appVersion,
        credentials: includeCred ? r.credentials : {},
        // GitHub HTTPS 地址可按选项改成 SSH（git@github.com:owner/repo.git），新电脑有 key 时更稳
        projects: r.projects.map((p) => ({ ...p, url: useSsh ? toSshUrl(p.url) : p.url })),
        prefs: includePrefs ? collectMigratePrefs() : {},
      };
      const file = await encryptMigratePayload(payload, pw, props.appVersion);
      const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `svngit-migrate-${stamp()}.svnmig`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      props.onToast(t('migrate.exportDone'));
      props.onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      title={t('migrate.exportTitle')}
      width={620}
      onClose={props.onClose}
      foot={
        <>
          <button className="mini" onClick={props.onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button className="primary" onClick={() => void doExport()} disabled={!canSubmit}>
            {busy ? t('migrate.exporting') : t('migrate.exportBtn')}
          </button>
        </>
      }
    >
      <div className="small dim" style={{ marginBottom: 12 }}>
        {t('migrate.exportDesc')}
      </div>

      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <b className="small">{t('migrate.projectsTitle')}</b>
        <button className="mini" onClick={toggleAll} disabled={loading || items.length === 0}>
          {allSelected ? t('migrate.selectNone') : t('migrate.selectAll')}
        </button>
      </div>
      <div
        style={{
          border: '1px solid var(--border)',
          borderRadius: 6,
          maxHeight: 230,
          overflowY: 'auto',
          padding: '4px 0',
        }}
      >
        {loading ? (
          <div className="dim small" style={{ padding: '10px 12px' }}>
            {t('fs.loading')}
          </div>
        ) : items.length === 0 ? (
          <div className="dim small" style={{ padding: '10px 12px' }}>
            {t('migrate.projectsEmpty')}
          </div>
        ) : (
          items.map((it) => {
            const checked = selected.has(it.path);
            const isCurrent = props.currentRoot === it.path;
            return (
              <label
                key={it.path}
                className="row"
                style={{ gap: 8, padding: '6px 10px', cursor: 'pointer', alignItems: 'flex-start' }}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggle(it.path)}
                  style={{ width: 'auto', marginTop: 2 }}
                />
                <span style={{ minWidth: 0, flex: 1 }}>
                  <span className="small" style={{ fontWeight: 600 }}>
                    {it.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop()}
                  </span>
                  {it.fav ? <span style={{ color: 'var(--accent)', marginLeft: 6 }}>★</span> : null}
                  {isCurrent ? (
                    <span className="dim small" style={{ marginLeft: 6 }}>
                      {t('migrate.currentProject')}
                    </span>
                  ) : null}
                  {it.remark ? (
                    <span className="dim small" style={{ marginLeft: 6 }}>
                      {it.remark}
                    </span>
                  ) : null}
                  <div className="dim small mono" style={{ marginTop: 2, wordBreak: 'break-all' }}>
                    {it.path}
                  </div>
                </span>
              </label>
            );
          })
        )}
      </div>

      <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={includeCred}
            onChange={(e) => setIncludeCred(e.target.checked)}
            style={{ width: 'auto' }}
          />
          <span className="small">{t('migrate.includeCredentials')}</span>
        </label>
        <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={includePrefs}
            onChange={(e) => setIncludePrefs(e.target.checked)}
            style={{ width: 'auto' }}
          />
          <span className="small">{t('migrate.includePrefs')}</span>
        </label>
        <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={useSsh}
            onChange={(e) => setUseSshPersist(e.target.checked)}
            style={{ width: 'auto' }}
          />
          <span className="small">{t('migrate.useSsh')}</span>
        </label>
        <div className="dim small" style={{ marginLeft: 22 }}>
          {t('migrate.useSshHint')}
        </div>
      </div>

      <div style={{ marginTop: 14 }}>
        <div className="small" style={{ marginBottom: 4 }}>
          {t('migrate.password')}
        </div>
        <input
          type="password"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          placeholder={t('migrate.passwordHint')}
          autoFocus
        />
        <input
          type="password"
          value={pw2}
          onChange={(e) => setPw2(e.target.value)}
          placeholder={t('migrate.passwordConfirm')}
          style={{ marginTop: 8 }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && canSubmit) void doExport();
          }}
        />
        <div className="dim small" style={{ marginTop: 4 }}>
          {t('migrate.passwordHint')}
        </div>
      </div>

      {err ? (
        <div className="small" style={{ color: 'var(--err)', marginTop: 8 }}>
          {err}
        </div>
      ) : null}
    </ModalShell>
  );
}
