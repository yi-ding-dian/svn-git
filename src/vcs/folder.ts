/** 文件夹项目（dir）：把一个普通目录当项目打开，没有任何版本控制。
 *
 *  **为什么要实现一个空 Vcs**：server 层 100+ 处 `vcsOf()` 调用都假设有 Vcs 实例。
 *  给 dir 项目返回本类，版本控制操作统一答"当前项目不是版本库"，
 *  文件浏览/搜索/预览/编辑由文件路由直接读磁盘（只依赖 repo.root），天然可用——
 *  不用在每个调用点加 `repo.type === 'dir'` 的分支。
 *
 *  状态类方法返回空集合（不是报错）：目录列表据此显示为"无状态"，
 *  前端再按项目类型隐藏状态徽标（文件夹项目没有"干净/未版本化"的语义）。 */
import fs from 'node:fs';
import path from 'node:path';
import { t } from '../shared/i18n/index.js';
import type {
  BranchListResult,
  DiffResult,
  FileStatus,
  LogEntry,
  PreflightResult,
  RepoInfo,
  Vcs,
  VcsResult,
} from './types.js';

/** "当前项目不是版本库"：dir 项目上所有写操作统一回这句（前端隐藏了入口，这里是 API 兜底） */
const notVersioned = (): VcsResult => ({ ok: false, message: t('vcs.notVersioned') });

/** 分支/标签/合并等只读查询的空结果（前端不会展示，兜底防崩） */
const emptyBranchList = (): BranchListResult => ({ current: '', branches: [] });
const emptyPreflight = (): PreflightResult => ({
  remoteHasUpdate: false,
  behind: 0,
  conflictRisk: [],
  updatedFiles: [],
  remoteLogs: [],
});
const emptyDiff = (): DiffResult => ({ ok: false, output: '', error: t('vcs.notVersioned') });

export class FolderVcs implements Vcs {
  constructor(private readonly repo: RepoInfo) {}

  async status(): Promise<FileStatus[]> {
    return [];
  }
  async log(): Promise<LogEntry[]> {
    return [];
  }
  async diff(): Promise<DiffResult> {
    return emptyDiff();
  }
  /** 列目录：文件夹项目没有"版本库路径"，这里给真实磁盘列表（个别通用浏览逻辑会调用） */
  async ls(dir: string): Promise<{ name: string; isDir: boolean }[]> {
    try {
      return fs
        .readdirSync(path.join(this.repo.root, dir), { withFileTypes: true })
        .map((e) => ({ name: e.name, isDir: e.isDirectory() }));
    } catch {
      return [];
    }
  }
  async add(): Promise<VcsResult> {
    return notVersioned();
  }
  async commit(): Promise<VcsResult> {
    return notVersioned();
  }
  async restoreMissing(): Promise<string[]> {
    return [];
  }
  async revert(): Promise<VcsResult> {
    return notVersioned();
  }
  async remove(): Promise<VcsResult> {
    return notVersioned();
  }
  async removeKeep(): Promise<VcsResult> {
    return notVersioned();
  }
  async move(): Promise<VcsResult> {
    return notVersioned();
  }
  async preflight(): Promise<PreflightResult> {
    return emptyPreflight();
  }
  async branchList(): Promise<BranchListResult> {
    return emptyBranchList();
  }
  async switchCheck(): Promise<{ changed: number; tracked: number; untracked: number; conflicts: string[] }> {
    return { changed: 0, tracked: 0, untracked: 0, conflicts: [] };
  }
  async branchCreate(): Promise<VcsResult> {
    return notVersioned();
  }
  async branchSwitch(): Promise<VcsResult> {
    return notVersioned();
  }
  async branchDelete(): Promise<VcsResult> {
    return notVersioned();
  }
  async merge(): Promise<VcsResult> {
    return notVersioned();
  }
  async tagList(): Promise<string[]> {
    return [];
  }
  async tagCreate(): Promise<VcsResult> {
    return notVersioned();
  }
  async tagDelete(): Promise<VcsResult> {
    return notVersioned();
  }
  async blame(): Promise<{ rev: string; author: string; date: string; line: number; text: string }[]> {
    return [];
  }
}
