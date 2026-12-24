/** 共享配置弹窗：访问范围（本机/局域网/自定义 IP）、人数上限、访问地址、保存并重启。 */
import React, { useEffect, useState } from 'react';
import { get, post } from '../shared/api.js';
import { ModalShell } from '../ui/modal-shell.js';
import { IconShare } from '../ui/icons.js';
import { t } from '../../shared/i18n/index.js';
import { DEFAULT_SHARE, type ShareMode, type ShareSettings } from '../../shared/share.js';

const MODES: {
  key: ShareMode;
  labelKey: 'share.modeLocal' | 'share.modeLan' | 'share.modeCustom' | 'share.modePassword';
  descKey: 'share.modeLocalDesc' | 'share.modeLanDesc' | 'share.modeCustomDesc' | 'share.modePasswordDesc';
}[] = [
  { key: 'local', labelKey: 'share.modeLocal', descKey: 'share.modeLocalDesc' },
  { key: 'lan', labelKey: 'share.modeLan', descKey: 'share.modeLanDesc' },
  { key: 'custom', labelKey: 'share.modeCustom', descKey: 'share.modeCustomDesc' },
  { key: 'password', labelKey: 'share.modePassword', descKey: 'share.modePasswordDesc' },
];

const ACCESS_OPTS = [
  { v: true, labelKey: 'share.modeReadOnly', descKey: 'share.modeReadOnlyDesc' },
  { v: false, labelKey: 'share.modeReadWrite', descKey: 'share.modeReadWriteDesc' },
] as const;

