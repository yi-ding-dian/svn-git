/** 打开项目：目录浏览选择仓库（启动页 / 打开项目模态框共用）。
 *  **全应用唯一的目录浏览界面**：打开模式（识别/打开仓库）+ 选择模式（pick——
 *  「下载到…」/「所在目录」共用，底部「选择此目录」+ 新建文件夹/右键重命名）。
 *  浏览视图在 DirBrowser；这里只管数据与两种模式的语义 */
import { useEffect, useRef, useState } from 'react';
import { baseName, joinPath, isImeComposing, isPathWithin } from '../shared/utils.js';
import { historyEntryKey, historyOpenPath } from './recent.js';
import { get, post, type BrowseResult, type HistoryItem, type RepoInfo } from '../shared/api.js';
import { ModalShell } from '../ui/modal-shell.js';
import { ContextMenu } from '../ui/context-menu.js';
import { IconOk, IconErr } from '../ui/icons.js';
import { Tooltip } from '../ui/tooltip.js';
import { t } from '../../shared/i18n/index.js';
import { CreateRepoDialog, GetRepoDialog } from './repo-create.js';
import { useGetRepoTask, GetRepoAuthModal } from './get-repo-task.js';
import { DirBrowser } from './dir-browser.js';

/** svnadmin 版本库存储目录特征（format 文件 + db/conf/hooks 等）：不是工作副本，需要打开同名 -wc */
function isSvnBareDir(entries: { name: string }[]): boolean {
  const names = new Set(entries.map((e) => e.name));
  return names.has('format') && names.has('db') && names.has('conf');
}

/** 打开项目弹窗的最近项目：默认列 10 项，点「…」展开到 15 项（再多靠滚动） */
const RECENT_COLLAPSED = 10;
const RECENT_EXPANDED = 15;

