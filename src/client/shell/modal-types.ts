/** 全局弹窗状态类型（App 根组件 / 顶部工具栏 / ModalHost 共用） */
import type React from 'react';

/** 全局弹窗状态（App 根组件 / 顶部工具栏共用） */
export type Modal =
  | { type: 'commit'; paths: string[] }
  | { type: 'commit-select'; dir: string; dirLabel: string; items: { path: string; code: string; isDir: boolean }[]; checked?: string[]; stagedOnly?: string[]; msg?: string; nestedWcDirs?: string[] }
  /** SVN 信息（仓库信息 + 当前身份，认证失败时也自动弹出） */
  | { type: 'svn-info' }
  | { type: 'open'; startDir?: string }
  | { type: 'practice' }
  | { type: 'branches' }
  | { type: 'tags' }
  | { type: 'worktrees' }
  | { type: 'stash' }
  | { type: 'create-repo' }
  /** url/name 有值 = 预填（「我的 GitHub 仓库」列表选中一个仓库后走克隆）；
   *  dir = 预填落地目录（迁移导入结果页选好根目录后克隆） */
  | { type: 'get-repo'; url?: string; name?: string; dir?: string }
  | { type: 'git-info' }
  /** Git 身份（user.name / user.email）未配置：提交被 git 拒绝时弹出，而不是糊原始报错。
   *  retry 有值 = 保存成功后自动重试这次提交（原样重放路径/消息/部分暂存）；returnTo 有值 = 关闭后回退到该弹窗 */
  | { type: 'git-identity'; retry?: { paths: string[]; message: string; stagedOnly: string[] }; returnTo?: Modal }
  | { type: 'github-create-repo' }
  | { type: 'github-delete-repo' }
  | { type: 'github-fork' }
  | { type: 'github-repo' }
  | { type: 'release-hub' }
  | { type: 'github-my-repos' }
  /** 项目专用 Git 凭据（仅 Git 项目） */
  | { type: 'project-git-auth' }
  /** 账户配置（全局 Git/SVN 凭据与 SSH 密钥，无项目也能打开） */
  | { type: 'accounts' }
  /** 工作台迁移：导出 / 导入 .svnmig（仅本机） */
  | { type: 'migrate-export' }
  | { type: 'migrate-import' }
  | { type: 'git-push-auth'; authType: 'github' | 'server' | 'ssh' }
  | { type: 'push-confirm' }
  | { type: 'clean' }
  | { type: 'env' }
  | { type: 'repo-browse'; url: string; wcRel?: string }
  | { type: 'font' }
  | { type: 'conflicts' }
  | { type: 'remote-conflicts'; files: { path: string; lines: number[] }[] }
  | { type: 'revert-confirm'; dir: string; dirLabel: string; items: { path: string; code: string }[] }
  | { type: 'rename'; from: string; fsMode: boolean }
  /** dir：打开时的工作目录（相对仓库根）；run：打开后自动执行的命令（执行记录里显示命令行） */
  | { type: 'terminal'; dir?: string; run?: string }
  | { type: 'ssh'; dir?: string; run?: string }
  /** 项目代码统计（⋯ 菜单）：按目录统计行数并导出 md */
  | { type: 'code-stats' }
  /** 局域网共享配置（⋯ 菜单） */
  | { type: 'share' }
  | {
      type: 'confirm';
      title: React.ReactNode;
      message: React.ReactNode;
      danger?: boolean;
      confirmLabel?: string;
      secondaryLabel?: string;
      /** 副按钮是否红色（危险选项） */
      secondaryDanger?: boolean;
      /** 隐藏「取消」按钮：信息型通知只留「知道了」/副操作 */
      hideCancel?: boolean;
      action: () => void;
      secondaryAction?: () => void;
      /** 命令预览：悬浮确认/副确认按钮时显示将执行的命令 */
      confirmCmd?: string;
      secondaryCmd?: string;
      /** 弹窗宽度（默认 440；文件列表类确认框按内容自适应传入） */
      width?: number;
    }
  | null;
