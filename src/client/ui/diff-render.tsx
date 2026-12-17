/** diff 文本着色渲染（支持 git 的 `diff --git` 与 SVN 的 `Index:` 两种分段格式） */
import React from 'react';
import { t } from '../../shared/i18n/index.js';
import { useContentCopyMenu, type CopyToast } from './content-copy.js';
import { highlightLineCached, langOf } from '../shared/highlight.js';

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';

type FileStatus = 'add' | 'del' | 'mod' | 'rename' | 'binary';

/** 段内一行：原始行 + 是否 SVN 属性变更段（属性段不做代码高亮） */
interface SectionLine {
  raw: string;
  prop?: boolean;
}

/** 一个文件的 diff 段：文件头用序号 + 路径 + 状态 + 增删统计，原始元信息行隐藏 */
interface FileSection {
  path: string;
  status: FileStatus;
  add: number;
  del: number;
  /** 段内要渲染的行（已去掉 diff --git / Index / ==== / --- / +++ 等文件头） */
  lines: SectionLine[];
  /** SVN 的 Index: 分段（头标记可能是本地化的 (不存在的)/(版本 N)） */
  svn: boolean;
  oldMissing: boolean;
  newMissing: boolean;
  hunks: { oldStart: number; oldCount: number; newStart: number; newCount: number }[];
}

const META_PREFIXES = [
  'index ',
  'new file mode',
  'deleted file mode',
  'old mode',
  'new mode',
  'similarity index',
  'rename from',
  'rename to',
  'copy from',
  'copy to',
];

/** 文件头里的「这一侧不存在」标记：git 的 /dev/null，svn 的中/英文 (不存在的)/(nonexistent) */
const MISSING_SIDE_RE = /\((?:不存在的|nonexistent|nonexistant)\)|\/dev\/null/;

function parseHunk(l: string): { oldStart: number; oldCount: number; newStart: number; newCount: number } | null {
  const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
  if (!m) return null;
  return {
    oldStart: Number(m[1]),
    oldCount: m[2] === undefined ? 1 : Number(m[2]),
    newStart: Number(m[3]),
    newCount: m[4] === undefined ? 1 : Number(m[4]),
  };
}

function makeSection(path: string, svn: boolean): FileSection {
  return { path, status: 'mod', add: 0, del: 0, lines: [], svn, oldMissing: false, newMissing: false, hunks: [] };
}

/** 解析完整个段后定状态：处理 git 的 new file mode 之外的 /dev/null 写法，以及 SVN 的
 *  (不存在的)/(nonexistent) 头标记；本地化标记不认识时用「单一 hunk 从空文件整段加减」兜底。 */
function finalizeSection(f: FileSection): void {
  if (f.status === 'binary') {
    f.lines = [];
    return;
  }
  if (f.status !== 'mod') return;
  if (f.oldMissing && !f.newMissing && f.add > 0) {
    f.status = 'add';
    return;
  }
  if (f.newMissing && !f.oldMissing && f.del > 0) {
    f.status = 'del';
    return;
  }
  if (!f.svn) return;
  const codeHunks = f.hunks.filter((h) => h.oldCount + h.newCount > 0);
  if (codeHunks.length !== 1) return;
  const h = codeHunks[0]!;
  const hasContext = f.lines.some((x) => !x.prop && x.raw.startsWith(' '));
  if (hasContext) return;
  if (f.del === 0 && h.oldStart === 0 && h.oldCount === 0 && h.newCount > 0) f.status = 'add';
  else if (f.add === 0 && h.newStart === 0 && h.newCount === 0 && h.oldCount > 0) f.status = 'del';
}

