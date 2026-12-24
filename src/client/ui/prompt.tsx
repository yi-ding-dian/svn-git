/** 通用提示类弹窗：InfoModal（单按钮说明）/ ConfirmModal（确认 + 可选副操作） */
import React from 'react';
import { t } from '../../shared/i18n/index.js';
import { ResizableModal } from './modal-shell.js';
import { CommandPreview } from './command-preview.js';

/** 信息提示弹窗（单按钮，用于"不可操作"类说明提示） */
export function InfoModal(props: { title: string; message: React.ReactNode; onClose: () => void; zIndex?: number }) {
  return (
    // zIndex：从浮层面板（通知列表等，z 300）里点开时传高值，否则会被面板盖住
    <div className="modal-mask" style={props.zIndex ? { zIndex: props.zIndex } : undefined}>
      <ResizableModal width={440} minWidth={420} onEsc={props.onClose}>
        <h3>{props.title}</h3>
        <div className="body" style={{ whiteSpace: 'pre-wrap' }}>
          {/* 内层文本流容器：body 是 flex column，message 若是裸片段（无外层元素）会被拆成一行一个段，
              包一层 div 让文本自然内联（行宽不足才换行），所有调用方一致 */}
          <div style={{ lineHeight: 1.7 }}>{props.message}</div>
        </div>
        <div className="foot">
          {/* 知道了 */}
          <button className="primary" onClick={props.onClose}>{t('ui.modal.gotIt')}</button>
        </div>
      </ResizableModal>
    </div>
  );
}

export function ConfirmModal(props: {
  /** 弹窗标题（可含 SVG 图标，如 <IconErr/> 推送失败） */
  title: React.ReactNode;
  message: React.ReactNode;
  danger?: boolean;
  confirmLabel?: string;
  secondaryLabel?: string;
  /** 副按钮是否红色（危险选项） */
  secondaryDanger?: boolean;
  /** 隐藏「取消」按钮：仅"知道了"一种回应（信息型通知） */
  hideCancel?: boolean;
  /** 命令预览：鼠标悬浮按钮时显示将执行的命令 */
  confirmCmd?: string;
  secondaryCmd?: string;
  /** 命令预览面板（多条命令）：默认折叠，danger 时展开 */
  commands?: string[];
  /** 弹窗宽度（默认 440） */
  width?: number;
  /** 层级：从浮层面板（如共享在线面板，z 300）里点开时传高值，否则会被面板盖住 */
  zIndex?: number;
  /** 确认回调（带点击事件——个别调用方需要起点坐标做飞行动画；无参函数同样兼容） */
  onConfirm: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onCancel: () => void;
  onSecondary?: () => void;
}) {
  return (
    <div className="modal-mask" style={props.zIndex ? { zIndex: props.zIndex } : undefined}>
      <ResizableModal width={props.width ?? 440} minWidth={420} onEsc={props.onCancel}>
        <h3>{props.title}</h3>
        <div className="body" style={{ whiteSpace: 'pre-wrap' }}>
          {/* 内层文本流容器：body 是 flex column，message 若是裸片段（无外层元素）会被拆成一行一个段，
              包一层 div 让文本自然内联（行宽不足才换行），所有调用方一致 */}
          <div style={{ lineHeight: 1.7 }}>{props.message}</div>
          {props.commands && props.commands.length > 0 && (
            <CommandPreview commands={props.commands} defaultOpen={props.danger} danger={props.danger} />
          )}
        </div>
        <div className="foot">
          {/* 取消 */}
          {!props.hideCancel && <button onClick={props.onCancel}>{t('common.cancel')}</button>}
          {props.secondaryLabel && props.onSecondary && (
            <button
              className={props.secondaryDanger ? 'danger' : 'primary'}
              onClick={props.onSecondary}
              title={props.secondaryCmd ? `${props.secondaryCmd}` : undefined}
            >
              {props.secondaryLabel}
            </button>
          )}
          <button
            className={props.danger ? 'danger' : 'primary'}
            onClick={props.onConfirm}
            title={props.confirmCmd ? `${props.confirmCmd}` : undefined}
          >
            {/* 确认 */}
            {props.confirmLabel ?? t('ui.modal.confirm')}
          </button>
        </div>
      </ResizableModal>
    </div>
  );
}
