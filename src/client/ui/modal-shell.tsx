/** 通用弹窗壳：遮罩 + 可调整大小容器 + 标题行 + 底部操作区（默认仅「关闭」）
 *  遮罩点击不关闭（只能通过关闭按钮 / Esc 关闭），避免误触弹窗消失 */
export function ModalShell(props: {
  title: React.ReactNode;
  /** 标题图标：SVG 组件（优先）或 emoji；emoji 依赖系统字体，部分新字符(如 🪵)可能缺字形 */
  icon?: React.ReactNode;
  width?: number;
  /** 初始高度（不传则按内容自适应）。**内容区要弹性伸缩的弹窗必须传** ——
   *  否则 flex:1 的子项没有基准高度，整个弹窗会塌成一条（终端弹窗就踩过）。 */
  height?: number | string;
  /** 最小宽度（默认 480） */
  minWidth?: number;
  /** 标题栏左侧显示「最大化 / 还原」按钮（大列表类弹窗用；最大化走 ResizableModal 的受控 maxed） */
  maxable?: boolean;
  /** 标题右边的「?」说明：悬浮显示（把占高度的说明文字收进提示里，给内容区让空间） */
  help?: React.ReactNode;
  /** 内容区额外样式（如压缩上内边距：默认 `.modal .body` 是 16px，密排弹窗想更贴标题栏） */
  bodyStyle?: React.CSSProperties;
  /** 底部操作区；不传时仅「关闭」按钮 */
  foot?: React.ReactNode;
  /** 底部操作区额外样式（如压缩内边距） */
  footStyle?: React.CSSProperties;
  /** 标题栏右上角 × 关闭按钮（默认显示；传 false 可隐藏） */
  closeIcon?: boolean;
  /** × 按钮的悬浮提示（默认「关闭」；两级视图的弹窗在"返回上级"时可传「返回」） */
  closeIconTitle?: string;
  /** 不渲染底部操作区（与 closeIcon 搭配：只靠右上角 × 关闭） */
  hideFoot?: boolean;
  /** 标题栏右上角附加按钮（在 × 左侧，如「检出到本地」的 - 号后台占位） */
  titleExtra?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
}) {
  /** 最大化状态（maxable 才生效）：由标题栏左侧按钮切换，拖动边缘退出最大化时同步回落 */
  const [maxed, setMaxed] = useState(false);
  return (
    <div className="modal-mask">
      <ResizableModal
        width={props.width ?? 560}
        minWidth={props.minWidth}
        height={props.height}
        maxed={props.maxable ? maxed : undefined}
        onToggleMax={props.maxable ? () => setMaxed((m) => !m) : undefined}
        onEsc={props.onClose}
        hideCloseX
      >
        <h3 style={{ position: 'relative' }}>
          {props.icon && <span style={{ marginRight: 8 }}>{props.icon}</span>}
          {props.title}
          {props.help && (
            // 说明（? 图标悬浮显示）：不占内容区高度
            <Tooltip content={<TipHint>{props.help}</TipHint>}>
              <button className="modal-help" aria-label={t('common.help')}>
                <IconHelp size={14} />
              </button>
            </Tooltip>
          )}
          {props.titleExtra}
          {props.maxable && (
            // 最大化 / 还原：与仓库浏览弹窗同款（.mini 小按钮 + ⛶ / 🗗），定位在 × 左侧
            <button
              className="mini modal-max"
              title={maxed ? t('common.restore') : t('common.maximize')}
              aria-label={maxed ? t('common.restore') : t('common.maximize')}
              onClick={() => setMaxed((m) => !m)}
            >
              {maxed ? '🗗' : '⛶'}
            </button>
          )}
          {props.closeIcon !== false && (
            // 关闭（或「返回」：两级视图时由调用方指定）
            <button
              className="modal-x"
              title={props.closeIconTitle ?? t('common.close')}
              aria-label={props.closeIconTitle ?? t('common.close')}
              onClick={props.onClose}
            >
              ✕
            </button>
          )}
        </h3>
        <div className="body" style={props.bodyStyle}>{props.children}</div>
        {/* 关闭 */}
        {!props.hideFoot && (
          <div className="foot" style={props.footStyle}>{props.foot ?? <button onClick={props.onClose}>{t('common.close')}</button>}</div>
        )}
      </ResizableModal>
    </div>
  );
}