/** 按 `diff --git`（git）或 `Index: <path>` + `====`（svn）切文件段；段外内容（git commit 头等）原样返回 */
function splitSections(text: string): { before: string[]; files: FileSection[] } {
  const before: string[] = [];
  const files: FileSection[] = [];
  const all = text.split('\n');
  let cur: FileSection | null = null;
  let inProp = false;
  for (let i = 0; i < all.length; i++) {
    const l = all[i]!;
    if (l.startsWith('diff --git ')) {
      const m = l.match(/^diff --git a\/(.+?) b\/(.+)$/);
      const a = m?.[1] ?? '';
      const b = m?.[2] ?? '';
      const path = a && b && a !== b ? `${a} → ${b}` : b || a || l.slice('diff --git '.length);
      cur = makeSection(path, false);
      files.push(cur);
      inProp = false;
      continue;
    }
    // SVN 段的 Index 行后面紧跟 ==== 分隔线；git commit 信息里恰好以 "Index:" 开头的行不会被误当分段
    if (l.startsWith('Index: ') && (all[i + 1] ?? '').startsWith('====')) {
      cur = makeSection(l.slice('Index: '.length).trim(), true);
      files.push(cur);
      inProp = false;
      continue;
    }
    if (!cur) {
      before.push(l);
      continue;
    }
    if (cur.svn && /^={5,}\s*$/.test(l)) continue;
    if (l.startsWith('Binary files ') || l.startsWith('GIT binary patch')) {
      cur.status = 'binary';
      continue;
    }
    if (l.startsWith('Cannot display: file marked as a binary type')) {
      cur.status = 'binary';
      continue;
    }
    if (cur.status === 'binary' && cur.svn && l.startsWith('svn:mime-type')) continue;
    if (l.startsWith('new file mode')) {
      cur.status = 'add';
      continue;
    }
    if (l.startsWith('deleted file mode')) {
      cur.status = 'del';
      continue;
    }
    if (l.startsWith('rename from') || l.startsWith('rename to') || l.startsWith('copy from') || l.startsWith('copy to')) {
      if (cur.status === 'mod') cur.status = 'rename';
      continue;
    }
    if (META_PREFIXES.some((p) => l.startsWith(p))) continue;
    // 文件路径行（a/… b/… 或 svn 的 path\t(版本 N)）：只取缺失标记，不再渲染
    if (l.startsWith('--- ') || l.startsWith('+++ ')) {
      const missing = MISSING_SIDE_RE.test(l);
      if (l.startsWith('--- ')) {
        if (missing) cur.oldMissing = true;
      } else if (missing) {
        cur.newMissing = true;
      }
      continue;
    }
    if (l.startsWith('Property changes on: ')) {
      inProp = true;
      cur.lines.push({ raw: l, prop: true });
      continue;
    }
    const hunk = parseHunk(l);
    if (hunk) {
      cur.hunks.push(hunk);
      inProp = false;
    }
    if (inProp) {
      cur.lines.push({ raw: l, prop: true });
      continue;
    }
    if (!hunk) {
      if (l.startsWith('+')) cur.add += 1;
      else if (l.startsWith('-')) cur.del += 1;
    }
    cur.lines.push({ raw: l });
  }
  files.forEach(finalizeSection);
  return { before, files };
}

/**
 * @param marks 可选：要标出的 **BASE 行号**（旧文件行号，即后端算出的"双方都改到的行"）。
 *   这里用与 `vcs/diff-lines.ts` **完全相同**的行号跟踪规则，保证标出来的行和后端判定冲突的行严格对上
 *   （hunk 头重置行号；`--- `/`+++ ` 文件头不推进；`-` 与上下文行推进；`+` 停在插入位置不推进）。
 */
