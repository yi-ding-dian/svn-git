/** 办公文档预览入口（PDF / Word .docx / Excel .xlsx）：纯前端解析渲染，只读。
 *
 *  - 文件通过 /api/download?path= 取原始字节（同源 fetch，远程共享只读也能下载）
 *  - 超过大小上限提示下载后用外部程序打开（防止大文件把浏览器标签页拖死）
 *  - 具体渲染在 ./pdf-view.tsx · ./docx-view.tsx · ./xlsx-view.tsx（解析库各自动态 import）
 */
import React, { useEffect, useState } from 'react';
import { t } from '../../../../../shared/i18n/index.js';
import type { OfficeFileKind } from '../../../../shared/utils.js';
import type { TocItem } from '../../../../ui/md-toc.js';
import { PdfView } from './pdf-view.js';
import { DocxView } from './docx-view.js';
import { XlsxView } from './xlsx-view.js';
import { withTabParam } from '../../../../shared/tab-context.js';

/** 预览上限：超过就提示下载后用外部程序打开（防止大文件把浏览器标签页拖死） */
const MAX_BYTES = 80 * 1024 * 1024;

function fmtSize(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

/** 办公文档渲染（字节已在手）：OfficeView 与压缩包内条目预览共用，不做文件下载与大小校验 */
export function OfficeBytesView(props: {
  rel: string;
  name: string;
  kind: OfficeFileKind;
  buf: ArrayBuffer;
  /** 办公文档目录（Word 标题目录 / PDF 内置书签）：解析完成后上报（无目录上报空数组） */
  onOutline?: (items: TocItem[]) => void;
  /** PDF 当前阅读页对应的目录项 id（Word 高亮由预览器按滚动位置计算） */
  onOutlineActive?: (id: string | null) => void;
  onPage?: (info: { cur: number; total: number } | null) => void;
  onPageJumpReady?: (jump: ((page: number, yRatio?: number) => void) | null) => void;
  /** 预览内搜索（仅 Word / Excel 使用）：查询词、当前匹配序号（0-based）、命中总数上报 */
  searchQuery?: string;
  searchActive?: number;
  onSearchHits?: (count: number) => void;
}) {
  if (props.kind === 'pdf')
    return (
      <PdfView
        buf={props.buf}
        onPage={props.onPage}
        onJumpReady={props.onPageJumpReady}
        onOutline={props.onOutline}
        onOutlineActive={props.onOutlineActive}
      />
    );
  if (props.kind === 'docx')
    return (
      <DocxView
        buf={props.buf}
        onOutline={props.onOutline}
        onPage={props.onPage}
        searchQuery={props.searchQuery}
        searchActive={props.searchActive}
        onSearchHits={props.onSearchHits}
      />
    );
  return (
    <XlsxView
      buf={props.buf}
      searchQuery={props.searchQuery}
      searchActive={props.searchActive}
      onSearchHits={props.onSearchHits}
    />
  );
}

export function OfficeView(props: {
  rel: string;
  name: string;
  kind: OfficeFileKind;
  /** 办公文档目录（Word 标题 / PDF 内置书签） */
  onOutline?: (items: TocItem[]) => void;
  /** PDF 当前阅读页对应的目录项 id */
  onOutlineActive?: (id: string | null) => void;
  /** 当前页/总页数（预览区底部悬浮页码指示用）；null = 不显示（如 Excel 无分页） */
  onPage?: (info: { cur: number; total: number } | null) => void;
  /** PDF 页码跳转函数注册（底部悬浮页码点击输入跳转用；yRatio 为页内位置，可选） */
  onPageJumpReady?: (jump: ((page: number, yRatio?: number) => void) | null) => void;
  /** 预览内搜索（仅 Word / Excel 使用） */
  searchQuery?: string;
  searchActive?: number;
  onSearchHits?: (count: number) => void;
}) {
  const [buf, setBuf] = useState<ArrayBuffer | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const downloadUrl = withTabParam(`/api/download?path=${encodeURIComponent(props.rel)}`);

  useEffect(() => {
    let cancelled = false;
    const ac = new AbortController();
    setBuf(null);
    setErr('');
    setLoading(true);
    void fetch(downloadUrl, { signal: ac.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`${t('fs.pv.readFailed')} (HTTP ${res.status})`);
        const len = Number(res.headers.get('content-length') ?? '0');
        if (len > MAX_BYTES) throw new Error(t('fs.office.tooLarge', { size: fmtSize(len) }));
        const ab = await res.arrayBuffer();
        if (cancelled) return;
        if (ab.byteLength > MAX_BYTES) throw new Error(t('fs.office.tooLarge', { size: fmtSize(ab.byteLength) }));
        setBuf(ab);
      })
      .catch((e: Error) => {
        if (cancelled || e.name === 'AbortError') return;
        setErr(e.message ?? String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      ac.abort();
    };
  }, [downloadUrl]);

  if (loading) {
    return (
      <div className="office-loading">
        <div className="spinner" style={{ width: 24, height: 24 }} />
        <div className="dim small" style={{ marginTop: 8 }}>{t('fs.office.loading')}</div>
      </div>
    );
  }
  if (err || !buf) {
    return (
      <div className="office-error">
        <div className="error small" style={{ wordBreak: 'break-all' }}>
          {err || t('fs.office.parseError', { msg: '' })}
        </div>
        <a className="mini office-download" href={downloadUrl}>
          {t('fs.office.download')}
        </a>
      </div>
    );
  }
  return (
    <OfficeBytesView
      rel={props.rel}
      name={props.name}
      kind={props.kind}
      buf={buf}
      onOutline={props.onOutline}
      onOutlineActive={props.onOutlineActive}
      onPage={props.onPage}
      onPageJumpReady={props.onPageJumpReady}
      searchQuery={props.searchQuery}
      searchActive={props.searchActive}
      onSearchHits={props.onSearchHits}
    />
  );
}
