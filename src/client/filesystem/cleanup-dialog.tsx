/** 清理助手弹窗：大文件 / 重复文件扫描（后台任务 + 进度 + 可取消）。
 *  - 范围：整个项目 / 当前目录；可配置排除目录
 *  - 结果：汇总条、大文件阈值筛选与排序、重复文件组（默认勾选其余副本）
 *  - 操作：定位到所在目录；勾选的未版本化/忽略项可批量移到回收站（版本化项禁用并提示） */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../shared/i18n/index.js';
import { get, post } from '../shared/api.js';
import { formatFileSize } from '../shared/format-size.js';
import { ResizableModal } from '../ui/modal-shell.js';

interface ScanFile {
  rel: string;
  size: number;
  mtime: number;
}
interface ScanGroup {
  size: number;
  hash: string;
  files: ScanFile[];
}
interface ScanResult {
  mode?: 'large' | 'duplicate';
  truncated?: boolean;
  scanned?: number;
  totalBytes?: number;
  files?: ScanFile[];
  groups?: ScanGroup[];
}

const EXCLUDE_OPTS = ['node_modules', 'dist', 'build', 'target', '__pycache__'];
export function CleanupDialog(props: {
  dir: string;
  repoType: 'svn' | 'git' | 'dir';
  onClose: () => void;
  /** 定位到文件所在目录并选中 */
  onLocate: (rel: string) => void;
  /** 批量移到回收站（由父级走统一确认弹窗） */
  onDelete: (paths: string[]) => void;
}) {
  const { dir, repoType, onClose, onLocate, onDelete } = props;
  const [scope, setScope] = useState<'project' | 'dir'>('project');
  const [exclude, setExclude] = useState<Set<string>>(() => new Set(EXCLUDE_OPTS));
  const [mode, setMode] = useState<'large' | 'duplicate'>('large');
  const [running, setRunning] = useState(false);
  const [canceled, setCanceled] = useState(false);
  const [progress, setProgress] = useState<{ phase: string; scanned: number; hashed: number; candidates: number } | null>(null);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [err, setErr] = useState('');
  /** 大文件最小大小筛选（MB；空/0 = 全部；默认只显示 ≥100MB） */
  const [minSizeMB, setMinSizeMB] = useState('100');
  const [sortBy, setSortBy] = useState<'size' | 'mtime'>('size');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** 版本库状态码：rel → code（判断哪些文件可移到回收站） */
  const [statusMap, setStatusMap] = useState<Map<string, string> | null>(null);
  /** 整个未跟踪目录（git status 会把未跟踪目录折叠成一条 `?? dir/`；其下文件也属未版本化、可删） */
  const [untrackedDirs, setUntrackedDirs] = useState<string[]>([]);
  const seqRef = useRef(0);
  const taskIdRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void get
      .status()
      .then((r) => {
        if (cancelled) return;
        const m = new Map<string, string>();
        const dirs: string[] = [];
        for (const it of r.items) {
          m.set(it.path, it.code);
          if (it.code === '?' && (it.isDir || it.path.endsWith('/'))) dirs.push(it.path.replace(/\/+$/, ''));
        }
        setStatusMap(m);
        setUntrackedDirs(dirs);
      })
      .catch(() => {
        if (!cancelled) setStatusMap(new Map());
      });
    return () => {
      cancelled = true;
    };
  }, [dir]);

  useEffect(
    () => () => {
      seqRef.current += 1;
      const id = taskIdRef.current;
      taskIdRef.current = null;
      if (id) void post.cleanupScanCancel(id).catch(() => {});
    },
    [],
  );

  const excludeKey = useMemo(() => [...exclude].sort().join(','), [exclude]);

  const startScan = async (): Promise<void> => {
    const seq = ++seqRef.current;
    const prevId = taskIdRef.current;
    taskIdRef.current = null;
    if (prevId) void post.cleanupScanCancel(prevId).catch(() => {});
    setRunning(true);
    setCanceled(false);
    setErr('');
    setResult(null);
    setSelected(new Set());
    setProgress({ phase: 'walk', scanned: 0, hashed: 0, candidates: 0 });
    try {
      const res = await post.cleanupScanStart({ scope, dir, mode, exclude: [...exclude] });
      if (seq !== seqRef.current) {
        if (res.id) void post.cleanupScanCancel(res.id).catch(() => {});
        return;
      }
      if (!res.ok || !res.id) throw new Error(res.error ?? '');
      const id = res.id;
      taskIdRef.current = id;
      const poll = async (): Promise<void> => {
        if (seq !== seqRef.current) return;
        const s = await post.cleanupScanStatus(id);
        if (seq !== seqRef.current) return;
        if (s.state === 'running') {
          setProgress({
            phase: s.phase ?? 'walk',
            scanned: s.scanned ?? 0,
            hashed: s.hashed ?? 0,
            candidates: s.candidates ?? 0,
          });
          window.setTimeout(() => void poll(), 300);
          return;
        }
        taskIdRef.current = null;
        if (s.state === 'done') {
          const r = s.result ?? {};
          setResult(r);
          if (r.mode === 'duplicate' && r.groups) {
            // 默认保留每组第一个，勾选其余副本
            const pre = new Set<string>();
            for (const g of r.groups) for (const f of g.files.slice(1)) pre.add(f.rel);
            setSelected(pre);
          }
          setRunning(false);
          setProgress(null);
          return;
        }
        if (s.state === 'canceled') {
          setCanceled(true);
          setRunning(false);
          setProgress(null);
          return;
        }
        throw new Error(s.error ?? '');
      };
      await poll();
    } catch (e) {
      if (seq !== seqRef.current) return;
      taskIdRef.current = null;
      setErr((e as Error).message);
      setRunning(false);
      setProgress(null);
    }
  };

  useEffect(() => {
    void startScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅范围/模式/排除目录变化时重扫
  }, [scope, mode, excludeKey, dir]);

  const cancelScan = (): void => {
    seqRef.current += 1;
    const id = taskIdRef.current;
    taskIdRef.current = null;
    if (id) void post.cleanupScanCancel(id).catch(() => {});
    setRunning(false);
    setProgress(null);
    setCanceled(true);
  };

  const canDelete = (rel: string): boolean => {
    if (repoType === 'dir') return true;
    const code = statusMap?.get(rel);
    if (code === '?' || code === 'I') return true;
    return untrackedDirs.some((d) => rel === d || rel.startsWith(`${d}/`));
  };

  const toggleSel = (rel: string): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(rel)) next.delete(rel);
      else next.add(rel);
      return next;
    });
  };
  const checkRest = (g: ScanGroup): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const f of g.files.slice(1)) next.add(f.rel);
      return next;
    });
  };
  const clearGroup = (g: ScanGroup): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const f of g.files) next.delete(f.rel);
      return next;
    });
  };

  const visibleFiles = useMemo(() => {
    if (mode !== 'large' || !result?.files) return [] as ScanFile[];
    const minBytes = Math.max(0, Number(minSizeMB) || 0) * 1024 * 1024;
    const list = result.files.filter((f) => f.size >= minBytes);
    return sortBy === 'size' ? [...list].sort((a, b) => b.size - a.size) : [...list].sort((a, b) => b.mtime - a.mtime);
  }, [mode, result, minSizeMB, sortBy]);

  const groups = useMemo(() => (result?.groups ?? []) as ScanGroup[], [result]);
  const dupWaste = useMemo(() => groups.reduce((a, g) => a + g.size * (g.files.length - 1), 0), [groups]);
  const selectedDeletable = useMemo(
    () => [...selected].filter((rel) => canDelete(rel)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- canDelete 依赖 statusMap/untrackedDirs/repoType（已列入）
    [selected, statusMap, untrackedDirs, repoType],
  );

  const fmtDate = (ms: number): string => new Date(ms).toLocaleDateString();

  const renderFileRow = (f: ScanFile) => {
    const deletable = canDelete(f.rel);
    return (
      <div key={f.rel} className={`cleanup-row${selected.has(f.rel) && deletable ? ' selected' : ''}`}>
        <input
          type="checkbox"
          disabled={!deletable}
          checked={deletable && selected.has(f.rel)}
          onChange={() => toggleSel(f.rel)}
          title={deletable ? undefined : t('fs.cleanup.keepNote')}
        />
        <span className="cleanup-name mono" title={f.rel}>
          {f.rel}
        </span>
        <span className="dim small nowrap">{formatFileSize(f.size)}</span>
        <span className="dim small nowrap">{fmtDate(f.mtime)}</span>
        <button className="mini cleanup-locate" onClick={() => onLocate(f.rel)}>
          {t('fs.cleanup.locate')}
        </button>
      </div>
    );
  };

  return (
    <div className="modal-mask">
      <ResizableModal width={860} minWidth={700} onEsc={onClose}>
        <h3>{t('fs.cleanup.heading')}</h3>
        <div className="body">
          {/* 扫描范围 / 排除目录 / 重新扫描 */}
          <div className="cleanup-toolbar">
            <span className="dim small">{t('fs.cleanup.scope')}</span>
            <button className={`mini${scope === 'project' ? ' primary' : ''}`} onClick={() => setScope('project')}>
              {t('fs.cleanup.scopeProject')}
            </button>
            <button className={`mini${scope === 'dir' ? ' primary' : ''}`} onClick={() => setScope('dir')}>
              {t('fs.cleanup.scopeDir')}
              {dir ? `（${dir}）` : ''}
            </button>
            <span className="dim small" style={{ marginLeft: 10 }}>
              {t('fs.cleanup.excludeLabel')}
            </span>
            {EXCLUDE_OPTS.map((name) => (
              <label key={name} className="row small cleanup-exclude-chip">
                <input
                  type="checkbox"
                  checked={exclude.has(name)}
                  onChange={(e) => {
                    setExclude((prev) => {
                      const next = new Set(prev);
                      if (e.target.checked) next.add(name);
                      else next.delete(name);
                      return next;
                    });
                  }}
                />
                {name}
              </label>
            ))}
            <span className="grow" />
            <button className="mini" disabled={running} onClick={() => void startScan()}>
              {t('fs.cleanup.rescan')}
            </button>
          </div>

          {running && progress && (
            <div className="cleanup-progress">
              <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                <span className="spinner" style={{ width: 16, height: 16 }} />
                <span className="small">
                  {progress.phase === 'hash'
                    ? t('fs.cleanup.progressHash', {
                        done: progress.hashed,
                        total: Math.max(progress.candidates, progress.hashed),
                      })
                    : t('fs.cleanup.progressWalk', { n: progress.scanned })}
                </span>
                <span className="grow" />
                <button className="mini" onClick={cancelScan}>
                  {t('fs.cleanup.cancelScan')}
                </button>
              </div>
              <div className="cleanup-bar">
                <div
                  className={`cleanup-bar-fill${progress.phase === 'hash' && progress.candidates > 0 ? '' : ' indet'}`}
                  style={
                    progress.phase === 'hash' && progress.candidates > 0
                      ? { width: `${Math.min(100, Math.round((progress.hashed / Math.max(1, progress.candidates)) * 100))}%` }
                      : undefined
                  }
                />
              </div>
            </div>
          )}

          {err && <div className="error small" style={{ marginBottom: 6 }}>{err}</div>}
          {canceled && !running && (
            <div className="dim small" style={{ marginBottom: 6 }}>
              {t('fs.cleanup.canceled')}
            </div>
          )}

          {!running && !err && !canceled && result && (
            <>
              <div className="row dim small cleanup-summary">
                <span>{t('fs.cleanup.summary', { n: result.scanned ?? 0, size: formatFileSize(result.totalBytes ?? 0) })}</span>
                <span>
                  {mode === 'large'
                    ? t('fs.cleanup.summaryLarge', { n: visibleFiles.length })
                    : t('fs.cleanup.summaryDup', { n: groups.length, size: formatFileSize(dupWaste) })}
                </span>
                {result.truncated ? <span>{t('fs.cleanup.truncated')}</span> : null}
              </div>
              <div className="row" style={{ gap: 6, marginBottom: 8 }}>
                <button className={`mini${mode === 'large' ? ' primary' : ''}`} onClick={() => setMode('large')}>
                  {t('fs.cleanup.tabLarge')}
                </button>
                <button className={`mini${mode === 'duplicate' ? ' primary' : ''}`} onClick={() => setMode('duplicate')}>
                  {t('fs.cleanup.tabDuplicate')}
                </button>
                <span className="grow" />
                {mode === 'large' && (
                  <>
                    <label className="row small" style={{ gap: 4, alignItems: 'center' }}>
                      <span className="dim">{t('fs.cleanup.minSizeLabel')}</span>
                      <input
                        type="number"
                        min={0}
                        step={0.1}
                        placeholder="0"
                        value={minSizeMB}
                        onChange={(e) => setMinSizeMB(e.target.value)}
                        style={{ width: 72 }}
                      />
                      <span className="dim">{t('fs.cleanup.minSizeUnit')}</span>
                    </label>
                    {Number(minSizeMB) > 0 && (
                      <button className="mini" onClick={() => setMinSizeMB('')}>
                        {t('fs.cleanup.minSizeClear')}
                      </button>
                    )}
                    <span className="dim" style={{ margin: '0 2px' }}>
                      |
                    </span>
                    <button className={`mini${sortBy === 'size' ? ' primary' : ''}`} onClick={() => setSortBy('size')}>
                      {t('fs.cleanup.sortSize')}
                    </button>
                    <button className={`mini${sortBy === 'mtime' ? ' primary' : ''}`} onClick={() => setSortBy('mtime')}>
                      {t('fs.cleanup.sortTime')}
                    </button>
                  </>
                )}
              </div>

              {mode === 'large' ? (
                <div className="cleanup-list">
                  {visibleFiles.length === 0 ? (
                    <div className="dim small" style={{ padding: 10 }}>
                      {(result.files?.length ?? 0) > 0 ? t('fs.cleanup.emptyLargeFilter') : t('fs.cleanup.emptyLarge')}
                    </div>
                  ) : (
                    visibleFiles.map(renderFileRow)
                  )}
                </div>
              ) : (
                <div className="cleanup-list">
                  {groups.length === 0 ? (
                    <div className="dim small" style={{ padding: 10 }}>{t('fs.cleanup.emptyDuplicate')}</div>
                  ) : (
                    groups.map((g) => (
                      <div key={g.hash} className="cleanup-group">
                        <div className="row cleanup-group-head">
                          <span className="small">
                            {t('fs.cleanup.groupSavings', {
                              size: formatFileSize(g.size * (g.files.length - 1)),
                              n: g.files.length,
                            })}
                          </span>
                          <span className="grow" />
                          <button className="mini" onClick={() => checkRest(g)}>
                            {t('fs.cleanup.selectRest')}
                          </button>
                          <button className="mini" onClick={() => clearGroup(g)}>
                            {t('fs.cleanup.clearGroup')}
                          </button>
                        </div>
                        {g.files.map(renderFileRow)}
                      </div>
                    ))
                  )}
                </div>
              )}
              {repoType !== 'dir' && (
                <div className="dim small" style={{ marginTop: 6 }}>
                  {t('fs.cleanup.keepNote')}
                </div>
              )}
            </>
          )}
        </div>
        <div className="foot">
          {selectedDeletable.length > 0 && (
            <span className="dim small" style={{ marginRight: 'auto' }}>
              {t('fs.cleanup.selected', { n: selectedDeletable.length })}
            </span>
          )}
          <button onClick={onClose}>{t('common.close')}</button>
          <button
            disabled={selectedDeletable.length === 0}
            style={selectedDeletable.length > 0 ? { color: 'var(--err)' } : undefined}
            onClick={() => {
              const paths = selectedDeletable;
              onDelete(paths);
              onClose();
            }}
          >
            {t('fs.cleanup.moveToTrash', { n: selectedDeletable.length })}
          </button>
        </div>
      </ResizableModal>
    </div>
  );
}
