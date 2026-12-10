/** svn status --xml → FileStatus[]（纯函数）。
 *
 *  单独成模块的两个原因：
 *  - 普通调用（status/浅扫描）直接在这里解析；
 *  - **完整扫描**这类几十 MB 的输出放到 worker 线程解析（见 status-parse-worker.ts），
 *    避免 fast-xml-parser 同步解析把服务端主线程堵住（堵住时所有 API/取消/刷新都无响应）。 */
import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { SVN_ITEM_MAP } from './status-codes.js';
import type { FileStatus } from './types.js';

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });

export function parseStatusXml(stdout: string, repoRoot: string): FileStatus[] {
  const doc = xml.parse(stdout);
  const targets = doc?.status?.target ?? [];
  const list: FileStatus[] = [];
  const targetsArr = Array.isArray(targets) ? targets : [targets];
  for (const target of targetsArr) {
    const entries = target?.entry;
    if (!entries) continue;
    const arr = Array.isArray(entries) ? entries : [entries];
    for (const e of arr) {
      // 路径统一成 '/'：全应用（浏览目录按 relDir 匹配、前端取父目录）都用 '/'，
      // 而 **Windows 上 svn status --xml 的 path 是反斜杠**（`src\main.c`）——不转就会全线对不上：
      // 文件列表的状态角标全丢、目录角标统计为 0、下面那段"缺失目录带 self/ 前缀"的判定也失效。
      // POSIX 上 path.sep 就是 '/'，这一步是恒等变换（同 browse.ts 的 path.relative 处理）
      const relPath = String(e['@_path'] ?? '').split(path.sep).join('/');
      const wc = e['wc-status'] ?? {};
      const item = String(wc['@_item'] ?? 'none');
      if (item === 'none' || item === 'normal') continue; // 无变化条目
      const code = SVN_ITEM_MAP[item] ?? '?';
      const isDir = String(wc['@_kind'] ?? e['@_kind'] ?? 'file') === 'dir';
      list.push({
        path: relPath,
        code,
        isDir,
        absPath: path.join(repoRoot, relPath),
        // item=incomplete 表示"工作副本不完整"（上次操作被中断），被 SVN_ITEM_MAP 映射成 '!'，
        // 但成因和"文件真的缺失"完全不同——修法是 svn cleanup 而非 checkout，故单独带出来
        incomplete: item === 'incomplete',
        locked: String(wc['@_wc-locked'] ?? 'false') === 'true',
        // 树冲突：本地在添加/修改，服务器那边却把同路径删除/移动了。conflicted 在列上只占一个字母，
        // 界面容易看漏（用户就遇到"A 标着但点进去是空的"），故单独带出来供上层提示
        treeConflicted: String(wc['@_tree-conflicted'] ?? 'false') === 'true',
        // 复制源：status --xml 的 <commit> 节点已带 r/作者/日期，不必另跑 svn log（零成本）
        copyFrom: String(wc['@_tree-conflicted'] ?? 'false') === 'true'
          ? {
              rev: String(wc.commit?.['@_revision'] ?? ''),
              author: String(wc.commit?.author ?? ''),
              date: String(wc.commit?.date ?? '').slice(0, 10),
            }
          : undefined,
      });
    }
  }
  // 缺失条目（svn status --xml 的 item="missing" 不输出 kind 属性，默认 'file' 会误解）：
  // 目录整体从磁盘删除时，其子项同样以 missing 列出——存在"self/ 前缀"条目即为目录。
  // 否则缺失目录会被当文件：revert 不带 --depth infinity（目录恢复但子项残留 missing）
  for (const f of list) {
    if (f.code === '!' && !f.isDir && list.some((x) => x.path.startsWith(f.path + '/'))) {
      f.isDir = true;
    }
  }
  return list;
}