/** 通用可调整大小弹窗容器(ResizableModal)
 *
 * 特性:
 * - 鼠标按住窗口边缘(四边 + 四角,8 方向)拖动即可调整宽高,松开结束
 * - 尺寸钳制:最小(默认 480×360,可配)、最大(默认不超 96vw/92vh,可配)
 * - 可选受控最大化(maxed):宽高同时放大到接近视口;最大化状态下拖动边缘会自动还原
 * - 拖动开始后转为 fixed 定位(以拖动前位置为左上角),拖动中左上角不动、拖动后保持该位置
 * - 保持 .modal 的 flex column 布局(h3 / body / foot),body 内部滚动、foot 固定底部
 *
 * 用法:
 *   <div className="modal-mask">
 *     <ResizableModal width={660}>
 *       <h3>标题</h3>
 *       <div className="body">内容</div>
 *       <div className="foot">按钮</div>
 *     </ResizableModal>
 *   </div>
 * 注意：modal-mask 遮罩点击不关闭（防误触），关闭只能走按钮 / Esc（onEsc）
 */
import React, { useEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n/index.js';
import { Tooltip, TipHint } from './tooltip.js';
import { IconHelp } from './icons.js';

/** 边缘热区厚度(px) */
const EDGE = 8;

/** 弹窗栈：只有**栈顶**响应 Esc。原先每个弹窗都在 document 捕获阶段处理 Esc 并
 *  只 stopPropagation —— 同一 EventTarget 上的其它监听照常执行，嵌套确认框会和外层
 *  弹窗一起关（按一次 Esc 连关两层）。 */
const modalStack: { id: number; onEsc?: () => void }[] = [];
let modalSeq = 0;

/** 8 方向 → 拖拽光标 */
const CURSORS: Record<string, string> = {
  n: 'ns-resize',
  s: 'ns-resize',
  w: 'ew-resize',
  e: 'ew-resize',
  nw: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  se: 'nwse-resize',
};

/** 8 个方向热区:位置 + 光标(角略大,便于点中) */
const EDGES: { dir: string; cursor: string; style: React.CSSProperties }[] = [
  { dir: 'n', cursor: 'ns-resize', style: { top: 0, left: 16, right: 16, height: EDGE } },
  { dir: 's', cursor: 'ns-resize', style: { bottom: 0, left: 16, right: 16, height: EDGE } },
  { dir: 'w', cursor: 'ew-resize', style: { left: 0, top: 16, bottom: 16, width: EDGE } },
  { dir: 'e', cursor: 'ew-resize', style: { right: 0, top: 16, bottom: 16, width: EDGE } },
  { dir: 'nw', cursor: 'nwse-resize', style: { top: 0, left: 0, width: 20, height: 20 } },
  { dir: 'ne', cursor: 'nesw-resize', style: { top: 0, right: 0, width: 20, height: 20 } },
  { dir: 'sw', cursor: 'nesw-resize', style: { bottom: 0, left: 0, width: 20, height: 20 } },
  { dir: 'se', cursor: 'nwse-resize', style: { bottom: 0, right: 0, width: 20, height: 20 } },
];

/** number 或 vw/vh 字符串 → px 数值;无法解析时用默认值 */
function toPx(v: number | string | undefined, def: number): number {
  if (v == null) return def;
  if (typeof v === 'number') return v;
  const s = v.trim();
  if (s.endsWith('vw')) return (parseFloat(s) / 100) * window.innerWidth;
  if (s.endsWith('vh')) return (parseFloat(s) / 100) * window.innerHeight;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : def;
}

export function ResizableModal(props: {
  /** 默认宽度(数字 px 或 CSS 字符串);拖拽后以拖拽结果为准 */
  width?: number | string;
  /** 默认高度;不传则按内容自适应 */
  height?: number | string;
  /** 最小宽/高(拖拽钳制),默认 480 / 360 */
  minWidth?: number;
  minHeight?: number;
  /** 最大宽/高(不超视口),默认 '96vw' / '92vh' */
  maxWidth?: number | string;
  maxHeight?: number | string;
  /** 受控最大化:为 true 时宽高同时放大到 maxedWidth/maxedHeight(默认同 maxWidth/maxHeight) */
  maxed?: boolean;
  /** 最大化状态回调(拖动边缘退出最大化时调用;由外部按钮切换时无需此回调) */
  onToggleMax?: () => void;
  /** 最大化时的宽/高,默认 '96vw' / '92vh' */
  maxedWidth?: number | string;
  maxedHeight?: number | string;
  /** 透传给 .modal 的额外样式(仅作为未拖拽时的初始值,拖拽后以拖拽结果为准) */
  style?: React.CSSProperties;
  /** 按 Esc 时回调(关闭弹窗);不传则 Esc 无操作(事件仍被拦截,不会穿透到底层视图) */
  onEsc?: () => void;
  /** 右上角默认关闭 × 的点击回调；不传则回退 onEsc；两者都没有时不显示 × */
  onClose?: () => void;
  /** 不渲染右上角默认 ×（ModalShell 已在标题栏内自带 × 时传） */
  hideCloseX?: boolean;
  /** 右上角 × 的悬浮提示（默认「关闭」；两级视图可传「返回」） */
  closeXTitle?: string;
  children: React.ReactNode;
}) {
  // 本弹窗在栈里的身份（StrictMode 下也只分配一次）
  const [modalId] = useState(() => ++modalSeq);
  const escEntryRef = useRef<{ id: number; onEsc?: () => void }>({ id: modalId });
  escEntryRef.current.onEsc = props.onEsc;
  useEffect(() => {
    const entry = escEntryRef.current;
    modalStack.push(entry);
    return () => {
      const i = modalStack.indexOf(entry);
      if (i >= 0) modalStack.splice(i, 1);
    };
  }, []);
  // 用户拖拽后的固定尺寸;null = 未拖拽,按默认尺寸自适应
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  // 拖拽开始后弹窗改为 fixed 定位并保持左上角位置(避免 flex 居中导致拖动时整窗平移)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  // 当前拖拽中的方向(用于高亮手柄)
  const [dragDir, setDragDir] = useState('');
  const [dragging, setDragging] = useState(false);
  const elRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ dir: string; sx: number; sy: number; sw: number; sh: number; sl: number; st: number } | null>(null);

  // 最大化状态切换时回到居中(最大化撑满视口,应居中)
  useEffect(() => {
    setPos(null);
  }, [props.maxed]);

  // Esc 关闭 + 焦点圈禁 + 键盘防穿透：
  // 在 document 捕获阶段处理，弹窗打开时按键不会漏到弹窗外（底层视图的 window keydown 不再响应）。
  // 注意：不能对弹窗内所有按键无脑 stopPropagation —— React 事件委托挂在 root 容器，
  // 会被拦截导致输入框 onKeyDown（如提交注释 Ctrl+Enter）失效，故输入元素按键放行。
  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as Node | null; // 变量名不用 t：本文件 import 了 i18n 的 t()，避免同名混淆
      const inside = !!target && el.contains(target);
      // **任意**弹窗之内（含嵌套子弹窗——它的 DOM 不在本弹窗 el 内）都算"不穿透"。
      // 多层弹窗时外层守卫若只认自己的 el，会把内层弹窗的输入按键全部掐死在 document 捕获阶段
      //（回车提交/快捷键失效——实测：仓库浏览 × 下载到 嵌套时路径输入回车无反应）。
      const inAnyModal = !!target && !!(target as Element).closest?.('.modal-mask');
      const tag = (e.target as HTMLElement)?.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement)?.isContentEditable;
      if (e.key === 'Escape') {
        // 行内编辑（如冲突解决结果栏双击改行）：Esc 应该是"取消这次编辑"，不是关弹窗。
        // 但捕获阶段拦下事件会连输入框自己的 onKeyDown 一起吞掉，所以这里打了取消标记后
        // 主动失焦 —— 输入框的 onBlur 读标记决定"取消"而不是"提交"。
        const inlineEdit = (target as Element | null)?.closest?.('[data-inline-edit]') as HTMLElement | null;
        if (inlineEdit) {
          e.stopPropagation();
          e.preventDefault();
          inlineEdit.dataset.escapeCancel = '1';
          inlineEdit.blur();
          return;
        }
        // 弹窗打开时 Esc 一律不穿透（即使不关闭，也防止底层视图收到）
        e.stopPropagation();
        // **只让栈顶弹窗响应**：嵌套时按一次 Esc 只关最内层，不会连外层一起关
        const top = modalStack[modalStack.length - 1];
        if (top && top.id === modalId) top.onEsc?.();
        return;
      }
      if (e.key === 'Tab') {
        const f = el.querySelectorAll<HTMLElement>(FOCUSABLE);
        if (f.length === 0) return;
        const first = f[0]!;
        const last = f[f.length - 1]!;
        if (!inside) {
          // 焦点在弹窗外：拉回弹窗内并拦截
          e.preventDefault();
          e.stopPropagation();
          (e.shiftKey ? last : first).focus();
          return;
        }
        // 弹窗内：焦点圈禁（最后一个上 Tab → 回第一个；第一个上 Shift+Tab → 到最后一个）
        const active = document.activeElement;
        if (!e.shiftKey && active === last) {
          e.preventDefault();
          e.stopPropagation();
          first.focus();
        } else if (e.shiftKey && (active === first || !el.contains(active))) {
          e.preventDefault();
          e.stopPropagation();
          last.focus();
        }
        return;
      }
      // 其他按键：焦点在**任何弹窗之外**（真·底层视图），或弹窗内非输入元素上 → 不穿透到底层视图
      if (!inAnyModal || !typing) e.stopPropagation();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
    // onEsc 是这里唯一会变化的 prop；补 props 本身会让每次父渲染都重装全局键盘监听
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.onEsc]);

  // 拖拽中:window 级监听 mousemove/mouseup
  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const minW = props.minWidth ?? 480;
      const minH = props.minHeight ?? 360;
      const maxW = toPx(props.maxWidth, window.innerWidth * 0.96);
      const maxH = toPx(props.maxHeight, window.innerHeight * 0.92);
      const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
      let w = d.sw;
      let h = d.sh;
      const dx = e.clientX - d.sx;
      const dy = e.clientY - d.sy;
      // 按方向累加/抵消:左右边缘改变宽度,上下边缘改变高度
      if (d.dir.includes('e')) w = clamp(w + dx, minW, maxW);
      if (d.dir.includes('s')) h = clamp(h + dy, minH, maxH);
      if (d.dir.includes('w')) w = clamp(w - dx, minW, maxW);
      if (d.dir.includes('n')) h = clamp(h - dy, minH, maxH);
      // w/n 方向:窗口位置随尺寸变化移动(左/上边缘跟随鼠标,右/下边缘保持不动)
      let left = d.sl;
      let top = d.st;
      if (d.dir.includes('w')) left = d.sl + (d.sw - w);
      if (d.dir.includes('n')) top = d.st + (d.sh - h);
      setSize({ w: Math.round(w), h: Math.round(h) });
      setPos({ left: Math.round(left), top: Math.round(top) });
    };
    const onUp = () => {
      dragRef.current = null;
      setDragging(false);
      setDragDir('');
      document.body.style.cursor = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
    };
  }, [dragging, props.minWidth, props.minHeight, props.maxWidth, props.maxHeight]);

  /** 按住边缘热区开始拖拽 */
  const startDrag = (dir: string) => (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    // 最大化且外部没提供「还原」回调：拖拽无法退出最大化，进入 fixed + maxed 宽高会跑出屏幕，
    // 而且热区会盖住弹窗内部贴着左/右边缘的控件（如文件变动详情的列表分隔条）
    if (props.maxed && !props.onToggleMax) return;
    const el = elRef.current;
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = el.getBoundingClientRect();
    // 最大化状态下拖动:先还原为普通窗口,再按拖动位置继续
    if (props.maxed) props.onToggleMax?.();
    dragRef.current = { dir, sx: e.clientX, sy: e.clientY, sw: rect.width, sh: rect.height, sl: rect.left, st: rect.top };
    // 转为 fixed:左上角固定为拖动前位置,拖拽中四角/四边正确伸缩
    setPos({ left: rect.left, top: rect.top });
    document.body.style.cursor = CURSORS[dir];
    setDragDir(dir);
    setDragging(true);
  };

  // 尺寸计算优先级:最大化 > 拖拽结果 > 默认值(style / width / height)
  const width = props.maxed
    ? (props.maxedWidth ?? '96vw')
    : size
      ? `${size.w}px`
      : (props.width ?? props.style?.width);
  const height = props.maxed
    ? (props.maxedHeight ?? '92vh')
    : size
      ? `${size.h}px`
      : (props.height ?? props.style?.height);
  // 最大尺寸限制(最大化时跟随 maxed 尺寸,避免被 max 钳制)
  const maxWidth = props.maxed ? (props.maxedWidth ?? '96vw') : (props.maxWidth ?? '96vw');
  const maxHeight = props.maxed ? (props.maxedHeight ?? '92vh') : (props.maxHeight ?? '92vh');

  const closeX = props.onClose ?? props.onEsc;
  const showCloseX = !props.hideCloseX && Boolean(closeX);
  return (
    <div
      ref={elRef}
      className="modal"
      style={{
        ...props.style,
        width,
        height,
        maxWidth,
        maxHeight,
        position: pos ? 'fixed' : 'relative',
        left: pos?.left,
        top: pos?.top,
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {props.children}
      {showCloseX && (
        <button
          className="modal-corner-x"
          title={props.closeXTitle ?? t('common.close')}
          aria-label={props.closeXTitle ?? t('common.close')}
          onClick={closeX}
        >
          ✕
        </button>
      )}
      {/* 8 方向拖拽热区:四边 + 四角（最大化且无法还原时不渲染，避免跑出屏幕 / 遮挡内部控件） */}
      {!(props.maxed && !props.onToggleMax) &&
        EDGES.map((ed) => (
          <div
            key={ed.dir}
            className={`mr-edge mr-edge-${ed.dir}${dragDir === ed.dir ? ' active' : ''}`}
            style={{ ...ed.style, cursor: ed.cursor }}
            onMouseDown={startDrag(ed.dir)}
          />
        ))}
    </div>
  );
}