export function DiffRender(props: {
  text: string;
  marks?: Set<number>;
  /** 标记为文件内容区：鼠标悬停时 Ctrl+滚轮只缩放这块内容（界面不动）。
   *  只在"浏览/对比文件内容"的整页场景打开；弹窗里的并排对照保持原样。 */
  contentZoom?: boolean;
  /** 复制结果提示（`contentZoom` 时内容区右键菜单 / Ctrl+A + Ctrl+C 走这里） */
  onToast?: CopyToast;
}) {
  const marks = props.marks;
  /** 内容区右键：复制所选内容 / 复制全部内容（全文取原始 diff，不含行号等界面文字） */
  const copyMenu = useContentCopyMenu(() => props.text, props.onToast);
  const { before, files } = splitSections(props.text);
  let cur = 0;
  let lastDelMarked = false; // 上一个删除行是否被标记：改一行 = 删一行 + 插一行，插入行要跟着标

  const langFor = (path: string): string | undefined => langOf(path.split(' → ').pop() ?? path);

  /** 单行渲染（行号跟踪与标记规则保持不变；文件头/元信息不参与） */
  const renderLine = (
    l: string,
    key: string,
    ctx?: { sec?: FileSection; nl?: { no: number }; prop?: boolean },
  ) => {
    let cls = '';
    let marked = false;
    let isHunk = false;
    if (l.startsWith('@@')) {
      isHunk = true;
      cls = 'hunk';
      const h = l.match(/^@@ -(\d+)/);
      if (h?.[1]) cur = Number(h[1]);
      const nh = ctx?.nl ? parseHunk(l) : null;
      if (ctx?.nl && nh) ctx.nl.no = nh.newStart;
      lastDelMarked = false;
    } else if (l.startsWith('diff --git') || l.startsWith('Index:') || l.startsWith('commit ')) {
      cls = 'filehead';
      lastDelMarked = false;
    } else if (/^---\s/.test(l) || /^\+\+\+\s/.test(l) || l.startsWith('===')) {
      cls = 'meta';
      lastDelMarked = false;
    } else if (l.startsWith('+')) {
      cls = 'add';
      // 插入位置的行号也参与判定（双方在同一位置各插入一行的情况），或跟着被标中的删除行
      marked = (marks?.has(cur) ?? false) || lastDelMarked;
    } else if (l.startsWith('-')) {
      cls = 'del';
      lastDelMarked = marks?.has(cur) ?? false;
      marked = lastDelMarked;
      cur += 1;
    } else if (l.startsWith(' ')) {
      // 上下文行一律不标：插入位置的行号会指向它下面那一行，标了就成了"第 N+1 行也冲突"的假象
      lastDelMarked = false;
      cur += 1;
    } else {
      lastDelMarked = false;
    }

    const sec = ctx?.sec;
    const lang = sec ? langFor(sec.path) : undefined;

    // 新增文件：隐藏 @@ 头和逐行 '+' 前缀，改为行号 + 淡绿底 + 语法高亮
    if (sec && sec.status === 'add' && !ctx?.prop) {
      if (isHunk) return null;
      if (l.startsWith('+')) {
        const html = highlightLineCached(l.slice(1), lang);
        const no = ctx?.nl ? ctx.nl.no++ : undefined;
        return (
          <div key={key} className={`line add newfile${marked ? ' mark' : ''}`}>
            <span className="diff-ln">{no ?? ''}</span>
            <span className="diff-code" dangerouslySetInnerHTML={{ __html: html || ' ' }} />
          </div>
        );
      }
    }

    // 普通 diff 行（修改/删除/上下文）也做语法高亮；保留 +/- 前缀与红绿底色，属性段不高亮
    if (!ctx?.prop && !isHunk && lang) {
      let sign = '';
      let code: string | null = null;
      if (l.startsWith('+')) {
        sign = '+';
        code = l.slice(1);
      } else if (l.startsWith('-')) {
        sign = '-';
        code = l.slice(1);
      } else if (l.startsWith(' ')) {
        sign = ' ';
        code = l.slice(1);
      }
      if (code !== null) {
        const html = sign + highlightLineCached(code, lang);
        return (
          <div
            key={key}
            className={`line ${cls}${marked ? ' mark' : ''}`}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        );
      }
    }

    return (
      <div key={key} className={`line ${cls}${marked ? ' mark' : ''}`}>
        {l || ' '}
      </div>
    );
  };

  return (
    <>
    <div
      className="diff"
      data-content-zoom={props.contentZoom ? '' : undefined}
      onContextMenu={props.contentZoom ? copyMenu.openMenu : undefined}
      onMouseDownCapture={props.contentZoom ? copyMenu.captureSelection : undefined}
    >
      {before.map((l, i) => renderLine(l, `b${i}`))}
      {files.map((f, fi) => {
        const nl = { no: 0 };
        return (
          <React.Fragment key={`f${fi}`}>
            <div className="diff-filehead" title={f.path}>
              <span className="diff-filehead-no">{CIRCLED[fi] ?? `${fi + 1}.`}</span>
              <span className="diff-filehead-path">{f.path}</span>
              <span className={`diff-filehead-badge ${f.status}`}>{t(`ui.diffFileHead.${f.status}`)}</span>
              {f.status !== 'binary' && (
                <span className="diff-filehead-stat">
                  <span className="add">+{f.add}</span>
                  <span className="del">-{f.del}</span>
                </span>
              )}
            </div>
            {f.lines.map((ln, i) => renderLine(ln.raw, `f${fi}l${i}`, { sec: f, nl, prop: ln.prop }))}
          </React.Fragment>
        );
      })}
    </div>
    {/* 内容区右键菜单（fixed 定位，不占布局） */}
    {props.contentZoom && copyMenu.menuElement}
    </>
  );
}
