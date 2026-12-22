/** 目录项目里的「当前目录是 SVN/Git 项目」横幅。
 *
 *  触发：打开的是普通文件夹项目（type='dir'）时，用户自由切换浏览目录；
 *  服务端每次列目录顺带按「打开项目」弹窗同一规则识别当前目录（向上找 .git/.svn），
 *  结果放在 FsData.detectedRepo。识别到就在文件列表顶部弹横幅，点击按钮用当前目录打开成正式项目。
 *
 *  关闭：按当前目录绝对路径记到 localStorage（同一目录不再提示；进入别的识别到的目录仍提示）。
 */
import React from 'react';
import { t } from '../../shared/i18n/index.js';
import type { FsData } from '../shared/api.js';

export type DetectedRepo = NonNullable<FsData['detectedRepo']>;

const DISMISS_KEY = 'svngit:dir-vcs-banner-dismissed';
/** 最多记住的已关闭目录数（长时间使用不无限增长，超出淘汰最早的） */
const DISMISS_MAX = 200;

function normDir(p: string): string {
  return p === '/' ? p : p.replace(/[\\/]+$/, '');
}

export function loadDismissedDirs(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(DISMISS_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/** 记住某个目录已关闭横幅，返回新的关闭集合（供 React state 更新） */
export function dismissDirVcsBanner(absDir: string): Set<string> {
  const dir = normDir(absDir);
  const next = loadDismissedDirs();
  next.delete(dir);
  next.add(dir);
  let arr = [...next];
  if (arr.length > DISMISS_MAX) arr = arr.slice(arr.length - DISMISS_MAX);
  try {
    localStorage.setItem(DISMISS_KEY, JSON.stringify(arr));
  } catch {
    /* 隐私模式/存储禁用：本次页面内仍按内存状态隐藏 */
  }
  return new Set(arr);
}

export function DirVcsBanner(props: {
  detected: DetectedRepo;
  /** 当前浏览目录绝对路径：点击「用此目录打开项目」打开的就是它 */
  currentDir: string;
  /** 当前目录项目根（绝对路径）：把「识别根 → 当前目录」换算成相对项目根的切换 rel */
  projectRoot: string;
  /** 点击横幅路径里的上级目录：切换到该目录（传入相对项目根的 rel） */
  onSwitchDir: (rel: string) => void;
  onOpen: (absDir: string) => void;
  onDismiss: (absDir: string) => void;
}) {
  const type = props.detected.type === 'svn' ? 'SVN' : 'Git';
  const segments = buildPathSegments(props.projectRoot, props.detected.root, props.currentDir);
  return (
    <div className="dir-vcs-banner" role="status">
      <span className={`badge ${props.detected.type}`}>{type}</span>
      <span className="dir-vcs-banner-text">
        {t('fs.dirVcs.found', { type })}
        <span className="dir-vcs-path" title={props.currentDir}>
          {segments.map((seg, i) => {
            const isCurrent = i === segments.length - 1;
            return (
              <React.Fragment key={`${i}:${seg.rel}`}>
                {i > 0 && <span className="dir-vcs-sep">›</span>}
                {isCurrent ? (
                  <span className="dir-vcs-current">{seg.label}</span>
                ) : (
                  <a
                    href="#"
                    className="dir-vcs-link"
                    title={t('fs.dirVcs.switchTip', { name: seg.label })}
                    onClick={(e) => {
                      e.preventDefault();
                      props.onSwitchDir(seg.rel);
                    }}
                  >
                    {seg.label}
                  </a>
                )}
              </React.Fragment>
            );
          })}
        </span>
      </span>
      <span style={{ flex: 1 }} />
      <button
        className="mini primary"
        title={t('fs.dirVcs.openTip')}
        onClick={() => props.onOpen(props.currentDir)}
      >
        {t('fs.dirVcs.open')}
      </button>
      <button
        className="mini dir-vcs-banner-close"
        aria-label={t('common.close')}
        title={t('common.close')}
        onClick={() => props.onDismiss(props.currentDir)}
      >
        ×
      </button>
    </div>
  );
}

/** 拼出横幅路径：以检测到的 SVN/Git 根为起点，后续是进入的子目录；每段带相对项目根的 rel 供点击切换 */
function buildPathSegments(projectRoot: string, detectedRoot: string, currentDir: string): { label: string; rel: string }[] {
  const norm = (p: string): string => {
    const s = p.replace(/\\/g, '/');
    return s.length > 1 ? s.replace(/\/+$/, '') : s;
  };
  const relTo = (base: string, target: string): string => {
    const b = norm(base);
    const t = norm(target);
    if (t === b) return '';
    return t.startsWith(`${b}/`) ? t.slice(b.length + 1) : '';
  };
  const rootRel = relTo(projectRoot, detectedRoot);
  const rest = relTo(detectedRoot, currentDir);
  const rootLabel = norm(detectedRoot).split('/').filter(Boolean).pop() || detectedRoot || '/';
  const out: { label: string; rel: string }[] = [{ label: rootLabel, rel: rootRel }];
  let acc = rootRel;
  for (const part of rest.split('/').filter(Boolean)) {
    acc = acc ? `${acc}/${part}` : part;
    out.push({ label: part, rel: acc });
  }
  return out;
}
