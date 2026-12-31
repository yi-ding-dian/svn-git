/** 历史视图：提交列表 + 变更文件详情，点击查看 diff；未推送提交显示绿灯可修改注释/撤销 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { get, post, type LogEntry } from '../shared/api.js';
import { isBinaryFile, autoSizeForText } from '../shared/utils.js';
import { DiffRender } from '../ui/diff-render.js';
import { ContextMenu } from '../ui/context-menu.js';
import { ConfirmModal, InfoModal } from '../ui/prompt.js';
import { ResizableModal } from '../ui/modal-shell.js';
import { ClickTip } from '../ui/ui.js';
import { Tooltip, TipMarkdown } from '../ui/tooltip.js';
import { IconOk, IconErr, IconResizeHorizontal } from '../ui/icons.js';
import { ResizeCursor, useResizeCursor } from '../ui/use-resize-cursor.js';
import { cmdOfRepo } from '../shared/cmd-preview.js';
import { renderMarkdown } from '../shared/markdown.js';
import { CommitChangesModal } from './commit-changes-modal.js';
import { RestoreVersionConfirm } from './restore-version.js';
import type { RestoreVersionTarget } from './restore-version.js';
import { t } from '../../shared/i18n/index.js';

/** 列表行只显示提交说明的第一行（subject）。
 *  Git 的 msg 本来就是 %s（第一行）；SVN log 返回整段说明，不截断的话列表会把
 *  标题和正文连成一条长串（Git/SVN 表现不一致，用户实报）。详情与悬浮提示仍用全文。 */
function subjectOf(msg: string): string {
  const nl = msg.search(/\r?\n/);
  return nl < 0 ? msg : msg.slice(0, nl);
}

/** 长路径紧凑显示：优先保留文件名，向前尽量多保留几级目录，前面用 …/ 省略。
 *  例：ConfigureTool/.../eFileModel/devicemodelexport.cpp → …/eFileModel/devicemodelexport.cpp
 *  （只影响显示，完整路径仍挂在 title 里） */
function tailPath(p: string, max = 56): string {
  if (p.length <= max) return p;
  const segs = p.split('/');
  let out = segs[segs.length - 1];
  for (let i = segs.length - 2; i >= 0; i--) {
    const next = `${segs[i]}/${out}`;
    if (next.length + 2 > max) break; // 给 '…/' 预留 2 个字符
    out = next;
  }
  return out.length + 2 <= max ? `…/${out}` : out; // 文件名本身超长时交给 CSS 兜底
}

/** 「下载此版本」：先 check=1 探一下（该版本有没有内容、服务端报什么错），
 *  过了再触发浏览器直链下载 —— 否则错误会变成 revision-download.json 被下下来。
 *  下载本身仍是 attachment 直链，不用 fetch + Blob：目录 zip 可能很大，交给浏览器流式落盘。 */
async function downloadRevision(
  rev: string,
  pathRel: string,
  isDir: boolean,
  onToast?: (msg: string, err?: boolean) => void,
): Promise<void> {
  const q = new URLSearchParams({ rev, path: pathRel });
  if (isDir) q.set('mode', 'dir');
  const base = `/api/revision-download?${q.toString()}`;
  try {
    const r = await fetch(`${base}&check=1`);
    if (!r.ok) {
      const j = (await r.json().catch(() => null)) as { error?: string } | null;
      throw new Error(j?.error || `HTTP ${r.status}`);
    }
    const a = document.createElement('a');
    a.href = base;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } catch (e) {
    onToast?.((e as Error).message || String(e), true);
  }
}

interface Props {
  path?: string;
  /** path 是否为目录：目录还原走反向合并，确认框文案与命令预览按它区分 */
  pathIsDir?: boolean;
  tick: number;
  /** 当前视图是否激活：隐藏时不高频重拉（视图常驻挂载，tick 变化照常会触发 effect） */
  active: boolean;
  repoType?: 'svn' | 'git';
  /** 提交操作（修改注释/撤销提交）后通知父级刷新文件状态 */
  onChanged?: () => void;
  /** 返回按钮：退出历史视图回到文件浏览 */
  onBack: () => void;
  /** 复制结果提示（右侧差异内容区的右键菜单） */
  onToast?: (msg: string, err?: boolean) => void;
  /** 打开完整差异视图（还原确认框里的「查看完整差异」：目标版本 vs 当前工作区） */
  onOpenDiff?: (path: string, rev: string) => void;
}

