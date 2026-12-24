/** 共享徽标/面板文案：按当前访问模式（局域网 / 自定义 IP / 密码访问）取对应文案，
 *  不再一律写「局域网共享」。只读/可写不放进徽标（Tooltip 与面板里单独说明）。 */
import { t } from '../../shared/i18n/index.js';
import type { ShareMode } from '../../shared/share.js';

/** 本机徽标主文案 */
export function hostBadgeLabel(mode: ShareMode): string {
  if (mode === 'custom') return t('share.hostBadgeCustom');
  if (mode === 'password') return t('share.hostBadgePassword');
  return t('share.hostBadge');
}

/** 远程访客徽标主文案 */
export function remoteBadgeLabel(mode: ShareMode): string {
  if (mode === 'custom') return t('share.remoteBadgeCustom');
  if (mode === 'password') return t('share.remoteBadgePassword');
  return t('share.sharedBadge');
}

/** 模式短名（面板标题用） */
export function modeShortLabel(mode: ShareMode): string {
  if (mode === 'custom') return t('share.modeCustom');
  if (mode === 'password') return t('share.modePassword');
  return t('share.modeLan');
}

/** Tooltip / 面板里的「访问范围」说明 */
export function scopeNote(mode: ShareMode): string {
  if (mode === 'custom') return t('share.scopeNoteCustom');
  if (mode === 'password') return t('share.scopeNotePassword');
  return t('share.scopeNoteLan');
}