export function ShareDialog(props: { onClose: () => void }) {
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState<ShareSettings | null>(null);
  const [mode, setMode] = useState<ShareMode>('local');
  const [allowText, setAllowText] = useState('');
  const [maxViewers, setMaxViewers] = useState(DEFAULT_SHARE.maxViewers);
  const [readOnly, setReadOnly] = useState(true);
  /** 允许远程执行终端命令（高风险；仅可写模式可开） */
  const [allowRemoteTerminal, setAllowRemoteTerminal] = useState(false);
  /** 访问密码：已设置状态（来自服务端 hasPassword）；输入新密码可设置/修改，勾选可清除 */
  const [hasPassword, setHasPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [clearPassword, setClearPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    get
      .share()
      .then((s) => {
        if (!alive) return;
        setSettings(s);
        setMode(s.config.mode);
        setAllowText(s.config.allow.join('\n'));
        setMaxViewers(s.config.maxViewers);
        setReadOnly(s.config.readOnly);
        setAllowRemoteTerminal(s.config.allowRemoteTerminal);
        setHasPassword(Boolean(s.hasPassword));
        setPassword('');
        setClearPassword(false);
        setLoading(false);
      })
      .catch((e: Error) => {
        if (!alive) return;
        setErr(e.message);
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const save = async () => {
    setBusy(true);
    setErr('');
    setNotice('');
    const allow = allowText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const willHavePassword = clearPassword ? false : Boolean(password) || hasPassword;
    if (mode === 'password' && !willHavePassword) {
      setErr(t('share.passwordRequired'));
      setBusy(false);
      return;
    }
    // password：不传=保持不变；''=清除；非空=设置/修改
    const passwordChange = clearPassword ? '' : password ? password : undefined;
    try {
      await post.shareSave({ mode, allow, maxViewers, readOnly, allowRemoteTerminal, password: passwordChange });
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
      return;
    }
    setNotice(t('share.restarting'));
    // 重启会切断当前连接：请求失败属于预期
    post.shareRestart().catch(() => {});
    // 轮询服务恢复，恢复后自动刷新页面（本机重新打开；远程同事刷新即可）
    const started = Date.now();
    const timer = window.setInterval(async () => {
      try {
        await get.info();
        window.clearInterval(timer);
        window.location.reload();
      } catch {
        if (Date.now() - started > 20_000) {
          window.clearInterval(timer);
          setErr(t('share.restartFailed'));
          setBusy(false);
        }
      }
    }, 800);
  };

  return (
    <ModalShell
      title={t('share.title')}
      icon={<IconShare size={16} />}
      width={620}
      onClose={props.onClose}
      closeIcon
      foot={
        <>
          <button onClick={props.onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button className="primary" onClick={() => void save()} disabled={busy || loading}>
            {busy ? t('share.restarting') : t('share.saveAndRestart')}
          </button>
        </>
      }
    >
      {loading ? (
        <div className="dim">…</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="small" style={{ fontWeight: 600 }}>{t('share.mode')}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {MODES.map((m) => (
              <label
                key={m.key}
                className="row"
                style={{
                  gap: 8,
                  alignItems: 'flex-start',
                  cursor: 'pointer',
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: `1px solid ${mode === m.key ? 'var(--accent)' : 'var(--border)'}`,
                  background: mode === m.key ? 'var(--panel2)' : undefined,
                }}
              >
                <input type="radio" checked={mode === m.key} onChange={() => setMode(m.key)} style={{ marginTop: 2 }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'block', fontWeight: 600 }}>{t(m.labelKey)}</span>
                  <span className="dim small">{t(m.descKey)}</span>
                </span>
              </label>
            ))}
          </div>

          {mode === 'custom' && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="small" style={{ fontWeight: 600 }}>{t('share.allowLabel')}</span>
              <textarea
                className="mono"
                rows={4}
                value={allowText}
                placeholder={t('share.allowPlaceholder')}
                onChange={(e) => setAllowText(e.target.value)}
                style={{ width: '100%', resize: 'vertical' }}
              />
            </label>
          )}

          {/* 访问密码：设置后远程必须先输入密码（本机免密）；强度只提示不强制 */}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span className="small" style={{ fontWeight: 600 }}>
              {t('share.passwordTitle')}{' '}
              <span className="dim" style={{ fontWeight: 400 }}>
                {hasPassword ? `· ${t('share.passwordSet')}` : `· ${t('share.passwordUnset')}`}
              </span>
            </span>
            <input
              type="password"
              autoComplete="new-password"
              value={password}
              disabled={clearPassword}
              placeholder={hasPassword ? t('share.passwordPlaceholderSet') : t('share.passwordPlaceholderNew')}
              onChange={(e) => setPassword(e.target.value)}
              style={{ width: '100%' }}
            />
            {hasPassword && (
              <label className="row small" style={{ gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={clearPassword}
                  onChange={(e) => {
                    setClearPassword(e.target.checked);
                    if (e.target.checked) setPassword('');
                  }}
                />
                {t('share.passwordClear')}
              </label>
            )}
            <span className="dim small" style={{ lineHeight: 1.6 }}>{t('share.passwordHint')}</span>
          </label>

          <div className="small" style={{ fontWeight: 600 }}>{t('share.accessMode')}</div>
          <div style={{ display: 'flex', gap: 8 }}>
            {ACCESS_OPTS.map((opt) => (
              <label
                key={String(opt.v)}
                className="row"
                style={{
                  flex: 1,
                  gap: 8,
                  alignItems: 'flex-start',
                  cursor: 'pointer',
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: `1px solid ${readOnly === opt.v ? 'var(--accent)' : 'var(--border)'}`,
                  background: readOnly === opt.v ? 'var(--panel2)' : undefined,
                }}
              >
                <input type="radio" checked={readOnly === opt.v} onChange={() => setReadOnly(opt.v)} style={{ marginTop: 2 }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'block', fontWeight: 600 }}>{t(opt.labelKey)}</span>
                  <span className="dim small">{t(opt.descKey)}</span>
                </span>
              </label>
            ))}
          </div>

          <label className="row" style={{ gap: 10 }}>
            <span className="small" style={{ fontWeight: 600 }}>{t('share.maxViewers')}</span>
            <input
              type="number"
              min={0}
              max={100}
              value={maxViewers}
              onChange={(e) => setMaxViewers(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
              style={{ width: 90 }}
            />
            <span className="dim small" style={{ flex: 1, minWidth: 0 }}>{t('share.maxViewersHint')}</span>
          </label>

          <div
            className="small"
            style={{
              color: readOnly ? 'var(--dim)' : 'var(--err)',
              background: 'var(--panel2)',
              border: '1px solid var(--border)',
              borderRadius: 8,
              padding: '8px 10px',
            }}
          >
            {readOnly ? t('share.readOnlyNote') : t('share.readWriteWarn')}
          </div>

          {/* 远程终端：高风险开关（终端是不带护栏的任意命令）；只读模式下不可开 */}
          <label className="row" style={{ gap: 10, opacity: readOnly ? 0.55 : 1 }}>
            <input
              type="checkbox"
              checked={allowRemoteTerminal}
              disabled={readOnly}
              onChange={(e) => setAllowRemoteTerminal(e.target.checked)}
            />
            <span style={{ flex: 1, minWidth: 0 }}>
              <span className="small" style={{ fontWeight: 600 }}>{t('share.allowRemoteTerminal')}</span>
              <span className="dim small" style={{ display: 'block' }}>{t('share.allowRemoteTerminalHint')}</span>
            </span>
          </label>
          {!readOnly && allowRemoteTerminal && (
            <div className="small" style={{ color: 'var(--err)' }}>
              {t('share.allowRemoteTerminalWarn')}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="small" style={{ fontWeight: 600 }}>{t('share.addresses')}</span>
            {settings && settings.addresses.length > 0 ? (
              settings.addresses.map((a) => (
                <span key={a} className="mono small" style={{ userSelect: 'all' }}>{a}</span>
              ))
            ) : (
              <span className="dim small">{t('share.noAddress')}</span>
            )}
            {settings && (
              <span className="dim small">{t('share.addressesHint', { port: settings.port })}</span>
            )}
          </div>

          {notice && <div className="small" style={{ color: 'var(--accent)' }}>{notice}</div>}
          {err && <div className="error small">{err}</div>}
        </div>
      )}
    </ModalShell>
  );
}