export function OpenBrowser(props: {
  startDir: string;
  /** 点开过但打不开的项目：路径 → 错误消息（这些项上常驻 ×，悬浮时显示同一条） */
  invalidPaths?: Record<string, string>;
  /** 顶部最近项目块（默认 true——启动页用；「打开项目」弹窗传 false——侧边栏已有，
   *  弹窗版信息更弱且重复，用户定稿去掉） */
  showRecents?: boolean;
  /** 打开模式：选中仓库后的回调（pick 模式不需要） */
  onOpened?: (repo: RepoInfo) => void;
  onToast?: (msg: string, err?: boolean) => void;
  /** 选择目录模式（「下载到…」/「所在目录」共用）：底部「选择此目录」+ 新建文件夹/右键重命名；
   *  不显示最近项目与"进入此仓库"（打开语义），路径输入/拖入只做目录跳转。
   *  rootDir：浏览下界（如合并范围限制在当前工作副本内）——上翻/跳转/拖入超出时提示并停住
   *  allowFiles：允许点选文件（合并范围的单文件合并） */
  pick?: { onPick: (path: string) => void; rootDir?: string; allowFiles?: boolean };
  /** 远程共享访问：系统目录选择对话框只在应用所在机器弹出，服务端 localOnly → 隐藏入口 */
  remote?: boolean;
}) {
  const [data, setData] = useState<BrowseResult | null>(null);
  const [dir, setDir] = useState(props.startDir);
  const [error, setError] = useState('');
  const [svnBare, setSvnBare] = useState<string | null>(null); // 识别到 SVN 版本库存储目录 → 提示进入工作副本
  const [pathInput, setPathInput] = useState('');
  /** 文件级选择（pick.allowFiles）：当前目录下选中的文件名；切目录即清空，避免跨目录误填 */
  const [pickedFile, setPickedFile] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  // 最近项目右键菜单（删除）
  const [rmMenu, setRmMenu] = useState<{ x: number; y: number; path: string; scope?: string } | null>(null);
  // 最近项目默认只列 10 项，点「…」展开到 15 项（再多靠滚动）
  const [showAllRecent, setShowAllRecent] = useState(false);
  // ——选择目录模式（pick）专用：新建文件夹 / 右键重命名 / 操作反馈（原 DirPicker 的能力）——
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dirMenu, setDirMenu] = useState<{ x: number; y: number; name: string } | null>(null);
  const [notice, setNotice] = useState('');
  const [noticeErr, setNoticeErr] = useState(false);
  /** Windows「此电脑」层：盘符列表（Linux 为空 → 不出现这一层） */
  const [drives, setDrives] = useState<{ name: string; path: string }[]>([]);
  /** 是否停在「此电脑」（虚拟层：没有对应的磁盘目录，不请求 /api/browse） */
  const [atThisPc, setAtThisPc] = useState(false);
  // startDir 由 /api/info 异步返回(home 目录)：首次拿到值才初始化浏览位置(仅一次,后续 info 刷新不重置)
  const dirInitRef = useRef(false);
  // 换了目录：清掉已选文件（选择只针对当前目录里的文件）
  useEffect(() => setPickedFile(null), [dir]);
  useEffect(() => {
    if (!dirInitRef.current && props.startDir) {
      dirInitRef.current = true;
      setDir(props.startDir);
    }
  }, [props.startDir]);

  // 加载最近项目
  useEffect(() => {
    get
      .history()
      .then((r) => setHistory(r.items))
      .catch(() => {});
  }, []);

  // 盘符列表（「此电脑」层）：Windows 才有，取一次即可
  useEffect(() => {
    get
      .drives()
      .then((r) => setDrives(r.drives))
      .catch(() => {});
  }, []);

  useEffect(() => {
    // 停在「此电脑」虚拟层时不请求目录；startDir 尚未就绪(异步返回 home)时也不请求
    if (!dir || atThisPc) return;
    let cancelled = false;
    setError('');
    setSvnBare(null);
    get
      .browse(dir)
      .then((r) => {
        if (cancelled) return;
        setData(r);
        // 浏览到 svnadmin 版本库存储目录（非工作副本）：提示进入同名 -wc 工作副本（目录自身特征优先，即使嵌在别的仓库内）
        if (isSvnBareDir(r.entries)) setSvnBare(dir);
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [dir, atThisPc]);

  const enter = async () => {
    if (!data?.repo) return;
    try {
      // 打开当前浏览目录而不是仓库根：大仓库里选中子项目（如 trunk/src）时，
      // 服务端会把它记为「操作范围」，文件列表与状态扫描都从子项目开始
      await post.open(dir);
      const info = await get.info();
      if (info.type) props.onOpened?.(info);
      // 打开失败
      else props.onToast?.(t('repo.open.failed'), true);
    } catch (e) {
      props.onToast?.((e as Error).message, true);
    }
  };

  /** 当前目录不是版本库：作为「文件夹项目」打开（type='dir'，无版本控制，文件操作照常） */
  const enterAsFolder = async () => {
    try {
      await post.open(dir);
      const info = await get.info();
      if (info.type) props.onOpened?.(info);
      // 打开失败
      else props.onToast?.(t('repo.open.failed'), true);
    } catch (e) {
      props.onToast?.((e as Error).message, true);
    }
  };

  /** 输入/拖入的路径：仓库 → 直接进入；目录 → 跳转浏览；否则提示 */
  const openPath = async (p: string) => {
    const path = p.trim(); // 局部变量名避开 i18n 的 t()
    if (!path) return;
    setError('');
    try {
      const r = await get.browse(path);
      // SVN 版本库存储目录自身（svnadmin 特征）：优先于任何"向上识别"（如嵌套在 git 仓库内），引导进入同名 -wc
      if (isSvnBareDir(r.entries)) {
        setAtThisPc(false);
        setDir(path);
        setPathInput('');
        setSvnBare(path);
        // 检测到 SVN 版本库存储目录: {path}
        props.onToast?.(t('repo.open.detectedBare', { path }));
        return;
      }
      if (r.repo) {
        // 直接进入仓库：传输入的目录（可能是子项目），由服务端识别根并记下操作范围
        await post.open(path);
        const info = await get.info();
        if (info.type) props.onOpened?.(info);
        // 打开失败
        else props.onToast?.(t('repo.open.failed'), true);
        return;
      }
      // 目录：切换到浏览，并明确提示未识别到仓库（引导从下方文件列表继续找）
      setAtThisPc(false);
      setDir(path);
      setPathInput('');
      setSvnBare(null);
      // 当前目录未识别到 SVN/Git 仓库，请重新选择，或从下方文件列表中选择包含仓库的目录
      setError(t('repo.open.notRepo'));
      // 已切换到目录: {path}
      props.onToast?.(t('repo.open.switchedDir', { path }));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /** pick 模式：输入/拖入/系统选择的路径 = 切换浏览目录（不做仓库识别——那是打开语义） */
  const jumpTo = (p: string) => {
    const path = p.trim(); // 局部变量名避开 i18n 的 t()
    if (!path || path === dir) {
      setPathInput('');
      return;
    }
    // 有浏览下界时只能在工作副本内跳转（拖入/系统选择器/手输路径统一在这里拦）
    if (props.pick?.rootDir && !isPathWithin(props.pick.rootDir, path)) {
      setError(t('repo.picker.outsideRoot'));
      return;
    }
    setError('');
    setNotice('');
    void get
      .browse(path)
      .then(() => {
        setAtThisPc(false);
        setDir(path);
        setPathInput('');
      })
      .catch((e: Error) => setError(e.message));
  };

  /** pick 模式：新建文件夹确认（创建后自动进入新文件夹——原 DirPicker 行为） */
  const confirmCreate = (n: string) => {
    const name = n.trim();
    if (!name) return;
    const target = joinPath(dir, name);
    void post
      .mkdir(target)
      .then(() => {
        setCreating(false);
        // 已创建 {name}
        setNotice(t('repo.picker.created', { name }));
        setNoticeErr(false);
        setDir(target);
      })
      .catch((e: Error) => {
        // 创建失败: {msg}
        setNotice(t('repo.picker.createFailed', { msg: e.message }));
        setNoticeErr(true);
      });
  };

  /** pick 模式：重命名确认（原 DirPicker 行为） */
  const confirmRename = (oldName: string, n: string) => {
    const name = n.trim();
    setRenaming(null);
    if (!name || name === oldName) return;
    void post
      .rename(joinPath(dir, oldName), joinPath(dir, name))
      .then(() => {
        // 已重命名 {from} → {to}
        setNotice(t('repo.picker.renamed', { from: oldName, to: name }));
        setNoticeErr(false);
        // 刷新当前目录
        void get.browse(dir).then(setData).catch(() => {});
      })
      .catch((e: Error) => {
        // 重命名失败: {msg}
        setNotice(t('repo.picker.renameFailed', { msg: e.message }));
        setNoticeErr(true);
      });
  };

  /** 最近项目列表（点击直接打开）→ 浏览器顶部插槽 */
  const recent = (
    <>
      {/* 最近项目（点击直接打开） */}
      {history.length > 0 && (
        <>
          {/* 最近项目（点击打开） */}
          <div className="dim small" style={{ marginBottom: 6 }}>{t('repo.recent.title')}</div>
          <div className={`list recent-list${showAllRecent ? ' expanded' : ''}`} style={{ maxWidth: 640, marginBottom: 12 }}>
            {(showAllRecent ? history.slice(0, RECENT_EXPANDED) : history.slice(0, RECENT_COLLAPSED)).map((h) => (
              <div
                key={historyEntryKey(h)}
                className={`recent-item${props.invalidPaths?.[historyEntryKey(h)] ? ' invalid' : ''}${rmMenu && historyEntryKey(rmMenu) === historyEntryKey(h) ? ' selected' : ''}`}
                title={
                  props.invalidPaths?.[historyEntryKey(h)]
                    // {path}（打不开，目录已删除或不是工作副本）
                    ? t('repo.recent.invalidTip', { path: `${h.path}${h.scope ? ` › ${h.scope}` : ''}` })
                    // {path}\n点击打开 · 右键删除
                    : t('repo.recent.itemTip', { path: `${h.path}${h.scope ? ` › ${h.scope}` : ''}` })
                }
                onClick={() => void openPath(historyOpenPath(h))}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setRmMenu({ x: e.clientX, y: e.clientY, path: h.path, scope: h.scope });
                }}
              >
                <span className={`badge ${h.type}`} style={{ fontSize: 9, padding: '0 5px' }}>
                  {h.type.toUpperCase()}
                </span>
                <span className="recent-path">{h.path}{h.scope ? ` › ${h.scope}` : ''}</span>
                {/* 悬浮显形的移除按钮：单击即移除（stopPropagation 防止触发本行的"点击打开"） */}
                <Tooltip
                  // 从最近项目中移除（不影响仓库本身）
                  content={t('repo.recent.removeTip')}
                >
                  <button
                    className={`recent-remove${props.invalidPaths?.[historyEntryKey(h)] ? ' always' : ''}`}
                    // 移除 {path}
                    aria-label={t('repo.recent.removeAria', { path: h.path })}
                    onClick={(e) => {
                      e.stopPropagation();
                      void post
                        .historyRemove(h.path, h.scope)
                        .then((r) => setHistory(r.items))
                        // 移除失败
                        .catch(() => props.onToast?.(t('repo.recent.removeFailed'), true));
                    }}
                  >
                    ×
                  </button>
                </Tooltip>
              </div>
            ))}
            {/* 超出折叠上限：点「…」展开到 15 项（再多靠滚动；展开后本行消失） */}
            {!showAllRecent && history.length > RECENT_COLLAPSED && (
              <Tooltip
                // 展开其余 {n} 个项目
                content={t('repo.recent.expandTip', { n: history.length - RECENT_COLLAPSED })}
              >
                <div
                  className="recent-more"
                  onClick={() => setShowAllRecent(true)}
                >
                  {/* …（{n} 条） */}
                  {t('repo.recent.expandCount', { n: history.length - RECENT_COLLAPSED })}
                </div>
              </Tooltip>
            )}
            {/* 最近项目右键菜单：删除 / 取消 */}
            {rmMenu && (
              <ContextMenu
                x={rmMenu.x}
                y={rmMenu.y}
                mask
                onClose={() => setRmMenu(null)}
                items={
                  // 失效项（已打不开）：只剩「删除」；正常项保留「取消」作为"什么都不做"的出口
                  props.invalidPaths?.[historyEntryKey(rmMenu)]
                    ? [
                        {
                          icon: '🗑',
                          // 删除
                          label: t('common.delete'),
                          danger: true,
                          action: () => {
                            const p = rmMenu.path;
                            void post
                              .historyRemove(p, rmMenu.scope)
                              .then((r) => setHistory(r.items))
                              // 删除失败
                              .catch(() => props.onToast?.(t('repo.recent.delFailed'), true));
                          },
                        },
                      ]
                    : [
                        {
                          icon: '🗑',
                          // 删除
                          label: t('common.delete'),
                          danger: true,
                          action: () => {
                            const p = rmMenu.path;
                            void post
                              .historyRemove(p, rmMenu.scope)
                              .then((r) => setHistory(r.items))
                              // 删除失败
                              .catch(() => props.onToast?.(t('repo.recent.delFailed'), true));
                          },
                        },
                        // 取消
                        { icon: '✕', label: t('common.cancel') },
                      ]
                }
              />
            )}
          </div>
        </>
      )}
    </>
  );

  const pick = props.pick;

  return (
    <>
      <DirBrowser
        dir={dir}
        data={data}
        error={error}
        onError={setError}
        onDirChange={(d) => {
          // 上翻 / 双击 `..` 也受限：超出下界时提示并留在当前目录
          if (props.pick?.rootDir && !isPathWithin(props.pick.rootDir, d)) {
            setError(t('repo.picker.outsideRoot'));
            return;
          }
          setAtThisPc(false);
          setDir(d);
        }}
        rootDir={pick?.rootDir}
        // Windows「此电脑」层：限制在某个根内浏览时不给（盘符之上不该可达）
        drives={pick?.rootDir ? [] : drives}
        atThisPc={atThisPc}
        onEnterThisPc={() => {
          setError('');
          setNotice('');
          setSvnBare(null);
          setAtThisPc(true);
        }}
        fileSelect={pick?.allowFiles ? { selected: pickedFile, onSelect: setPickedFile } : undefined}
        // 路径输入/拖入：打开模式走 openPath（识别/打开仓库）；pick 模式只做目录跳转
        onPathPicked={(p) => (pick ? jumpTo(p) : void openPath(p))}
        pathInput={{
          value: pathInput,
          onChange: setPathInput,
          // 输入完整项目路径后回车，或将文件夹拖入下方区域识别… / 输入完整目录路径后回车，或拖入文件夹切换目录…
          placeholder: pick ? t('repo.picker.pathPlaceholder') : t('repo.open.pathPlaceholder'),
          onSubmit: () => (pick ? jumpTo(pathInput) : void openPath(pathInput)),
          pickDir: !props.remote,
          // 📁 或将文件夹直接拖入此窗口，自动识别 SVN/Git 仓库 / 📁 或将文件夹直接拖入此窗口，切换到该目录
          hint: pick ? t('repo.picker.dropHint') : t('repo.open.dropHint'),
          // 打开（仅打开模式；pick 的选择动作在底部）
          extra: pick ? undefined : <button className="primary" onClick={() => void openPath(pathInput)}>{t('repo.open.openBtn')}</button>,
        }}
        // ——以下四项 pick 模式专用（原 DirPicker 的能力）——
        // 没有可进入的子文件夹就提示（有文件但无子目录时也算，文案已按此措辞）
        isEmpty={pick ? (d) => !d.entries.some((e) => e.isDir && e.name !== '..') : undefined}
        // 没有子文件夹（可新建文件夹，或直接选择当前目录）
        emptyText={pick ? t('repo.picker.noSubdir') : undefined}
        // {name}/\n双击进入 · 右键重命名
        tipFor={pick ? (e) => (e.isDir ? t('repo.picker.dirTip', { name: e.name }) : e.name) : undefined}
        onDirContextMenu={
          pick
            ? (e, name) => {
                e.preventDefault();
                setDirMenu({ x: e.clientX, y: e.clientY, name });
              }
            : undefined
        }
        ctxSelected={dirMenu?.name ?? null}
        rename={pick && renaming ? { name: renaming, onSubmit: confirmRename, onCancel: () => setRenaming(null) } : undefined}
        slots={{
          // 最近项目（点击直接打开）→ 浏览器顶部插槽（启动页用；「打开项目」弹窗与 pick 模式都不放——
          // 侧边栏已有且更全，用户定稿去掉）
          top: !pick && props.showRecents !== false ? recent : null,
          // 新建文件夹（行内输入，回车创建）——pick 模式（原 DirPicker 的工具栏）
          // 「此电脑」层没有可新建的目录
          toolbar: pick && !atThisPc ? (
            creating ? (
              <input
                autoFocus
                type="text"
                // 输入文件夹名称，回车创建
                placeholder={t('repo.picker.newPlaceholder')}
                style={{ width: 200, padding: '5px 10px', fontSize: 13 }}
                onChange={(ev) => {
                  const v = ev.currentTarget.value;
                  if (v.includes('/')) ev.currentTarget.value = v.replace(/[/\\]/g, '');
                }}
                onKeyDown={(ev) => {
                  if (isImeComposing(ev)) return;
                  if (ev.key === 'Enter') confirmCreate(ev.currentTarget.value);
                  if (ev.key === 'Escape') setCreating(false);
                }}
              />
            ) : (
              // 在当前位置新建文件夹 / 📁 新建文件夹
              <Tooltip content={t('repo.picker.newTip')}>
                <button className="mini primary" onClick={() => setCreating(true)}>{t('repo.picker.newFolder')}</button>
              </Tooltip>
            )
          ) : undefined,
          notice: pick ? (
            notice ? (
              <div
                className={noticeErr ? 'error' : 'small'}
                style={{
                  ...(noticeErr ? {} : { color: 'var(--ok)' }),
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                {noticeErr ? <IconErr /> : <IconOk />}
                <span style={{ flex: 1, minWidth: 0 }}>{notice}</span>
                {/* ×：关掉这条提示（用户实报：新建失败的错误条一直挂着没法消） */}
                <button className="mini" style={{ flexShrink: 0 }} title={t('common.close')} onClick={() => setNotice('')}>
                  ×
                </button>
              </div>
            ) : null
          ) : (
            <>
              {/* 「此电脑」层没有目录语义：识别条/进入按钮都按上一目录数据算，必须藏掉 */}
              {!atThisPc && svnBare && (
                <div className="repo-enter" style={{ marginBottom: 10 }}>
                  <span className="badge svn">SVN</span>
                  <span className="info" style={{ flex: 1 }}>
                    {/* 是 SVN 版本库存储目录（服务器数据，不能直接编辑）。 */}
                    <b>{baseName(svnBare)}</b> {t('repo.bare.isStore')}
                    {/* 请打开它的工作副本进行日常操作： */}
                    {' '}{t('repo.bare.openWcHint')}
                  </span>
                  <button
                    className="primary"
                    onClick={() => void openPath(`${svnBare.replace(/\/+$/, '')}-wc`)}
                  >
                    {/* 进入工作副本 {name} → */}
                    {t('repo.bare.enterWc', { name: `${baseName(svnBare)}-wc` })}
                  </button>
                </div>
              )}
              {(() => {
                // 「此电脑」层按上一目录的数据算识别条是错的：直接当作没有仓库
                const rp = atThisPc ? null : data?.repo;
                if (!rp) return null;
                return (
                  <div className="repo-enter">
                    <span className={`badge ${rp.type!}`}>{rp.type!.toUpperCase()}</span>
                    <span className="info">
                      {/* {root} — SVN/Git 工作副本 */}
                      {t('repo.open.wcLabel', { root: rp.root ?? '' })}
                      {/* 大仓库建议先进入子项目文件夹…（固定显示：进入当前浏览目录即操作范围） */}
                      <span className="dim small" style={{ display: 'block', marginTop: 2, lineHeight: 1.5 }}>
                        {t('repo.open.scopeHint')}
                      </span>
                    </span>
                    {/* 进入此仓库 → */}
                    <button className="primary" onClick={() => void enter()}>{t('repo.open.enterThis')}</button>
                  </div>
                );
              })()}
              {/* 不是版本库：允许把普通目录当「文件夹项目」打开（文件浏览/搜索/编辑，无版本控制） */}
              {!pick && !atThisPc && data && !data.repo && (
                <div className="repo-enter" style={{ marginBottom: 10 }}>
                  <span className="badge dir">DIR</span>
                  <span className="info">
                    {/* 此目录不是 SVN/Git 仓库，可作为文件夹项目打开 */}
                    {t('repo.folder.notRepo')}
                  </span>
                  <button className="primary" onClick={() => void enterAsFolder()}>{t('repo.folder.open')}</button>
                </div>
              )}
            </>
          ),
          // 底部：当前路径 + 「选择此目录」（选了文件时改为「选择此文件」）——pick 模式（打开模式无底部，靠外层 hideFoot）
          footer: pick ? (
            <div className="foot" style={{ margin: 0, padding: '12px 0 0' }}>
              {/* 当前: {path} / 已选文件：{name} / 「此电脑」层没有目录可选 */}
              <span className="dim small" style={{ flex: 1, wordBreak: 'break-all' }}>
                {atThisPc
                  ? t('repo.browser.pickDriveHint')
                  : pickedFile
                    ? t('repo.picker.fileSelected', { name: pickedFile })
                    : t('repo.picker.current', { path: dir })}
              </span>
              {/* 选择此目录 / 选择此文件（「此电脑」层先双击进盘） */}
              <button
                className="primary"
                disabled={atThisPc}
                onClick={() => pick.onPick(pickedFile ? joinPath(dir, pickedFile) : dir)}
              >
                {t(pickedFile ? 'repo.picker.chooseFile' : 'repo.picker.choose')}
              </button>
            </div>
          ) : undefined,
        }}
      />
      {/* pick 模式：目录右键菜单（重命名 / 取消） */}
      {pick && dirMenu && (
        <ContextMenu
          x={dirMenu.x}
          y={dirMenu.y}
          mask
          onClose={() => setDirMenu(null)}
          items={[
            {
              icon: '✏️',
              // 重命名
              label: t('repo.picker.rename'),
              action: () => setRenaming(dirMenu.name),
            },
            // 取消
            { icon: '✕', label: t('common.cancel') },
          ]}
        />
      )}
    </>
  );
}

/** 启动页（无仓库时全页显示） */
export function OpenView(props: {
  startDir: string;
  onOpened: (repo: RepoInfo) => void;
  onToast: (msg: string, err?: boolean) => void;
  /** 新建仓库并成功打开后通知（引导条等） */
  onCreatedRepo?: (repo: RepoInfo) => void;
  /** 打开「创建练习仓库」弹窗（由 app 注入全局 modal 动作） */
  onOpenPractice?: () => void;
  /** 远程共享访问：隐藏系统目录选择（服务端 localOnly） */
  remote?: boolean;
}) {
  const [showCreate, setShowCreate] = useState(false);
  const [showGet, setShowGet] = useState(false);
  // 练习仓库入口放在「新建仓库」弹窗里：先收起新建弹窗，再打开练习弹窗
  const openPractice = props.onOpenPractice;

  // 打开（新建/获取后）：自动进入该仓库；新建的额外回调整 onCreatedRepo（引导条）
  const openRepo = async (dir: string, notifyCreated: boolean) => {
    void post
      .open(dir)
      .then(async () => {
        const r = await get.info();
        if (r.type && r.root) {
          props.onOpened?.(r);
          if (notifyCreated) props.onCreatedRepo?.(r);
          // 已打开仓库: {root}
          else props.onToast?.(t('repo.open.opened', { root: r.root }));
        // 打开失败
        } else props.onToast?.(t('repo.open.failed'), true);
      })
      // 打开失败: {msg}
      .catch((e: Error) => props.onToast?.(t('repo.open.failedMsg', { msg: (e as Error).message }), true));
  };

  // 新建仓库成功后：自动打开（git=仓库目录；svn=xxx-wc 工作副本，由服务端返回）
  const onCreated = (dir: string) => {
    setShowCreate(false);
    void openRepo(dir, true);
  };
  // 获取仓库：发起器 + 认证失败引导框（与 ⋯ 菜单那条入口共用一套——发起后弹窗即关，任务在后台）
  const { start: startGet, auth: getAuth, closeAuth: closeGetAuth } = useGetRepoTask({
    onCreated: (dir) => void openRepo(dir, false),
    onToast: (m, err) => props.onToast?.(m, err),
  });

  return (
    <div className="open-wrap">
      <h1 style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <img src="/icon.png" width="30" height="30" alt="logo" style={{ borderRadius: 7 }} />
        {/* svn-git文件版本管理 */}
        {t('repo.home.title')}
      </h1>
      {/* 浏览并选择 SVN/Git 仓库目录 */}
      <div className="sub">{t('repo.home.sub')}</div>
      <div className="row" style={{ gap: 8, marginBottom: 10 }}>
        {/* ＋ 新建仓库（git init / SVN 建库）… */}
        <button className="primary" onClick={() => setShowCreate(true)}>{t('repo.home.newRepo')}</button>
        {/* ⬇ 获取仓库… */}
        <button className="primary" onClick={() => setShowGet(true)}>{t('repo.home.getRepo')}</button>
      </div>
      <OpenBrowser
        startDir={props.startDir}
        onOpened={props.onOpened}
        onToast={props.onToast}
        remote={props.remote}
      />
      {showCreate && (
        <CreateRepoDialog
          home={props.startDir}
          onClose={() => setShowCreate(false)}
          onCreated={onCreated}
          onOpenPractice={openPractice ? () => { setShowCreate(false); openPractice(); } : undefined}
        />
      )}
      {showGet && (
        <GetRepoDialog
          home={props.startDir}
          onClose={() => setShowGet(false)}
          onStart={startGet}
        />
      )}
      {/* 获取仓库的认证失败引导（获取弹窗已关，认证框在这里弹） */}
      {getAuth && <GetRepoAuthModal auth={getAuth} onClose={closeGetAuth} onToast={(m, err) => props.onToast?.(m, err)} />}
    </div>
  );
}

/** 打开项目模态框（**不放最近项目**——侧边栏已有且更全，用户定稿去掉；启动页 OpenView 保留） */
export function OpenModal(props: {
  startDir: string;
  /** 点开过但打不开的项目：路径 → 错误消息（这些项上常驻 ×，悬浮时显示同一条） */
  invalidPaths?: Record<string, string>;
  onOpened: (repo: RepoInfo) => void;
  onToast: (msg: string, err?: boolean) => void;
  onClose: () => void;
  /** 远程共享访问：隐藏系统目录选择（服务端 localOnly） */
  remote?: boolean;
}) {
  return (
    // 📂 打开项目
    <ModalShell title={t('repo.open.title')} width={600} closeIcon hideFoot onClose={props.onClose}>
      <OpenBrowser
        showRecents={false}
        startDir={props.startDir}
        invalidPaths={props.invalidPaths}
        onOpened={props.onOpened}
        onToast={props.onToast}
        remote={props.remote}
      />
    </ModalShell>
  );
}
