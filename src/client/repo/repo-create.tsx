/** 新建 / 获取仓库弹窗：新建仓库（CreateRepoDialog，git init / svnadmin create）+ 获取仓库（GetRepoDialog，git clone / svn checkout） */
import React, { useEffect, useState } from 'react';
import { post, get, type RepoCheck } from '../shared/api.js';
import { launchMagicFlight } from '../animations/index.js';
import { ModalShell } from '../ui/modal-shell.js';
import { IconDownload, IconPlus } from '../ui/icons.js';
import { PickDirModal } from './pick-dir.js';
import { SvnCredModal } from './svn-cred.js';
import { HelpNote, FormRow } from '../ui/ui.js';
import { ConfirmModal } from '../ui/prompt.js';
import { cmdOfRepo } from '../shared/cmd-preview.js';
import { runAction } from '../shared/vcs-action.js';
import { ResultLine } from '../ui/result-line.js';
import { Tooltip } from '../ui/tooltip.js';
import { joinPath, isImeComposing } from '../shared/utils.js';
import { formatSize } from '../shared/format-size.js';
import { useTasks, cancelTask } from '../shared/tasks.js';
import { findTaskByChan, TaskProgressBlock } from '../ui/task-progress.js';
import { t } from '../../shared/i18n/index.js';
import { useGitHubCred, GitHubCredBox } from './github-cred.js';
// ==================== 创建 / 克隆仓库 ====================

/** 「GitHub 仓库」类型创建后交给宿主继续的 GitHub 步骤参数（本地仓库已建好并打开后执行：
 *  宿主保存内联凭据 → 调 /api/github-create-repo 建远程仓库并设 origin） */
export interface GitHubSetupOpts {
  name: string;
  desc: string;
  isPrivate: boolean;
  /** 内联凭据（未存过/切换了凭据）：宿主先 gitAuthSave 再建远程；null = 用已存凭据 */
  cred: { user: string; token: string } | null;
}