export function HistoryView(props: Props) {
  const [logs, setLogs] = useState<LogEntry[] | null>(null);
  const [error, setError] = useState('');
  const [sel, setSel] = useState<LogEntry | null>(null);
  const [diffOf, setDiffOf] = useState<{ rev: string; prev?: string; path?: string } | null>(null);
  /** 文件变动详情弹窗（左侧文件列表 + 右侧差异，可在弹窗内切换提交） */
  const [changesOpen, setChangesOpen] = useState(false);
  const [diffText, setDiffText] = useState('');
  const [diffLoading, setDiffLoading] = useState(false);
  /** 未推送提交（长 hash 列表，来自后端） */
  const [unpushed, setUnpushed] = useState<string[]>([]);
  /** 本地重载计数（修改注释/撤销提交后刷新） */
  const [reloadKey, setReloadKey] = useState(0);
  /** 提交总数（git 精确秒回；svn 不探测=0）——用于「已全部加载」判断与标题（已加载/总数） */
  const [total, setTotal] = useState(0);
  /** svn 无总数时：某批不足 200 条 = 追完（exhausted），"加载更多"按钮消失 */
  const [exhausted, setExhausted] = useState(false);
  /** 追加加载中（防连点重复） */
  const [loadingMore, setLoadingMore] = useState(false);
  /** 「更多」下拉菜单位置（600/1200/全部 选项） */
  const [moreMenu, setMoreMenu] = useState<{ x: number; y: number } | null>(null);
  /** 追加期间的计数动画：显示值小步进（+10）逼近真实 logs.length，加载完成立即归位 */
  const [shownLen, setShownLen] = useState(0);
  useEffect(() => {
    if (!loadingMore) {
      setShownLen(logs?.length ?? 0);
      return;
    }
    const target = logs?.length ?? 0;
    if (shownLen >= target) return;
    const timer = setTimeout(() => setShownLen((s) => Math.min(target, s + 10)), 150);
    return () => clearTimeout(timer);
  }, [loadingMore, shownLen, logs]);
  /** 分批追加的每批条数 */
  const PAGE = 200;
  // 虚拟滚动：历史行高固定（CSS 34 + gap 2），只渲染视口附近行，几千条也顺滑
  const ROW_H = 36;
  const [scrollTop, setScrollTop] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  /** 操作成功提示 */
  const [notice, setNotice] = useState('');
  const [noticeErr, setNoticeErr] = useState(false);
  /** 右键菜单位置（仅 HEAD 未推送行可弹出） */
  const [menu, setMenu] = useState<{ x: number; y: number; index: number } | null>(null);
  /** 非 HEAD 未推送提交右键操作的说明弹窗 */
  const [infoTip, setInfoTip] = useState('');
  /** 修改注释弹窗：当前提交 */
  const [amendOf, setAmendOf] = useState<LogEntry | null>(null);
  /** 修改注释弹窗的「预览」态（false = 编写）：预览用与历史详情同一套 md 渲染，所见即所得 */
  const [amendPreview, setAmendPreview] = useState(false);
  const [amendMsg, setAmendMsg] = useState('');
  /** 修改注释弹窗自己的错误提示：父级 notice 在弹窗外的列表区，点确认失败时会以为"没反应" */
  const [amendNotice, setAmendNotice] = useState('');
  /** 撤销提交二次确认 */
  const [resetCfm, setResetCfm] = useState(false);
  /** 详情面板「变更文件」行的右键菜单（未推送提交时提供撤销提交；带该文件路径供"查看差异"） */
  const [fileMenu, setFileMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  /** 右键的那一行在这次提交里的条目（D=删除无内容可还原；kind=dir 走目录反向合并） */
  const fileMenuEntry = fileMenu && sel ? sel.changed.find((c) => c.path === fileMenu.path) : undefined;
  const fileMenuAction = fileMenuEntry?.action;
  /** 详情面板提交说明是否展开（长说明默认折叠，避免占满面板挤掉变更文件列表） */
  const [msgExpanded, setMsgExpanded] = useState(false);
  /** 提交完整说明缓存（rev → 标题+正文）：悬浮提示用（列表接口只带 %s 标题） */
  const [fullMsgs, setFullMsgs] = useState<Record<string, string>>({});
  /** 已请求过完整说明的 rev：翻页/重载时只拉新增，避免重复请求 */
  const msgRequested = useRef<Set<string>>(new Set());
  // 拉取提交完整说明（悬浮提示用）：失败静默降级为标题，并允许下次重试
  useEffect(() => {
    if (props.repoType !== 'git') return; // svn 无「完整说明（%B）」概念，不请求（否则后端按"仅 git 支持"返回 400）
    const revs = (logs ?? []).map((l) => l.rev).filter((r) => !msgRequested.current.has(r));
    if (revs.length === 0) return;
    revs.forEach((r) => msgRequested.current.add(r));
    let cancelled = false;
    post
      .commitMessages(revs)
      .then((r) => {
        if (!cancelled) setFullMsgs((prev) => ({ ...prev, ...r.messages }));
      })
      .catch(() => {
        revs.forEach((r) => msgRequested.current.delete(r));
      });
    return () => {
      cancelled = true;
    };
  }, [logs, props.repoType]); // repoType 也要入依赖：svn↔git 切换时需重判是否该请求完整说明
  /** 还原到指定版本：待确认的提交与还原对象（提交行右键 = 当前查看路径；文件行右键/箭头 = 单个文件） */
  const [restoreOf, setRestoreOf] = useState<RestoreVersionTarget | null>(null);
  const [busy, setBusy] = useState(false);
  /** 跟随鼠标提示（修改注释成功显示在点击处） */
  const [clickTip, setClickTip] = useState<{ x: number; y: number; msg: string } | null>(null);

  // 模糊过滤：按消息/作者/版本号（大小写不敏感），实时过滤提交列表
  const [filterQ, setFilterQ] = useState('');
  const visibleLogs = useMemo(() => {
    if (!logs) return [];
    const q = filterQ.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter(
      (l) => l.msg.toLowerCase().includes(q) || l.author.toLowerCase().includes(q) || l.rev.toLowerCase().includes(q),
    );
  }, [logs, filterQ]);

  // 左右栏比例拖拽（列表 / 详情，与 diff 界面同一套逻辑）
  const [leftRatio, setLeftRatio] = useState(38);
  const dragState = useRef<{ startX: number; startRatio: number } | null>(null);
  /** 统一的分隔条拖拽光标（所有可调整尺寸的分隔条共用） */
  const { ghostRef, start: startResizeCursor, move: moveResizeCursor, stop: stopResizeCursor } = useResizeCursor();
  const startDrag = (e: React.MouseEvent) => {
    dragState.current = { startX: e.clientX, startRatio: leftRatio };
    startResizeCursor(e.clientX, e.clientY);
  };
  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (!dragState.current) return;
      moveResizeCursor(e.clientX, e.clientY);
      const delta = ((e.clientX - dragState.current.startX) / window.innerWidth) * 100;
      setLeftRatio(Math.min(80, Math.max(20, dragState.current.startRatio + delta)));
    };
    const up = () => {
      dragState.current = null;
      stopResizeCursor();
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, [moveResizeCursor, stopResizeCursor]);

  useEffect(() => {
    // 视图隐藏时不加载：否则每次 tick 都会在后台重拉 200 条历史（用户可能停在文件视图）
    if (!props.active) return;
    let cancelled = false;
    setLogs(null);
    setError('');
    setNotice('');
    setNoticeErr(false);
    setSel(null);
    setDiffOf(null);
    setUnpushed([]);
    get
      .log(props.path, PAGE)
      .then((r) => {
        if (!cancelled) {
          setLogs(r.logs);
          setTotal(r.total ?? 0);
          setExhausted(r.logs.length < PAGE); // svn 小仓库：首批不足一批 = 已全部；git 由 total 判断
          setUnpushed(r.unpushed ?? []);
          if (r.logs.length > 0) setSel(r.logs[0]!);
        }
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [props.path, props.tick, reloadKey, props.active]);

  /** 追加加载：一批 200 条追加到列表底部（滚动/选中/详情不动，可继续浏览）。
   *  target>0 = 追加至该条数；target=0 = 循环追加直到追完。本批不足 200 = 已全部（svn 据此隐藏按钮）。按 rev 去重防连点重复 */
  const loadMore = async (target: number) => {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      let merged = [...(logs ?? [])];
      while (true) {
        if (target > 0 && merged.length >= target) break;
        const oldest = merged.length > 0 ? merged[merged.length - 1]!.rev : undefined;
        const r = await get.log(props.path, PAGE, merged.length, oldest);
        const newOnes = r.logs.filter((l) => !merged.some((m) => m.rev === l.rev));
        if (r.logs.length === 0 || newOnes.length === 0) {
          setExhausted(true);
          break;
        }
        merged = [...merged, ...newOnes];
        setLogs(merged);
        if (newOnes.length < PAGE) {
          setExhausted(true);
          break;
        }
      }
    } catch (e) {
      setNoticeErr(true);
      setNotice((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  };

  /** 未推送 hash 集合（短 7 位比对）+ 第一条未推送（HEAD）下标 */
  const unpushedSet = new Set(unpushed.map((h) => h.slice(0, 7)));
  const headIdx = logs ? logs.findIndex((l) => unpushedSet.has(l.rev)) : -1;

  // 详情面板的提交说明：长说明默认折叠（超过 6 行），点击展开/收起
  const detailMsg = sel ? (fullMsgs[sel.rev] ?? sel.msg) : '';
  const detailMsgLines = detailMsg ? detailMsg.split('\n').length : 0;
  const detailMsgLong = detailMsgLines > 6;
  const detailMsgOpen = msgExpanded || !detailMsgLong;
  /** 详情头部「改动 N 个文件」各状态数量（M4 / D1…）：固定顺序 M→A→D→R→C→U，0 不列；
   *  未知字母（SVN 的替换等）排在后面按原字母显示。总数直接用 sel.changed.length，
   *  与左栏列表行的数字、下方「变更文件」列表同源（历史按路径过滤时同样是过滤后的） */
  const changedStat = useMemo(() => {
    const order = ['M', 'A', 'D', 'R', 'C', 'U'];
    const counts = new Map<string, number>();
    for (const c of sel?.changed ?? []) counts.set(c.action, (counts.get(c.action) ?? 0) + 1);
    const known = order.filter((a) => counts.has(a));
    const extra = [...counts.keys()].filter((a) => !order.includes(a) && a.trim() !== '');
    return [...known, ...extra].map((a) => ({ action: a, n: counts.get(a) ?? 0 }));
  }, [sel]);
  /** 当前详情对应的提交 / 本提交是否已做过「自动展开」判断（用户手动收起后不再自动展开） */
  const shownRevRef = useRef<string | null>(null);
  const autoDecidedRevRef = useRef<string | null>(null);
  useEffect(() => {
    if (!sel) return;
    // 换提交：先回到折叠态，清掉上次的判断结果
    if (shownRevRef.current !== sel.rev) {
      shownRevRef.current = sel.rev;
      autoDecidedRevRef.current = null;
      setMsgExpanded(false);
    }
    if (autoDecidedRevRef.current === sel.rev) return;
    // git 的完整说明是异步拉的：等它到位再判断，避免按标题误判
    const full = fullMsgs[sel.rev];
    if (props.repoType === 'git' && !full) return;
    autoDecidedRevRef.current = sel.rev;
    const lines = (full ?? sel.msg).split('\n').length;
    // 变更文件很少（<10 个）时下方列表很短、面板大片留白 → 长说明自动展开
    setMsgExpanded(lines > 6 && sel.changed.length < 10);
  }, [sel, fullMsgs, props.repoType]);

  /** 修改注释确认（HEAD 用 amend；其余未推送提交用 reword 重写注释，代码内容不变） */
  const doAmend = async (x: number, y: number) => {
    if (!amendOf) return;
    const msg = amendMsg.trim();
    if (!msg) return;
    setBusy(true);
    try {
      const isHead = logs && logs[headIdx] ? amendOf.rev === logs[headIdx]!.rev : false;
      const r = isHead ? await post.gitAmend(msg) : await post.gitReword(amendOf.rev, msg);
      if (r.ok) {
        setClickTip({ x, y, msg: r.message }); // 成功提示显示在鼠标点击处
        setNotice(''); // 清除上一次失败的红色 notice,避免成功与错误信息并存
        setNoticeErr(false);
        setAmendOf(null);
        setReloadKey((k) => k + 1);
        props.onChanged?.();
      } else {
        setNoticeErr(true);
        setNotice(r.message); // 失败信息显示在标题栏下方
        setAmendNotice(r.message); // 同时显示在注释弹窗内，不让用户以为"点了没反应"
      }
    } catch (e) {
      setNoticeErr(true);
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** 还原到指定版本完成：提示结果并刷新文件状态（请求由 RestoreVersionConfirm 发出） */
  const onRestoreDone = (r: { ok: boolean; message: string; conflicts?: string[] }) => {
    setRestoreOf(null);
    // 目录反向合并可能"改了但带冲突"：后端已返回可读的完整说明，别套「还原失败:」前缀
    const hasConflicts = Boolean(r.conflicts?.length);
    setNoticeErr(!r.ok);
    // 还原失败: {msg}
    setNotice(!r.ok && !hasConflicts ? t('hist.restoreFailed', { msg: r.message }) : r.message);
    if (r.ok || hasConflicts) {
      setReloadKey((k) => k + 1); // 工作区变化：重载历史（diff 状态刷新）
      props.onChanged?.();
    }
  };

  /** 撤销提交确认 */
  const doReset = async () => {
    setBusy(true);
    try {
      const r = await post.gitReset();
      if (r.ok) {
        setNoticeErr(false);
        setNotice(r.message);
        setResetCfm(false);
        setReloadKey((k) => k + 1);
        props.onChanged?.();
      } else {
        setNoticeErr(true);
        setNotice(r.message);
      }
    } catch (e) {
      setNoticeErr(true);
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const showDiff = async (rev: string, prev: string | undefined, path?: string) => {
    setDiffOf({ rev, prev, path });
    setDiffLoading(true);
    try {
      // 二进制文件（Word/PDF/图片等）：文本对比无意义，直接提示
      if (path && isBinaryFile(path)) {
        // 该文件为二进制文件（Word 文档 / PDF / 图片等），不支持文本对比
        setDiffText(t('hist.binaryNoDiff'));
        return;
      }
      const r = await get.show(rev, path);
      // (无差异)
      setDiffText(r.output || r.error || t('hist.noDiff'));
    } catch (e) {
      // 读取失败: {msg}
      setDiffText(t('hist.readFailed', { msg: (e as Error).message }));
    } finally {
      setDiffLoading(false);
    }
  };

  return (
    <div style={{ display: 'flex', gap: 14, height: '100%', minHeight: 0 }}>
      <div style={{ width: `${leftRatio}%`, flex: '0 0 auto', display: 'flex', flexDirection: 'column', minWidth: 220, overflow: 'hidden' }}>
        <div className="row dim" style={{ marginBottom: 8, gap: 8, minWidth: 0, flexShrink: 0 }}>
          {/* 历史:  / 全部提交（nowrap + 不收缩：否则会被长路径压成竖排换行） */}
          <span className="nowrap" style={{ flexShrink: 0 }}>{t('hist.title')}</span>
          {props.path ? (
            // 长路径：优先显示文件名（tailPath 尾部保留，前面 …/ 省略），
            // 更窄时用 direction:rtl + bdi 让 CSS 省略号也落在左侧，文件名始终可见；
            // 完整路径挂 title
            <span
              className="mono"
              title={props.path}
              style={{
                flex: '1 1 auto',
                minWidth: 60,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                direction: 'rtl',
                textAlign: 'left',
              }}
            >
              <bdi>{tailPath(props.path)}</bdi>
            </span>
          ) : (
            <span className="nowrap" style={{ flexShrink: 0 }}>{t('hist.allCommits')}</span>
          )}
          {!filterQ && logs && (
            <span className="small nowrap" style={{ color: 'var(--dim)', flexShrink: 0 }}>
              （{loadingMore ? shownLen : logs.length}{total > (loadingMore ? shownLen : logs.length) ? `/${total}` : ''}）
            </span>
          )}
          {filterQ && <span className="small nowrap" style={{ color: 'var(--warn)', flexShrink: 0 }}>{visibleLogs.length}/{logs?.length ?? 0}</span>}
          {/* 「更多」单按钮：点击下拉选择 600/1200/全部（追加式加载到列表底部） */}
          {logs && !exhausted && ((total > 0 && logs.length < total) || (total === 0 && logs.length >= PAGE)) && (
            <button
              className="mini nowrap"
              style={{ flexShrink: 0 }}
              disabled={loadingMore}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setMoreMenu({ x: r.left, y: r.bottom + 4 });
              }}
              // 追加更多提交到列表底部（加载期间可继续浏览）
              title={t('hist.moreTip')}
            >
              {/* ⏳ 加载中… / 更多 */}
              {loadingMore ? t('hist.loadingMore') : t('hist.more')}
            </button>
          )}
          {logs && exhausted && total === 0 && logs.length >= PAGE && (
            // 已全部加载
            <span className="dim small nowrap" style={{ flexShrink: 0 }}>{t('hist.allLoaded')}</span>
          )}
          <span className="grow" />
          {/* 模糊过滤：按消息/作者/版本号实时过滤提交列表（窄栏时允许收缩，不把整行挤爆） */}
          <input
            type="text"
            // 🔍 过滤提交（消息/作者/版本号）…
            placeholder={t('hist.filterPlaceholder')}
            value={filterQ}
            onChange={(e) => setFilterQ(e.target.value)}
            style={{ flex: '0 1 220px', minWidth: 60, fontSize: 12 }}
          />
        </div>
        {error && (
          <div className="error" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ flex: 1, minWidth: 0 }}>{error}</span>
            {/* ×：关掉这条提示 */}
            <button className="mini" style={{ flexShrink: 0 }} title={t('common.close')} onClick={() => setError('')}>
              ×
            </button>
          </div>
        )}
        {notice && (
          <div className="row" style={{ alignItems: 'center', gap: 6, color: noticeErr ? 'var(--err)' : 'var(--ok)', margin: '4px 0' }}>
            {noticeErr ? <IconErr /> : <IconOk />}
            <span style={{ wordBreak: 'break-all' }}>{notice}</span>
          </div>
        )}
        {/* ⏳ 读取提交记录… */}
        {!logs && !error && <div className="loading">{t('hist.loadingLogs')}</div>}
        {/* 暂无提交记录 */}
        {logs && logs.length === 0 && !error && <div className="empty">{t('hist.emptyLogs')}</div>}
        {logs && logs.length > 0 && (
          <div
            ref={listRef}
            className="list"
            style={{ overflow: 'auto', flex: 1, gap: 0 }}
            onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          >
            {/* 没有匹配的提交 */}
            {visibleLogs.length === 0 && <div className="empty">{t('hist.noMatch')}</div>}
            {/* 虚拟滚动：track 撑出总高度（flexShrink:0 防被容器压缩），只渲染可视区附近的 40 行 */}
            <div style={{ height: visibleLogs.length * ROW_H, position: 'relative', flexShrink: 0 }}>
              {(() => {
                const start = Math.max(0, Math.floor(scrollTop / ROW_H) - 5);
                const n = Math.min(visibleLogs.length - start, 40);
                return visibleLogs.slice(start, start + n).map((l, k) => {
                  const i = start + k;
                  const isUnpushed = unpushedSet.has(l.rev);
                  // 只有第一条未推送（HEAD）可右键操作：amend/reset 只作用于最近一次提交
                  const opable = isUnpushed && logs.indexOf(l) === headIdx;
                  return (
                    <Tooltip key={l.rev} content={<TipMarkdown text={fullMsgs[l.rev] ?? l.msg} />}>
                      <div
                        className="list-item"
                        style={{
                          // 右键菜单打开期间也高亮该提交行（菜单关闭即取消，不改变当前选中的提交）
                          background: sel === l || (menu && logs && logs[menu.index] === l) ? 'var(--panel2)' : undefined,
                          position: 'absolute',
                          top: i * ROW_H,
                          left: 0,
                          right: 0,
                          height: ROW_H - 2,
                          boxSizing: 'border-box',
                          marginBottom: 2,
                        }}
                        onClick={() => {
                          setSel(l);
                          setDiffOf(null);
                        }}
                        onContextMenu={
                          isUnpushed || props.path
                            ? (e) => {
                                e.preventDefault();
                                setMenu({ x: e.clientX, y: e.clientY, index: logs.indexOf(l) });
                              }
                            : undefined
                        }
                      >
                        <span className="rev">{l.rev}</span>
                        <span className="date">{l.date.slice(0, 16)}</span>
                        <span className="author">{l.author}</span>
                        <span className="msg">{subjectOf(l.msg)}</span>
                        {/* 合并提交：⇄ + 相对第一父的文件数（后端 log 已带 --diff-merges=first-parent） */}
                        <Tooltip content={l.isMerge ? t('hist.mergeStatTip') : ''}>
                          <span className="stat">
                            {l.isMerge ? `⇄ ${l.changed.length}` : l.changed.length}
                          </span>
                        </Tooltip>
                        {isUnpushed && (
                          // 未推送：本地领先远程 {n} 个提交
                          <Tooltip content={t('hist.unpushedTip', { n: unpushed.length })}>
                            <span className="unpushed">
                              <span className="unpushed-dot" />
                              {opable && <span className="unpushed-n">{unpushed.length}</span>}
                            </span>
                          </Tooltip>
                        )}
                      </div>
                    </Tooltip>
                  );
                });
              })()}
            </div>
          </div>
        )}
      </div>
      {/* 拖动调整左右栏宽度 */}
      <div className="sb-resizer" onMouseDown={startDrag} title={t('hist.dragResizer')}>
        <span className="sb-resizer-grip"><IconResizeHorizontal size={14} /></span>
      </div>
      <ResizeCursor ghostRef={ghostRef} />
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, overflow: 'hidden' }}>
        {/* 选择提交查看详情 */}
        {!sel && <div className="empty">{t('hist.selectHint')}</div>}
        {sel && !diffOf && (
          <>
            {/* 返回按钮行：与左栏标题栏同一水平线（marginBottom/高度一致，视觉同行）。
                按钮 lineHeight 固定 16px：中文字体 normal 行高约 20px 会让按钮实高 28px，
                超出本行 24px 上限→上溢部分被面板 overflow:hidden 裁掉上边框 */}
            <div className="row" style={{ marginBottom: 8, height: 24, alignItems: 'center', flexShrink: 0 }}>
              {/* ← 返回 */}
              <button className="mini" style={{ lineHeight: '16px' }} onClick={props.onBack}>{t('hist.back')}</button>
              {/* 查看文件变动详情（最大化弹窗：左文件列表 + 右差异，可切换提交） */}
              <button className="mini" style={{ lineHeight: '16px', marginLeft: 8 }} onClick={() => setChangesOpen(true)}>
                {t('hist.changes.open')}
              </button>
              <span className="grow" />
            </div>
            <div className="row" style={{ marginBottom: 10, flexShrink: 0 }}>
              <span className="rev" style={{ fontSize: 15 }}>{sel.rev}</span>
              <span className="dim">{sel.author} · {sel.date}</span>
              {/* 改动 {n} 个文件 + 各状态数量（M4 / D1…）：一眼看出这次提交改了多少、改的什么性质；
                  空变更（无文件改动的合并提交）不显示，避免出现「改动 0 个文件」 */}
              {sel.changed.length > 0 && (
                <Tooltip content={t('hist.statTip')}>
                  <span data-commit-stat="" className="commit-stat" style={{ marginLeft: 10 }}>
                    <span className="dim">{t('hist.statCount', { n: sel.changed.length })}</span>
                    {changedStat.map((s) => (
                      <span key={s.action} className={`c act ${s.action}`}>{`${s.action}${s.n}`}</span>
                    ))}
                  </span>
                </Tooltip>
              )}
              <span className="grow" />
            </div>
            {/* 提交说明：优先用完整说明（%B，保留换行/分段），未拉到前回退列表里的 %s 标题。
                长说明默认只显示一行（全文常有几十行，展开会挤掉下面的变更文件列表），点击一行或按钮展开。
                展开时整块封顶面板一半高度（maxHeight 的百分比相对的是本块，能解析是因为外层是确定高度的
                flex 栏：那个 marginBottom 容器自身是 flex item，包含块 = 面板，故要把 maxHeight 放在
                这一层；放在里面那层会被当成"包含块高度 auto"而失效），超出部分在说明区内滚动。
                展开态点击正文**不收起**：正文要滚动、要选中复制，点一下就缩回去太容易误触，收起只认按钮 */}
            <div
              style={{
                marginBottom: 10,
                display: 'flex',
                flexDirection: 'column',
                maxHeight: detailMsgOpen ? '50%' : undefined,
                flexShrink: 0, // 空间不够时只让下面的变更文件列表收缩，说明块保持自己的封顶高度
              }}
            >
              <Tooltip content={detailMsgLong && !detailMsgOpen ? t('hist.clickExpand') : ''}>
                <div
                  className="md-render commit-msg-md dim"
                  onClick={() => detailMsgLong && !detailMsgOpen && setMsgExpanded(true)}
                  style={{
                    // 折叠态只露一行：高度按 .md-render 的行高（1.75）算，首段的 margin 由 CSS 去掉
                    maxHeight: detailMsgOpen ? undefined : '1.75em',
                    // 展开：超出封顶高度时本区内部滚动；折叠：裁掉一行以外的内容
                    overflow: detailMsgOpen ? 'auto' : 'hidden',
                    minHeight: 0, // 允许在 flex 栏里收缩到内容高度以下，滚动条才出得来
                    cursor: detailMsgLong && !detailMsgOpen ? 'pointer' : undefined,
                  }}
                  // 提交信息按 md 渲染（breaks: 单换行也换行，纯文本写的注释不会粘成一段）。
                  // 与 reword 弹窗的「预览」用同一套渲染 —— 所见即所得；老提交里那些 ** 也就地变成粗体，
                  // 不用改写历史（用户报的正是"历史里星号原样露出"）
                  dangerouslySetInnerHTML={{ __html: renderMarkdown(detailMsg, { breaks: true }) }}
                />
              </Tooltip>
              {detailMsgLong && (
                // alignSelf: flex-start —— 外层是 flex 栏，默认 stretch 会把按钮拉成通栏宽（应是内容宽的小按钮）
                <button
                  className="mini"
                  style={{ marginTop: 4, flexShrink: 0, alignSelf: 'flex-start' }}
                  onClick={() => setMsgExpanded((v) => !v)}
                >
                  {/* 收起 ▲ / 展开全文（共 {n} 行）▼ */}
                  {detailMsgOpen ? t('hist.collapse') : t('hist.expandLines', { n: detailMsgLines })}
                </button>
              )}
            </div>
            {/* 变更文件（点击查看 diff）： */}
            <div className="small dim" style={{ marginBottom: 6, flexShrink: 0 }}>{t('hist.changedFiles')}</div>
            {/* flex: 0 1 auto（不是 1）—— 列表**不撑满**剩余空间：文件少时高度=内容高度，
                「查看完整 diff」就跟在列表下面；文件多时它才收缩出滚动条，那行仍钉在面板底部。
                配套：本节其它兄弟都加 flexShrink:0，让收缩只发生在列表身上 */}
            <div className="changed" style={{ overflow: 'auto', flex: '0 1 auto', minHeight: 0 }}>
              {sel.changed.map((c) => (
                <div
                  key={c.path}
                  className={`changed-row${fileMenu?.path === c.path ? ' active' : ''}`}
                  // 整行可点 → 整行手型（原先只有路径文字那个 span 是手型，行内其它地方是箭头，不一致；
                  // 不能加在 .changed-row 类上：tag/stash 等弹窗复用该类做不可点的静态行）
                  style={{ cursor: 'pointer' }}
                  onClick={() => void showDiff(sel.rev, undefined, c.path)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setFileMenu({ x: e.clientX, y: e.clientY, path: c.path });
                  }}
                >
                  <span className={`act ${c.action}`}>{c.action}</span>
                  {/* 路径单行截断：给行尾的还原箭头留位置（长路径原先会换行，把箭头挤出面板） */}
                  <span
                    className="mono"
                    title={c.path}
                    style={{ minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  >
                    {c.path}
                  </span>
                  {/* 行尾「还原此版本」：只还原这一个文件（D=该提交里是删除，没有内容可还原）；
                      悬停才显现，见 style.css 的 .row-restore */}
                  {c.action !== 'D' && (
                    <button
                      className="row-restore"
                      // 还原 {path} 到提交 {rev} 的版本内容（覆盖当前工作区，还原后为一次本地修改）
                      title={c.kind === 'dir'
                        ? t('hist.restoreDirItemTip', { path: c.path, rev: sel.rev.slice(0, 7) })
                        : t('hist.restoreItemTip', { path: c.path, rev: sel.rev.slice(0, 7) })}
                      onClick={(e) => {
                        // 整行点击是查看差异：还原按钮不能顺带触发它
                        e.stopPropagation();
                        setRestoreOf({
                          rev: sel.rev,
                          path: c.path,
                          kind: c.kind,
                          // 目录还原会改动它下面的所有内容，"列表里其它文件不受影响"这句只对单文件说
                          otherCount: c.kind === 'dir' ? 0 : sel.changed.length - 1,
                        });
                      }}
                    >
                      ↩
                    </button>
                  )}
                </div>
              ))}
              {/* 无文件变更 */}
              {sel.changed.length === 0 && <div className="dim">{t('hist.noChanged')}</div>}
            </div>
            {/* 「查看完整 diff」放在滚动容器**外面**并钉在底部：它曾是列表最后一行，
                变更文件一多就跟着滚走、滚到一半时点不到（用户截图指出） */}
            <div
              className="changed-row"
              style={{ flexShrink: 0, cursor: 'pointer' }}
              onClick={() => void showDiff(sel.rev, undefined)}
            >
              <span className="act" style={{ color: 'var(--accent)' }}>▸</span>
              {/* 查看本次提交完整 diff */}
              <span style={{ color: 'var(--accent)' }}>{t('hist.viewFullDiff')}</span>
            </div>
          </>
        )}
        {diffOf && (
          <>
            <div className="row" style={{ marginBottom: 8 }}>
              <span className="dim">
                {/* 差异: {rev} — {path} / 差异: {rev} */}
                {diffOf.path ? t('hist.diffOfPath', { rev: diffOf.rev, path: diffOf.path }) : t('hist.diffOf', { rev: diffOf.rev })}
              </span>
              <span className="grow" />
              {/* ← 返回 */}
              <button className="mini" style={{ lineHeight: '16px' }} onClick={() => setDiffOf(null)}>{t('hist.back')}</button>
            </div>
            {/* ⏳ 计算差异… */}
            {/* data-content-zoom：鼠标在这里时 Ctrl+滚轮只缩放差异正文（界面不动） */}
            {diffLoading ? <div className="loading">{t('hist.loadingDiff')}</div> : <div data-content-zoom="" style={{ flex: 1, minHeight: 0, overflow: 'auto' }}><DiffRender text={diffText} contentZoom onToast={props.onToast} /></div>}
          </>
        )}
      </div>
      {/* 未推送提交右键菜单（仅第一条=HEAD 可操作；其余项提示先撤销前面的提交） */}
      {/* 「更多」下拉：追加到 600/1200/全部（按批 200 循环追加） */}
      {moreMenu && (
        <ContextMenu
          x={moreMenu.x}
          y={moreMenu.y}
          mask
          items={[
            // 追加到 {n} 条
            { icon: '⏬', label: t('hist.appendTo', { n: 600 }), action: () => { setMoreMenu(null); void loadMore(600); } },
            // 追加到 {n} 条
            { icon: '⏬', label: t('hist.appendTo', { n: 1200 }), action: () => { setMoreMenu(null); void loadMore(1200); } },
            // 加载全部提交（共 {n} 条） / 加载全部提交
            { icon: '⏬', label: total > 0 ? t('hist.loadAllCount', { n: total }) : t('hist.loadAll'), action: () => { setMoreMenu(null); void loadMore(0); } },
          ]}
          onClose={() => setMoreMenu(null)}
        />
      )}
      {menu && logs && logs[menu.index] && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          mask
          items={[
            ...(props.path
              ? (() => {
                  const it = logs[menu.index]!;
                  const rel = props.path!;
                  const dirPrefix = rel.replace(/\/+$/, '');
                  // 这次提交在该路径下改动的文件；只剩删除时没有内容可下载
                  const under = it.changed.filter((c) =>
                    props.pathIsDir ? c.path === dirPrefix || c.path.startsWith(`${dirPrefix}/`) : c.path === rel,
                  );
                  const onlyDeletions = under.length > 0 && under.every((c) => c.action === 'D');
                  return [
                    {
                      icon: '↩',
                      // 还原此版本
                      label: t('hist.restoreThis'),
                      // 还原 {path} 到提交 {rev} 的版本内容（覆盖当前工作区，还原后为一次本地修改）
                      title: t('hist.restoreItemTip', { path: rel, rev: it.rev.slice(0, 7) }),
                      cmd: cmdOfRepo(props.repoType ?? 'git', props.pathIsDir ? 'restore_rev_dir' : 'restore_rev', { rev: it.rev, path: rel }),
                      action: () => setRestoreOf({
                        rev: it.rev,
                        path: rel,
                        kind: props.pathIsDir ? 'dir' : 'file',
                      }),
                    },
                    {
                      icon: '⬇',
                      // 下载此版本 / 下载此版本（改动的文件）
                      label: props.pathIsDir ? t('hist.downloadRevDir') : t('hist.downloadRev'),
                      title: onlyDeletions
                        ? props.pathIsDir
                          ? t('hist.downloadNoneTip')
                          : t('hist.downloadDeletedTip')
                        : props.pathIsDir
                          ? t('hist.downloadRevDirTip', { path: rel, rev: it.rev.slice(0, 7) })
                          : t('hist.downloadRevTip', { path: rel, rev: it.rev.slice(0, 7) }),
                      disabled: onlyDeletions,
                      action: () => void downloadRevision(it.rev, rel, Boolean(props.pathIsDir), props.onToast),
                    },
                  ];
                })()
              : []),
            ...(unpushedSet.has(logs[menu.index]!.rev)
              ? [
                  {
                    icon: '✏️',
                    // 修改注释
                    label: t('hist.amend'),
                    cmd: menu.index === headIdx ? cmdOfRepo('git', 'amend', { msg: '…' }) : cmdOfRepo('git', 'reword'),
                    action: () => {
                      // 所有未推送提交都可改注释：HEAD 走 amend，其余走 reword（重写注释、代码不变）
                      const it = logs[menu.index]!;
                      setAmendOf(it);
                      setAmendPreview(false); // 每次打开都从「编写」进（预览态是上次留下的会莫名其妙）
                      setAmendMsg(it.msg); // 先回显标题（列表只带标题），完整说明异步补上，避免此前只编辑标题导致正文被覆盖丢失
                      setAmendNotice('');
                      void get
                        .commitMessage(it.rev)
                        .then((r) => setAmendMsg(r.message))
                        .catch(() => {});
                    },
                  },
                  { sep: true },
                  {
                    icon: '↩',
                    // 撤销提交
                    label: t('hist.reset'),
                    danger: true,
                    cmd: cmdOfRepo('git', 'reset_soft'),
                    action: () => {
                      if (menu.index === headIdx) setResetCfm(true);
                      // 只能撤销「最新的那个未推送提交」；点更老的则提示上面还压着几个。
                      // logs 是**新→旧**排序，故 index 越大越老：数量 = menu.index - headIdx（写反会得到负数）
                      // 仅支持撤销最近一次提交。此项之前还有 {n} 个更新提交，需先逐一撤销前面的提交后，此项才可操作
                      else setInfoTip(t('hist.resetBlocked', { n: menu.index - headIdx }));
                    },
                  },
                ]
              : []),
          ]}
          onClose={() => setMenu(null)}
        />
      )}
      {/* 详情面板「变更文件」右键：未推送的提交才提供「撤销提交」（含命令预览与二次确认，与提交行右键同一套） */}
      {fileMenu && sel && (
        <ContextMenu
          x={fileMenu.x}
          y={fileMenu.y}
          mask
          items={[
            {
              icon: '🔍',
              // 查看此文件差异
              label: t('hist.viewFileDiff'),
              cmd: cmdOfRepo('git', 'diff_versions', { a: `${sel.rev}^`, b: sel.rev, path: fileMenu.path }),
              action: () => {
                const p = fileMenu.path;
                setFileMenu(null);
                void showDiff(sel.rev, undefined, p);
              },
            },
            {
              icon: '⬇',
              // 下载此版本（目录条目 = 打包该提交在此目录下改动的文件）
              label: fileMenuEntry?.kind === 'dir' ? t('hist.downloadRevDir') : t('hist.downloadRev'),
              // 该提交里此文件是删除 → 置灰（这个版本里没有内容）
              title: fileMenuAction === 'D'
                ? t('hist.downloadDeletedTip')
                : fileMenuEntry?.kind === 'dir'
                  ? t('hist.downloadRevDirTip', { path: fileMenu.path, rev: sel.rev.slice(0, 7) })
                  : t('hist.downloadRevTip', { path: fileMenu.path, rev: sel.rev.slice(0, 7) }),
              disabled: fileMenuAction === 'D',
              action: () => {
                const p = fileMenu.path;
                setFileMenu(null);
                void downloadRevision(sel.rev, p, fileMenuEntry?.kind === 'dir', props.onToast);
              },
            },
            {
              icon: '↩',
              // 还原此版本
              label: t('hist.restoreThis'),
              // 该提交里此文件是删除 → 置灰并说明原因（点了也没内容可写回）
              title: fileMenuAction === 'D'
                ? t('hist.restoreDeletedTip')
                : fileMenuEntry?.kind === 'dir'
                  ? t('hist.restoreDirItemTip', { path: fileMenu.path, rev: sel.rev.slice(0, 7) })
                  : t('hist.restoreItemTip', { path: fileMenu.path, rev: sel.rev.slice(0, 7) }),
              disabled: fileMenuAction === 'D',
              cmd: cmdOfRepo(props.repoType ?? 'git', fileMenuEntry?.kind === 'dir' ? 'restore_rev_dir' : 'restore_rev', { rev: sel.rev, path: fileMenu.path }),
              action: () => {
                // 只还原这一个文件（或这一个目录）；同一次提交的其它路径不动
                const p = fileMenu.path;
                setFileMenu(null);
                setRestoreOf({
                  rev: sel.rev,
                  path: p,
                  kind: fileMenuEntry?.kind,
                  otherCount: fileMenuEntry?.kind === 'dir' ? 0 : sel.changed.length - 1,
                });
              },
            },
            ...(unpushedSet.has(sel.rev)
              ? [
                  { sep: true },
                  {
                    icon: '↩',
                    // 撤销提交
                    label: t('hist.reset'),
                    danger: true,
                    cmd: cmdOfRepo('git', 'reset_soft'),
                    // 撤销这次提交，改动保留在工作区（可重新勾选提交）；仅未推送的提交可撤销
                    title: t('hist.resetTip'),
                    action: () => {
                      const rev = sel.rev;
                      setFileMenu(null);
                      if (rev === logs?.[headIdx]?.rev) setResetCfm(true);
                      // 仅支持撤销最近一次提交（HEAD）。这次提交之前还有更新的提交，需先逐一撤销它们。
                      else setInfoTip(t('hist.resetBlockedHead'));
                    },
                  },
                ]
              : []),
          ]}
          onClose={() => setFileMenu(null)}
        />
      )}
      {/* 修改注释弹窗 */}
      {amendOf && (
        <div className="modal-mask">
          {/* 尺寸按注释长度自适应：长说明不再被固定 480px 宽 + 8 行高挤到只能滚动看 */}
          <ResizableModal width={autoSizeForText(amendMsg).width} minWidth={420} onEsc={() => setAmendOf(null)}>
            {/* ✏️ 修改提交注释 */}
            <h3>{t('hist.amendTitle')}</h3>
            <div className="body">
              <div className="dim small" style={{ marginBottom: 6 }}>
                {/* 提交 {rev} · {date} · {author} */}
                {t('hist.amendMeta', { rev: amendOf.rev, date: amendOf.date.slice(0, 16), author: amendOf.author })}
              </div>
              {/* 编写 / 预览 切换（GitHub 评论框同款）：预览用与历史详情完全相同的渲染（含 breaks），
                  所见即所得 —— 不然得提交完去历史里才知道渲染成什么样 */}
              <div className="row" style={{ gap: 6, marginBottom: 6, alignItems: 'center' }}>
                <button className={`mini ${amendPreview ? '' : 'primary'}`} onClick={() => setAmendPreview(false)}>
                  {/* 编写 */}
                  {t('common.write')}
                </button>
                <button className={`mini ${amendPreview ? 'primary' : ''}`} onClick={() => setAmendPreview(true)}>
                  {/* 预览 */}
                  {t('common.preview')}
                </button>
                <span className="dim small" style={{ marginLeft: 'auto' }}>
                  {/* 渲染效果（与历史里显示的一致） / 支持 Markdown：**加粗**、- 列表、`代码`… */}
                  {amendPreview ? t('hist.mdPreview') : t('hist.mdHint')}
                </span>
              </div>
              {amendPreview ? (
                <div
                  className="md-render"
                  style={{
                    flex: 1, minHeight: 120, overflow: 'auto',
                    border: '1px solid var(--border)', borderRadius: 6, background: 'var(--panel2)',
                  }}
                  dangerouslySetInnerHTML={{ __html: renderMarkdown(amendMsg, { breaks: true }) }}
                />
              ) : (
                <Tooltip content={t('hist.amendInputTip')}>
                  <textarea
                    className="mono"
                    rows={autoSizeForText(amendMsg).rows}
                    style={{ width: '100%', flex: 1, minHeight: 120 }}
                    value={amendMsg}
                    onChange={(e) => setAmendMsg(e.target.value)}
                    autoFocus
                  />
                </Tooltip>
              )}
              {amendNotice && (
                <div className="error small" style={{ marginTop: 6, wordBreak: 'break-all', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ flex: 1, minWidth: 0 }}>{amendNotice}</span>
                  {/* ×：关掉这条提示 */}
                  <button className="mini" style={{ flexShrink: 0 }} title={t('common.close')} onClick={() => setAmendNotice('')}>
                    ×
                  </button>
                </div>
              )}
            </div>
            <div className="foot">
              {/* 取消时一并清掉错误提示：否则会让用户以为操作失败了却不知道原因 */}
              {/* 取消 */}
              <button onClick={() => { setAmendOf(null); setNotice(''); setNoticeErr(false); }} disabled={busy}>{t('common.cancel')}</button>
              <button
                className="primary"
                disabled={busy || !amendMsg.trim()}
                onClick={(e) => void doAmend(e.clientX, e.clientY)}
                title={`${cmdOfRepo('git', 'amend', { msg: amendMsg.trim() || '…' }) ?? ''}`}
              >
                {/* 确认修改 */}
                {t('hist.confirmAmend')}
              </button>
            </div>
          </ResizableModal>
        </div>
      )}
      {/* 撤销提交二次确认 */}
      {resetCfm && logs && headIdx >= 0 && (
        <ConfirmModal
          // ↩ 撤销最近一次提交
          title={t('hist.resetTitle')}
          message={
            <>
              {/* 将撤销最近一次提交  / 。这次提交的改动会回到 */}
              {t('hist.resetMsgA')}<span className="mono">{logs[headIdx]!.rev}</span>{t('hist.resetMsgB')}
              {/* 暂存区 / （提交之后新改的内容不受影响），可以重新勾选文件再次提交。确认撤销? */}
              <b>{t('hist.resetMsgStaging')}</b>{t('hist.resetMsgC')}
            </>
          }
          // 撤销
          confirmLabel={t('hist.resetBtn')}
          danger
          onConfirm={() => void doReset()}
          onCancel={() => setResetCfm(false)}
        />
      )}
      {restoreOf && (
        <RestoreVersionConfirm
          target={restoreOf}
          repoType={props.repoType}
          onOpenDiff={props.onOpenDiff}
          onDone={onRestoreDone}
          onCancel={() => setRestoreOf(null)}
        />
      )}
      {/* 提交文件变动详情（最大化弹窗；在弹窗内切换提交，文件列表与差异一起更新） */}
      {changesOpen && sel && logs && (
        <CommitChangesModal
          logs={logs}
          initialRev={sel.rev}
          repoType={props.repoType}
          onClose={() => setChangesOpen(false)}
          onToast={props.onToast}
          onOpenDiff={props.onOpenDiff}
          onRestored={() => {
            // 工作区被改过：刷新文件状态与历史里的差异记号
            setReloadKey((k) => k + 1);
            props.onChanged?.();
          }}
        />
      )}
      {/* 非 HEAD 未推送提交操作说明弹窗 */}
      {infoTip && (
        // ⚠ 无法操作此项
        <InfoModal title={t('hist.cantOperate')} message={infoTip} onClose={() => setInfoTip('')} />
      )}
      {/* 修改注释成功提示：跟随鼠标点击处 */}
      {clickTip && <ClickTip x={clickTip.x} y={clickTip.y} msg={clickTip.msg} onHide={() => setClickTip(null)} />}
    </div>
  );
}
