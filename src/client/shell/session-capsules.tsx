/** 终端最小化胶囊（右下角）：把 SSH 终端 / 快速命令终端里最小化的会话汇总成一排胶囊。
 *
 *  - 颜色（外框 + 圆点同色）：灰=空闲/刚连、黄=执行中、绿=完成、红=失败/断开
 *  - 点击恢复对应窗口；右键：恢复 / 重命名 / 关闭
 *  - 整组可拖动（位置存 localStorage，刷新后保留；限制在视口内不拖丢）
 *  - 关闭快速终端时命令若仍在运行：先弹确认（会中断命令）
 *  - 每个浏览器页面各自一份（多人共享访问互不影响）
 *
 *  放在 shell（组合根）：同时读 ssh 与 terminal 两个业务域的会话 store。 */
import React, { useEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n/index.js';
import { ContextMenu } from '../ui/context-menu.js';
import { ConfirmModal } from '../ui/prompt.js';
import { useSshSessions, showSshSession, closeSshSession, renameSshSession } from '../ssh/ssh-session.js';
import { useTerminalSessions, showTerminal, closeTerminal, renameTerminal } from '../terminal/terminal-session.js';
import type { TerminalRunStatus } from '../shared/terminal-sessions.js';

interface CapsuleItem {
  key: string;
  kind: 'ssh' | 'term';
  id: number;
  title: string;
  status: TerminalRunStatus;
  order: number;
}

type Pos = { left: number; top: number };

const POS_KEY = 'svngit-terminal-capsules-pos';
const DRAG_THRESHOLD = 5;

function loadPos(): Pos | null {
  try {
    const j = JSON.parse(localStorage.getItem(POS_KEY) ?? 'null') as unknown;
    if (j && typeof j === 'object') {
      const p = j as Record<string, unknown>;
      if (typeof p.left === 'number' && typeof p.top === 'number') return { left: p.left, top: p.top };
    }
  } catch {
    /* 配置损坏按默认（右下角） */
  }
  return null;
}

function savePos(p: Pos): void {
  try {
    localStorage.setItem(POS_KEY, JSON.stringify(p));
  } catch {
    /* 隐私模式等：本次会话内仍生效 */
  }
}

function clampPos(left: number, top: number, width: number, height: number): Pos {
  return {
    left: Math.min(Math.max(0, left), Math.max(0, window.innerWidth - width)),
    top: Math.min(Math.max(0, top), Math.max(0, window.innerHeight - height)),
  };
}

export function SessionCapsules() {
  const sshSessions = useSshSessions();
  const termSessions = useTerminalSessions();
  const [pos, setPos] = useState<Pos | null>(loadPos);
  const posRef = useRef<Pos | null>(pos);
  /** 胶囊条容器（取实际宽高做视口内夹取，多胶囊时不会被拖出右/下边缘） */
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  /** pointer capture 会把 click 目标改到容器上：onUp 里手动恢复后用它压掉紧随的 click */
  const suppressClickRef = useRef(false);
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    sx: number;
    sy: number;
    left: number;
    top: number;
    /** 按下时落在哪个胶囊上（key = 'ssh:1' / 'term:2'）：未拖动松手即恢复它 */
    pressedKey: string | null;
  } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; item: CapsuleItem } | null>(null);
  const [editingKey, setEditingKey] = useState('');
  const [editingName, setEditingName] = useState('');
  const [closeConfirm, setCloseConfirm] = useState<{ id: number } | null>(null);

  // 窗口缩放时把记住的位置夹回视口内
  useEffect(() => {
    const onResize = () => {
      if (!posRef.current) return;
      const rect = boxRef.current?.getBoundingClientRect();
      const np = clampPos(posRef.current.left, posRef.current.top, rect?.width ?? 120, rect?.height ?? 32);
      posRef.current = np;
      setPos(np);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const items: CapsuleItem[] = [
    ...sshSessions
      .filter((s) => !s.visible)
      .map((s) => ({
        key: `ssh:${s.id}`,
        kind: 'ssh' as const,
        id: s.id,
        title: s.title,
        status: s.status,
        order: s.order,
      })),
    ...termSessions
      .filter((s) => !s.visible)
      .map((s) => ({
        key: `term:${s.id}`,
        kind: 'term' as const,
        id: s.id,
        title: s.title,
        status: s.status,
        order: s.order,
      })),
  ].sort((a, b) => a.order - b.order);

  if (items.length === 0) return null;

  const showItem = (it: CapsuleItem): void => {
    if (it.kind === 'ssh') showSshSession(it.id);
    else showTerminal(it.id);
  };
  const closeItem = (it: CapsuleItem): void => {
    if (it.kind === 'ssh') closeSshSession(it.id);
    else closeTerminal(it.id);
  };
  const requestCloseItem = (it: CapsuleItem): void => {
    if (it.kind === 'term' && it.status === 'busy') {
      setCloseConfirm({ id: it.id });
      return;
    }
    closeItem(it);
  };
  const startRename = (it: CapsuleItem): void => {
    setEditingKey(it.key);
    setEditingName(it.title);
  };
  const commitRename = (it: CapsuleItem): void => {
    if (editingKey !== it.key) return;
    const name = editingName.trim();
    if (name) {
      if (it.kind === 'ssh') renameSshSession(it.id, name);
      else renameTerminal(it.id, name);
    }
    setEditingKey('');
  };

  // ---- 整组拖动 ----
  const onDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('input')) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const capsuleEl = target.closest<HTMLElement>('[data-terminal-pill]');
    dragRef.current = {
      active: true,
      moved: false,
      sx: e.clientX,
      sy: e.clientY,
      left: rect.left,
      top: rect.top,
      pressedKey: capsuleEl?.dataset.terminalPill ?? null,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current;
    if (!d?.active) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    if (!d.moved) {
      d.moved = true;
      setDragging(true);
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const np = clampPos(d.left + dx, d.top + dy, rect.width, rect.height);
    posRef.current = np;
    setPos(np);
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current;
    if (!d?.active) return;
    d.active = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (d.moved) {
      if (posRef.current) savePos(posRef.current);
      // 拖动松手后浏览器还会派发一次 click：吞掉它，否则会误恢复窗口
      window.setTimeout(() => {
        if (dragRef.current && !dragRef.current.active) dragRef.current.moved = false;
      }, 0);
    } else if (d.pressedKey) {
      // pointer capture 把 click 目标改成了容器（胶囊自己的 onClick 收不到）：
      // 这里直接按按下时命中的胶囊恢复，并压掉紧随其后的 click（防止重复触发）
      const it = items.find((x) => x.key === d.pressedKey);
      if (it) showItem(it);
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    }
    setDragging(false);
  };

  return (
    <>
      <div
        ref={boxRef}
        className={`tcapsules${dragging ? ' dragging' : ''}`}
        style={pos ? { left: pos.left, top: pos.top } : { right: 16, bottom: 16 }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        {items.map((it) => (
          <div
            key={it.key}
            data-terminal-pill={it.key}
            className={`tcapsule ${it.status}${menu?.item.key === it.key ? ' selected' : ''}`}
            title={it.title}
            onClick={() => {
              if (suppressClickRef.current) {
                suppressClickRef.current = false;
                return;
              }
              if (dragRef.current?.moved) {
                dragRef.current.moved = false;
                return;
              }
              showItem(it);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, item: it });
            }}
          >
            {editingKey === it.key ? (
              <input
                className="tcapsule-input"
                autoFocus
                value={editingName}
                onChange={(e) => setEditingName(e.target.value)}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                onBlur={() => commitRename(it)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitRename(it);
                  else if (e.key === 'Escape') setEditingKey('');
                }}
              />
            ) : (
              <>
                <span className="tcapsule-dot" />
                <span className="tcapsule-name">{it.title}</span>
              </>
            )}
          </div>
        ))}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          mask
          zIndex={400}
          compact
          onClose={() => setMenu(null)}
          items={[
            { label: t('term.capsule.show'), action: () => showItem(menu.item) },
            { label: t('term.capsule.rename'), action: () => startRename(menu.item) },
            { label: t('term.capsule.close'), action: () => requestCloseItem(menu.item) },
          ]}
        />
      )}
      {closeConfirm && (
        <ConfirmModal
          title={t('term.closeBusyTitle')}
          message={t('term.closeBusyMsg')}
          confirmLabel={t('term.closeBusyConfirm')}
          danger
          onConfirm={() => {
            closeTerminal(closeConfirm.id);
            setCloseConfirm(null);
          }}
          onCancel={() => setCloseConfirm(null)}
        />
      )}
    </>
  );
}