export function CreateRepoDialog(props: {
  home?: string;
  onClose: () => void;
  /** 创建完成（本地仓库已建好）；github 有值 = 选的是「GitHub 仓库」类型，由宿主继续 GitHub 步骤 */
  onCreated: (dir: string, github?: GitHubSetupOpts) => void;
  /** 打开「创建练习仓库」弹窗（放在新建仓库流程里，避免分支弹窗出现无关入口） */
  onOpenPractice?: () => void;
}) {
  const [type, setType] = useState<'git' | 'svn' | 'github'>('git');
  const [dir, setDir] = useState(props.home ?? '');
  const [name, setName] = useState('');
  const [standard, setStandard] = useState(true); // svn 标准布局（trunk/branches/tags），默认勾选
  const [desc, setDesc] = useState(''); // GitHub 类型：仓库描述（可选）
  const [isPrivate, setIsPrivate] = useState(true); // GitHub 类型：默认私有（安全默认，防误公开）
  const cred = useGitHubCred(); // GitHub 类型：凭据（已存/内联填写，与「GitHub 新建仓库」弹窗共用）
  const [msg, setMsg] = useState('');
  const [msgErr, setMsgErr] = useState(false);
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(false); // 文件夹浏览选择器
  const [pending, setPending] = useState<RepoCheck | null>(null); // 二次确认数据（打开确认框）
  // 非空目录：默认只初始化，不自动提交现有文件（避免误传 41MB/敏感内容）；用户主动勾选才提交
  const [commitExisting, setCommitExisting] = useState(false);
  const [writeGitignore, setWriteGitignore] = useState(true);

  /** 浏览：以当前目录输入框为起点；路径不存在时提示，不打开浏览窗 */
  const openPicker = () => {
    const p = dir.trim();
    if (!p) {
      setPicker(true);
      return;
    }
    void get
      .browse(p)
      .then(() => setPicker(true))
      .catch(() => {
        setMsg(t('repo.pathNotExist', { path: p }));
        setMsgErr(true);
      });
  };

  const submit = () => {
    if (!dir.trim() || !name.trim()) {
      // 请填写目录和名称
      setMsg(t('repo.create.needDirName'));
      setMsgErr(true);
      return;
    }
    // GitHub 类型：内联凭据必填（没填就不去建远程；用已存凭据时不用填）
    if (type === 'github' && cred.mode === 'input' && (!cred.user.trim() || !cred.token)) {
      // 请填写用户名和 Token
      setMsg(t('repo.githubCreate.needCred'));
      setMsgErr(true);
      return;
    }
    setBusy(true);
    // 前置风险检测（目标已存在 / 位于仓库内），成功后弹二次确认。本地部分 github 与 git 同款（git init）
    void post
      .repoCheck(type === 'svn' ? 'svn' : 'git', dir.trim(), name.trim())
      .then((r) => setPending(r))
      .catch((e) => {
        setMsg((e as Error).message);
        setMsgErr(true);
      })
      .finally(() => setBusy(false));
  };

  // 二次确认后执行创建
  const doCreate = () => {
    setPending(null);
    setBusy(true);
    void runAction(
      // GitHub 类型的本地部分与 git 相同（git init）；远程仓库由宿主在项目打开后继续创建
      () =>
        post.repoCreate(type === 'svn' ? 'svn' : 'git', dir.trim(), name.trim(), '', standard, undefined, '', 0, {
          commitExisting: type !== 'svn' && commitExisting,
          writeGitignore,
        }),
      (m, err) => {
        setMsg(m);
        setMsgErr(Boolean(err));
      },
      // 打开服务端返回的仓库路径（git=目标目录；svn=xxx-wc 工作副本），没返回时兜底拼路径；
      // GitHub 类型带上后续步骤参数（宿主建远程并设 origin）
      (r) =>
        props.onCreated(
          r.repoDir ?? `${dir.trim().replace(/\/$/, '')}/${name.trim()}`,
          type === 'github'
            ? {
                name: name.trim(),
                desc: desc.trim(),
                isPrivate,
                cred: cred.mode === 'input' ? { user: cred.user.trim(), token: cred.token } : null,
              }
            : undefined
        )
    ).finally(() => setBusy(false));
  };

  return (
    <ModalShell
      icon={<IconPlus size={16} />}
      // 新建仓库
      title={t('repo.create.title')}
      onClose={props.onClose}
      width={540}
      foot={
        <>
          {/* 关闭 */}
          <button onClick={props.onClose}>{t('common.close')}</button>
          <button
            className="primary"
            disabled={busy}
            onClick={submit}
            title={
              `${
                type === 'svn'
                  ? (cmdOfRepo('svn', 'create', { dir: `${dir.trim()}/${name.trim() || '…'}` }) ?? '')
                  : (cmdOfRepo('git', 'init', { dir: `${dir.trim()}/${name.trim() || '…'}` }) ?? '')
              }`
            }
          >
            {/* 创建中… / 创建 */}
            {busy ? t('repo.create.creating') : t('repo.create.create')}
          </button>
        </>
      }
    >
      <HelpNote>
        {/* 两种方式：Git 仓库 = 在本地目录初始化新仓库（git init）；SVN 仓库 = 用 svnadmin 创建本地仓库，默认创建标准布局（trunk / branches / tags）并检出 trunk 作为工作副本（目录名 + "-wc"）。 */}
        {t('repo.create.help')}
      </HelpNote>
      {/* 不想从空仓库开始：直接生成一个预置分支/远程/冲突场景的练习仓库 */}
      {props.onOpenPractice && (
        <div className="row" style={{ marginTop: 10, gap: 8 }}>
          <span className="dim small">{t('repo.practice.createHint')}</span>
          <Tooltip content={t('repo.practice.createEntryTip')}>
            <button className="mini" onClick={props.onOpenPractice}>
              {/* 🧪 练习仓库… */}
              {t('repo.practice.createEntry')}
            </button>
          </Tooltip>
        </div>
      )}
      <div style={{ marginTop: 12 }} />
      <div className="row" style={{ marginBottom: 12, gap: 6 }}>
        {(
          [
            // Git 仓库 (init)
            ['git', t('repo.create.typeGit')],
            // GitHub 仓库（本地 git init + GitHub 建远程仓库）
            ['github', t('repo.create.typeGithub')],
            // SVN 仓库（svnadmin）
            ['svn', t('repo.create.typeSvn')],
          ] as const
        ).map(([k, label]) => (
          <button key={k} className={`mini ${type === k ? 'primary' : ''}`} onClick={() => setType(k)}>
            {label}
          </button>
        ))}
      </div>
      {/* 所在目录（父目录路径） */}
      <FormRow label={t('repo.parentDir')}>
        <div className="row" style={{ gap: 8 }}>
          <input type="text" placeholder="/home/me/projects" value={dir} onChange={(e) => setDir(e.target.value)} style={{ flex: 1 }} />
          {/* 打开文件夹浏览（可新建/重命名文件夹） */}
          <Tooltip content={t('repo.browseTip')}>
            <button className="mini tool-btn" onClick={openPicker}>
              {/* 📂 浏览 */}
              {t('repo.browse')}
            </button>
          </Tooltip>
        </div>
      </FormRow>
      {/* 仓库名称 */}
      <FormRow label={t('repo.create.name')}>
        <input
          type="text"
          placeholder="my-project"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === 'Enter') submit();
          }}
        />
      </FormRow>
      <div className="dim small" style={{ whiteSpace: 'pre-line' }}>
        {(() => {
          // 同获取仓库弹窗：分隔符按「所在目录」的形态统一（避免 `D:\x/new-repo` 这种混用）
          const base = joinPath(dir, name.trim() || '…');
          // 将创建：Git 仓库 {path}\ngit init 创建，创建后自动打开
          if (type === 'git') return t('repo.create.previewGit', { path: base });
          // 将创建：GitHub 仓库 {name}（本地目录 {path}）\n本地 git init 后自动在 GitHub 创建同名远程仓库并设为 origin，创建后自动打开
          if (type === 'github') return t('repo.create.previewGithub', { path: base, name: name.trim() || '…' });
          // 将创建：SVN 版本库 {path}（服务器存储，不能直接编辑）\n并检出工作副本 {wc}（创建后自动打开；日常编辑、添加、提交都在工作副本进行）
          return t('repo.create.previewSvn', { path: base, wc: `${base}-wc` });
        })()}
      </div>
      {/* SVN 标准布局选项（默认勾选，非标准布局仓库分支管理受限） */}
      {type === 'svn' && (
        <>
          <label className="row" style={{ gap: 6, marginTop: 8, cursor: 'pointer' }}>
            <input type="checkbox" checked={standard} onChange={(e) => setStandard(e.target.checked)} />
            {/* 创建标准布局（trunk / branches / tags），工作副本检出 trunk */}
            <span className="small">{t('repo.create.standard')}</span>
          </label>
          {!standard && (
            <div className="small" style={{ color: 'var(--warn)', marginTop: 4 }}>
              {/* ⚠ 不创建标准布局：分支 / 标签管理将不可用（后续无法自动创建分支和标签） */}
              {t('repo.create.standardWarn')}
            </div>
          )}
        </>
      )}
      {/* GitHub 类型专用：描述 / 公开私有 / 凭据（建远程仓库用；本地部分与 git 相同） */}
      {type === 'github' && (
        <>
          <FormRow label={t('repo.githubCreate.desc')}>
            <input type="text" value={desc} onChange={(e) => setDesc(e.target.value)} />
          </FormRow>
          <FormRow label={t('repo.githubCreate.visibility')}>
            <div className="row" style={{ gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
              {/* display:flex 必须 inline：.form-row label 的 display:block 会压过 .row，否则 gap 不生效 */}
              <label className="row" style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer', marginBottom: 0 }}>
                <input type="radio" checked={isPrivate} onChange={() => setIsPrivate(true)} />
                {/* 私有 */}
                <span>{t('repo.githubCreate.private')}</span>
                {/* 仅自己可见 */}
                <span className="dim small">{t('repo.githubCreate.privateHint')}</span>
              </label>
              <label className="row" style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer', marginBottom: 0 }}>
                <input type="radio" checked={!isPrivate} onChange={() => setIsPrivate(false)} />
                {/* 公开 */}
                <span>{t('repo.githubCreate.public')}</span>
                {/* 所有人可见 */}
                <span className="dim small">{t('repo.githubCreate.publicHint')}</span>
              </label>
            </div>
          </FormRow>
          <GitHubCredBox cred={cred} onEnter={submit} />
        </>
      )}
      <ResultLine msg={msg} err={msgErr} />
      {/* 二次确认：目标路径 + 命令 + 风险检测 */}
      {pending && (
        <ConfirmModal
          // 确认创建仓库？
          title={t('repo.create.confirmTitle')}
          message={
            <>
              {/* 目标路径：{path} */}
              <div>{t('repo.confirm.target', { path: pending.target })}</div>
              {/* 将执行：git init 初始化仓库（命令预览见按钮） / 将执行：svnadmin create 创建版本库 + 检出工作副本（命令预览见按钮） */}
              <div>{type === 'svn' ? t('repo.create.willRunSvn') : t('repo.create.willRunGit')}</div>
              {type === 'github' && (
                <div style={{ marginTop: 4 }}>
                  {/* 同时将在 GitHub 上创建同名远程仓库 {name} 并设为 origin */}
                  {t('repo.create.willRunGithub', { name: name.trim() })}
                </div>
              )}
              {pending.inRepo && (
                <div style={{ color: 'var(--warn)', marginTop: 6 }}>
                  {/* ⚠ 目标位于 {type} 仓库内（{root}）——在其内部创建会成为外层仓库的未版本化内容，状态/数据可能错乱 */}
                  {t('repo.create.inRepoTip', { type: pending.inRepo.type.toUpperCase(), root: pending.inRepo.root })}
                </div>
              )}
              {pending.existsNonEmpty && (
                <div style={{ color: 'var(--warn)', marginTop: 6 }}>
                  {/* ⚠ 目标目录已存在且非空（{target}）——可能已有仓库/文件，继续创建可能失败或产生嵌套 */}
                  {t('repo.create.existsTip', { target: pending.target })}
                </div>
              )}
              {pending.preview && (
                <div style={{ marginTop: 8, borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                  <div className="small">
                    {t('repo.create.previewFiles', {
                      n: pending.preview.files,
                      size: formatSize(pending.preview.bytes) || '0 B',
                    })}
                  </div>
                  {pending.preview.sensitive.length > 0 && (
                    <div className="small" style={{ color: 'var(--err)', marginTop: 4 }}>
                      {t('repo.create.previewSensitive', {
                        items: pending.preview.sensitive.join('、'),
                      })}
                    </div>
                  )}
                  {pending.preview.large.length > 0 && (
                    <div className="small" style={{ color: 'var(--warn)', marginTop: 4 }}>
                      {t('repo.create.previewLarge', {
                        items: pending.preview.large.join('、'),
                      })}
                    </div>
                  )}
                  {pending.preview.hasCommit ? (
                    <div className="small" style={{ color: 'var(--warn)', marginTop: 6 }}>
                      {t('repo.create.hasCommit')}
                    </div>
                  ) : (
                    type !== 'svn' &&
                    !pending.onlyGit &&
                    pending.preview.files > 0 && (
                      <>
                        <label className="row small" style={{ gap: 6, marginTop: 6, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={commitExisting}
                            onChange={(e) => setCommitExisting(e.target.checked)}
                          />
                          {t('repo.create.commitExisting')}
                        </label>
                        {commitExisting && !pending.preview.hasGitignore && (
                          <label className="row small" style={{ gap: 6, marginTop: 4, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={writeGitignore}
                              onChange={(e) => setWriteGitignore(e.target.checked)}
                            />
                            {t('repo.create.writeGitignore')}
                          </label>
                        )}
                      </>
                    )
                  )}
                </div>
              )}
            </>
          }
          // 确认创建
          confirmLabel={t('repo.create.confirm')}
          confirmCmd={
            type === 'svn'
              ? (cmdOfRepo('svn', 'create', { dir: pending.target }) ?? '')
              : (cmdOfRepo('git', 'init', { dir: pending.target }) ?? '')
          }
          onConfirm={doCreate}
          onCancel={() => setPending(null)}
        />
      )}
      {/* 目录选择（与「打开项目」共用的目录浏览器）：新建/重命名，确定填充所在目录 */}
      {picker && (
        <PickDirModal
          // 📂 选择所在目录
          title={t('repo.pickDirTitle')}
          startDir={dir.trim() || props.home || ''}
          onPick={(p) => {
            setDir(p);
            setPicker(false);
          }}
          onClose={() => setPicker(false)}
        />
      )}
    </ModalShell>
  );
}

/** 获取仓库：Git 克隆 / SVN 检出（成员从服务器/远程获取工作副本，不是新建） */
/** 获取参数（过了二次确认后交给调用方发起后台任务） */
export interface GetRepoParams {
  type: 'git' | 'svn';
  dir: string;
  name: string;
  url: string;
  /** 标签检出（git）：完整引用（如 refs/tags/v1），避免与同名分支混淆 */
  ref?: string;
  /** 浅克隆深度（1 = 仅该标签版本，不拉历史） */
  depth?: number;
  /** ref 的检出方式：tag 用 detach，分支用 branch（默认按 ref 判断） */
  checkout?: 'detach' | 'branch';
  /** 检出模式：clone（默认）/ worktree（Git 共享当前仓库 .git） */
  mode?: 'clone' | 'worktree';
  /** worktree 模式：在哪个工作副本里执行（当前仓库根） */
  repoRoot?: string;
  /** SVN 临时凭据（获取前/认证失败后弹框填写；只本次用、后端不落盘） */
  svnCred?: { username: string; password: string };
  /** 获取成功后把 svnCred 保存为默认 SVN 账号（用户勾选时） */
  saveSvnCred?: boolean;
  /** Git 本次临时使用的凭据与保存方式（未填 = 用全局凭据） */
  gitCred?: { username: string; password: string; saveAs: 'none' | 'project' | 'global' };
  /** 任务标题覆盖（标签检出显示「检出标签 · v1」） */
  title?: string;
}

export function GetRepoDialog(props: {
  home?: string;
  /** 预填地址 / 本地名称（「我的 GitHub 仓库」列表选中一个仓库时传入，省得手输） */
  initialUrl?: string;
  initialName?: string;
  /** 预填落地目录（迁移导入结果页的「克隆」按钮传当前选择的根目录） */
  initialDir?: string;
  onClose: () => void;
  /** 点「获取」并通过二次确认：把参数交给调用方发起**后台任务**，本弹窗随即关闭。
   *  任务活在 shared/tasks 的 store 里（顶栏沙漏看进度/取消、完成自动打开、失败进铃铛），
   *  认证失败也由调用方弹认证框并重试——所以这里不再持有任何任务状态。 */
  onStart: (p: GetRepoParams) => number;
}) {
  const [type, setType] = useState<'git' | 'svn'>('git');
  const [url, setUrl] = useState(props.initialUrl ?? '');
  const [dir, setDir] = useState(props.initialDir ?? props.home ?? '');
  const [name, setName] = useState(props.initialName ?? '');
  const [msg, setMsg] = useState('');
  const [msgErr, setMsgErr] = useState(false);
  /** 全局 Git 凭据（显示用；不显示令牌本体） */
  const [globalUser, setGlobalUser] = useState('');
  /** 认证身份：global = 用全局凭据；other = 本次临时填写的账号 */
  const [credMode, setCredMode] = useState<'global' | 'other'>('global');
  const [credUser, setCredUser] = useState('');
  const [credToken, setCredToken] = useState('');
  /** 临时账号克隆成功后的保存方式（默认存为项目专用，不碰全局） */
  const [saveAs, setSaveAs] = useState<'none' | 'project' | 'global'>('project');
  /** 前置检测中（repoCheck——几百毫秒）：按钮禁用 +「获取中…」文案 */
  const [checkBusy, setCheckBusy] = useState(false);
  /** 获取前认证预检进行中（账号框里的「获取」按钮显示「验证中…」并禁用） */
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [picker, setPicker] = useState(false);
  /** 二次确认数据（SVN 时附带本次临时凭据；Git 时附带临时账号与保存方式） */
  const [pending, setPending] = useState<
    (RepoCheck & {
      cred?: { username: string; password: string };
      save?: boolean;
      gitCred?: GetRepoParams['gitCred'];
    }) | null
  >(null);
  /** SVN 账号预弹框：工具配置和系统凭据缓存都没有账号时弹出（认证失败后的重试框在任务侧，见 get-repo-task）。
   *  error = 预检失败原因（账号不对/没权限），直接显示在框里，不用等跑一次检出 */
  const [svnAsk, setSvnAsk] = useState<{ user: string; error?: string } | null>(null);

  // 全局 Git 凭据（显示「使用全局凭据（账号）」；令牌不回显）
  useEffect(() => {
    get
      .gitAuth()
      .then((r) => setGlobalUser(r.username ?? ''))
      .catch(() => {});
  }, []);

  /** 本表单选择的 Git 临时凭据（null = 用全局） */
  const gitCredValue = (): GetRepoParams['gitCred'] | undefined => {
    if (credMode !== 'other' || !credUser.trim() || !credToken) return undefined;
    return { username: credUser.trim(), password: credToken, saveAs };
  };

  /** 获取任务与进度：确认获取后弹窗不关，切到进度视图（taskId 非空）；完成后宿主关闭并打开项目 */
  const [taskId, setTaskId] = useState<number | null>(null);
  const [taskTarget, setTaskTarget] = useState('');
  const tasks = useTasks();
  /** 按目标路径（chan）匹配任务：认证失败后重试会产生新任务，同样能接上进度 */
  const task = taskId == null ? undefined : findTaskByChan(tasks, taskTarget);

  /** 浏览：以当前目录输入框为起点；路径不存在时提示，不打开浏览窗 */
  const openPicker = () => {
    const p = dir.trim();
    if (!p) {
      setPicker(true);
      return;
    }
    void get
      .browse(p)
      .then(() => setPicker(true))
      .catch(() => {
        setMsg(t('repo.pathNotExist', { path: p }));
        setMsgErr(true);
      });
  };

  /** 前置风险检测 → 二次确认；cred/save 是 SVN 弹框里填的账号与「保存为默认」勾选，
   *  gitCred 是 Git「使用其他账号」填的临时凭据与保存方式 */
  const checkAndConfirm = (
    cred?: { username: string; password: string },
    save = false,
    gitCred?: GetRepoParams['gitCred'],
  ) => {
    setCheckBusy(true);
    void post
      .repoCheck(type, dir.trim(), name.trim(), url.trim())
      .then((r) => setPending({ ...r, cred, save, gitCred }))
      .catch((e) => {
        setMsg((e as Error).message);
        setMsgErr(true);
      })
      .finally(() => setCheckBusy(false));
  };

  /** 远程仓库地址（含 git 的 scp 形式）；本地路径 / file:// 不需要认证预检 */
  const isRemoteUrl = (u: string): boolean => {
    if (!u || /^file:/i.test(u)) return false;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) return true;
    return /^[^@\s/]+@[^:\s/]+:/.test(u);
  };

  /** 获取前预检：账号密码/权限通过才弹「确认获取」；失败直接提示，不再弹一次没用的确认框
   *  （用户要求：确认框之前就把账号问题解决掉）。
   *  cred 为空 = 用已保存的配置账号（匿名获取也走这里）。 */
  const verifyThenConfirm = (
    cred?: { username: string; password: string },
    save = false,
    presetUser = '',
    gitCred?: GetRepoParams['gitCred'],
  ) => {
    let began = false;
    // 验证期间先清掉上一次的失败原因（弹窗里的错误条已手动关闭/开始输入时也会先消失；
    // 这样这次再失败时 props.error 从「无 → 有」变化，能重新显示出来）
    setSvnAsk((cur) => (cur ? { ...cur, error: undefined } : cur));
    setVerifyBusy(true);
    setCheckBusy(true);
    // Git 用表单里的临时凭据（「使用其他账号」）预检；没填则用全局
    const verifyCred =
      type === 'git'
        ? gitCred
          ? { username: gitCred.username, password: gitCred.password }
          : undefined
        : cred;
    void post
      .verifyRemote(type, url.trim(), verifyCred)
      .then((v) => {
        if (v.ok) {
          began = true;
          setSvnAsk(null);
          checkAndConfirm(cred, save, gitCred); // 内部自己管理 checkBusy
          return;
        }
        if (v.code === 'AUTH' && type === 'svn') {
          // 认证/权限问题：留在（或弹出）账号框并显示原因，不弹确认框
          setSvnAsk({ user: cred?.username ?? presetUser, error: v.message ?? t('srv.verifyAuthFailed') });
        } else {
          // 地址不可达 / 服务器错误（或 Git 凭据问题）：弹账号框没用，表单里直接报
          setSvnAsk(null);
          setMsg(v.message ?? t('srv.verifyConnectFailed'));
          setMsgErr(true);
        }
      })
      .catch((e: Error) => {
        setMsg(e.message);
        setMsgErr(true);
      })
      .finally(() => {
        setVerifyBusy(false);
        if (!began) setCheckBusy(false);
      });
  };

  const submit = () => {
    if (!url.trim()) {
      // 请填写地址（URL）
      setMsg(t('repo.get.needUrl'));
      setMsgErr(true);
      return;
    }
    if (!dir.trim() || !name.trim()) {
      // 请填写目标和名称
      setMsg(t('repo.get.needTargetName'));
      setMsgErr(true);
      return;
    }
    if (!isRemoteUrl(url.trim())) {
      // 本地路径 / file://：不需要认证预检，直接二次确认（仍带上用户选的临时凭据与保存方式）
      checkAndConfirm(undefined, false, gitCredValue());
      return;
    }
    // SVN（网络仓库）：先查有没有可用身份——工具配置和 svn 官方凭据缓存都为空才预弹账号框；
    // 有任一 → 先用它做认证预检，通过才弹确认框
    if (type === 'svn') {
      setCheckBusy(true);
      void get
        .svnIdentity(url.trim())
        .then((id) => {
          setCheckBusy(false);
          if (!id.config && !id.cache) setSvnAsk({ user: '' });
          else verifyThenConfirm(undefined, false, id.config?.username ?? id.cache?.username ?? '');
        })
        .catch(() => {
          setCheckBusy(false);
          verifyThenConfirm();
        });
      return;
    }
    // Git：用表单选择的账号（未选 = 全局）先验证；没有凭据时公开仓库也能通过，私有仓库失败直接在表单提示
    verifyThenConfirm(undefined, false, '', gitCredValue());
  };

  /** 二次确认通过 → 发起后台任务并**留在弹窗内显示进度**（任务仍在 shared/tasks 里：
   *  完成后宿主会关闭弹窗并打开项目；失败时留在本弹窗可返回修改/重试）。 */
  const startGet = () => {
    const cred = pending?.cred;
    const save = pending?.save;
    setPending(null);
    setMsg('');
    setMsgErr(false);
    setTaskTarget(joinPath(dir.trim(), name.trim()));
    const id = props.onStart({
      type,
      dir: dir.trim(),
      name: name.trim(),
      url: url.trim(),
      svnCred: cred,
      saveSvnCred: save,
      gitCred: pending?.gitCred,
    });
    setTaskId(id);
  };

  // 结果行只承载表单校验消息（任务的结果不在这儿显示——弹窗已经关了）
  const showMsg = msg;
  const showErr = msgErr;

  // ── 进度视图：确认获取后留在本弹窗显示阶段/百分比/速度/已用时间 ──
  if (taskId != null) {
    const running = task?.status === 'running';
    return (
      <ModalShell
        icon={<IconDownload size={16} />}
        title={t('repo.get.progressTitle', { name: name.trim() })}
        onClose={props.onClose}
        width={540}
        closeIcon
        foot={
          running || !task ? (
            <>
              {/* 关闭弹窗但任务继续跑（顶栏沙漏可看进度/取消） */}
              <button onClick={props.onClose}>{t('repo.get.progressBg')}</button>
              <button
                className="danger"
                onClick={() => {
                  if (task) cancelTask(task.id);
                }}
              >
                {t('repo.get.progressCancel')}
              </button>
            </>
          ) : (
            <>
              <button
                className="mini"
                onClick={() => {
                  setTaskId(null);
                  setTaskTarget('');
                }}
              >
                {t('repo.get.progressBack')}
              </button>
              <button className="primary" onClick={props.onClose}>
                {t('common.close')}
              </button>
            </>
          )
        }
      >
        <div className="dim small mono" style={{ marginBottom: 10, wordBreak: 'break-all' }}>
          {url.trim()} → {taskTarget}
        </div>
        {running || !task ? (
          <TaskProgressBlock task={task} runningLabel={t('repo.get.progressRunning')} />
        ) : task.status === 'done' ? (
          <div className="small" style={{ color: 'var(--ok)' }}>
            {t('repo.get.progressDone')}
            {task.message ? `：${task.message}` : ''}
          </div>
        ) : (
          <div className="small" style={{ color: 'var(--err)', wordBreak: 'break-all' }}>
            {t('repo.get.progressFailed')}
            {task.message ? `：${task.message}` : task.status === 'cancelled' ? `：${t('repo.get.progressCancelled')}` : ''}
          </div>
        )}
      </ModalShell>
    );
  }

  return (
    <ModalShell
      icon={<IconDownload size={16} />}
      // 获取仓库
      title={t('repo.get.title')}
      onClose={props.onClose}
      width={540}
      closeIcon
      foot={
        <>
          {/* 关闭：表单还没提交，关掉就是放弃填写（没有任务需要处理——任务归顶栏） */}
          <button onClick={props.onClose}>{t('common.close')}</button>
          <button
            className="primary"
            disabled={checkBusy}
            onClick={submit}
            title={
              `${
                type === 'git'
                  ? (cmdOfRepo('git', 'clone', { url: url.trim() || '…', dir: joinPath(dir, name.trim() || '…') }) ?? '')
                  : (cmdOfRepo('svn', 'checkout', { url: url.trim() || '…', dir: joinPath(dir, name.trim() || '…') }) ?? '')
              }`
            }
          >
            {/* 获取中… / 获取 */}
            {checkBusy ? t('repo.get.getting') : t('repo.get.get')}
          </button>
        </>
      }
    >
      <HelpNote>
        {/* 两种方式：Git 克隆 = git clone（从地址复制一份到本地）；SVN 检出 = svn checkout（从服务器获取工作副本，目标目录即本地名称）。 */}
        {t('repo.get.help')}
      </HelpNote>
      <div style={{ marginTop: 12 }} />
      <div className="row" style={{ marginBottom: 12, gap: 6 }}>
        {(
          [
            // Git 克隆
            ['git', t('repo.get.typeGit')],
            // SVN 检出
            ['svn', t('repo.get.typeSvn')],
          ] as const
        ).map(([k, label]) => (
          <button key={k} className={`mini ${type === k ? 'primary' : ''}`} onClick={() => setType(k)}>
            {label}
          </button>
        ))}
      </div>
      {/* 地址（URL） */}
      <FormRow label={t('repo.get.url')}>
        <input
          type="text"
          placeholder={type === 'git' ? 'https://github.com/xxx/repo.git' : 'http://192.168.0.30:8080/software2/projects/xxx/trunk'}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
      </FormRow>
      {/* 所在目录（父目录路径） */}
      <FormRow label={t('repo.parentDir')}>
        <div className="row" style={{ gap: 8 }}>
          <input type="text" placeholder="/home/me/projects" value={dir} onChange={(e) => setDir(e.target.value)} style={{ flex: 1 }} />
          {/* 打开文件夹浏览（可新建/重命名文件夹） */}
          <Tooltip content={t('repo.browseTip')}>
            <button className="mini tool-btn" onClick={openPicker}>
              {/* 📂 浏览 */}
              {t('repo.browse')}
            </button>
          </Tooltip>
        </div>
      </FormRow>
      {/* 本地名称（工作副本名） */}
      <FormRow label={t('repo.get.localName')}>
        <input
          type="text"
          placeholder="my-project"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === 'Enter') submit();
          }}
        />
      </FormRow>
      {/* 认证身份（Git）：默认用全局凭据；也可以本次临时换账号，克隆成功后按选择保存 */}
      {type === 'git' && (
        <FormRow label={t('repo.get.authLabel')}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
              <input
                type="radio"
                checked={credMode === 'global'}
                onChange={() => setCredMode('global')}
                style={{ width: 'auto' }}
              />
              <span className="small">
                {globalUser ? t('repo.get.authGlobalUser', { user: globalUser }) : t('repo.get.authGlobalNone')}
              </span>
            </label>
            <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
              <input
                type="radio"
                checked={credMode === 'other'}
                onChange={() => setCredMode('other')}
                style={{ width: 'auto' }}
              />
              <span className="small">{t('repo.get.authOther')}</span>
            </label>
            {credMode === 'other' && (
              <div style={{ marginLeft: 22, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <input
                  type="text"
                  placeholder={t('repo.get.authUser')}
                  value={credUser}
                  onChange={(e) => setCredUser(e.target.value)}
                />
                <input
                  // Token 明文显示（用户定稿）
                  type="text"
                  className="mono"
                  placeholder={t('repo.get.authToken')}
                  value={credToken}
                  onChange={(e) => setCredToken(e.target.value)}
                />
                <div className="small" style={{ marginTop: 2 }}>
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
          </div>
        </FormRow>
      )}
      <div className="dim small" style={{ whiteSpace: 'pre-line' }}>
        {(() => {
          // 分隔符按「所在目录」的形态统一（joinPath）：Windows 上父目录是反斜杠、这里又按 `/` 拼，
          // 会预览成 `D:\gitProjects/snow-apps`（用户实报的混用分隔符）
          const base = joinPath(dir, name.trim() || '…');
          const u = url.trim() || '…';
          // 将克隆：{url} → {path}\ngit clone 后自动打开
          if (type === 'git') return t('repo.get.previewGit', { url: u, path: base });
          // 将检出：{url} → {path}\nsvn checkout 后自动打开（SVN 建议检出 trunk 或目标分支/标签）
          return t('repo.get.previewSvn', { url: u, path: base });
        })()}
      </div>
      <ResultLine msg={showMsg} err={showErr} />
      {/* 二次确认：目标路径 + 命令 + 风险检测 */}
      {pending && (
        <ConfirmModal
          // 确认获取仓库？
          title={t('repo.get.confirmTitle')}
          message={
            <>
              {/* 目标路径：{path} */}
              <div>{t('repo.confirm.target', { path: pending.target })}</div>
              {/* 将执行：git clone {url}（命令预览见按钮） / 将执行：svn checkout {url}（命令预览见按钮） */}
              <div>{type === 'git' ? t('repo.get.willRunGit', { url: url.trim() }) : t('repo.get.willRunSvn', { url: url.trim() })}</div>
              {pending.inRepo && (
                <div style={{ color: 'var(--warn)', marginTop: 6 }}>
                  {/* ⚠ 目标位于 {type} 仓库内（{root}）——检出的文件会成为外层仓库的未版本化内容，状态/数据可能错乱 */}
                  {t('repo.get.inRepoTip', { type: pending.inRepo.type.toUpperCase(), root: pending.inRepo.root })}
                </div>
              )}
              {pending.existsNonEmpty && (
                <div style={{ color: 'var(--warn)', marginTop: 6 }}>
                  {/* ⚠ 目标目录已存在且非空（{target}）——克隆/检出到非空目录会失败，可能已有仓库/文件 */}
                  {t('repo.get.existsTip', { target: pending.target })}
                </div>
              )}
            </>
          }
          // 确认获取
          confirmLabel={t('repo.get.confirm')}
          confirmCmd={
            type === 'git'
              ? (cmdOfRepo('git', 'clone', { url: url.trim(), dir: pending.target }) ?? '')
              : (cmdOfRepo('svn', 'checkout', { url: url.trim(), dir: pending.target }) ?? '')
          }
          // 确认获取：先放飞行线（从本按钮飞向顶栏沙漏），再发起后台获取任务（弹窗随即关闭）
          onConfirm={(e) => {
            launchMagicFlight(e.currentTarget.getBoundingClientRect());
            startGet();
          }}
          onCancel={() => setPending(null)}
        />
      )}
      {/* SVN 账号（获取前预弹）：提交后**先验证**——不通过留在框内报错，通过才进「确认获取」 */}
      {svnAsk && (
        <SvnCredModal
          username={svnAsk.user}
          error={svnAsk.error}
          verifying={verifyBusy}
          allowAnonymous
          onAnonymous={() => verifyThenConfirm()}
          onSubmit={(cred, save) => verifyThenConfirm(cred, save)}
          onClose={() => setSvnAsk(null)}
        />
      )}
      {/* 目录选择（与「打开项目」共用的目录浏览器）：选择所在目录 */}
      {picker && (
        <PickDirModal
          // 📂 选择所在目录
          title={t('repo.pickDirTitle')}
          startDir={dir.trim() || props.home || ''}
          onPick={(p) => {
            setDir(p);
            setPicker(false);
          }}
          onClose={() => setPicker(false)}
        />
      )}
    </ModalShell>
  );
}
