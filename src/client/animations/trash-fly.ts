/** 删除到回收站：把行「丢出屏幕」的动画。
 *  **时机**：等删除请求成功后再播（captureRowsForTrash → 请求 → playRowsToTrash）。
 *  以前的实现是点确认即播：回收站不可用/权限不足时行飞走了又回来，视觉上像「已经删掉」，
 *  用户会误解。现在失败（含二次确认前）不播，只有真正删除成功的行才飞。
 *  视觉：行的替身沿右侧加速甩出屏幕 + 顺时针旋转 + 轻微缩小；多选按 35ms 错峰依次
 *  起飞（行多时错峰窗口封顶 560ms）——「哗啦一把扫出去」。
 *  实现要点：文件列表容器是 overflow:auto，行就地 transform 飞出会被裁剪——先克隆一个
 *  fixed 替身（脱离容器），原行加 .anim-fly-hidden 隐藏（visibility 保留占位不塌缩，
 *  等刷新自然重排；动画结束移除隐藏类兜底）。 */
import { findRowEl, prefersReducedMotion } from './shared.js';

const FLY_MS = 620; // 单行飞行时长
const STAGGER_MS = 35; // 多选错峰步长
const STAGGER_CAP_MS = 560; // 错峰窗口封顶（行多时不拖长）

export interface TrashShot {
  rel: string;
  /** 行的克隆替身（尚未插入 DOM） */
  ghost: HTMLElement;
  rect: { left: number; top: number; width: number; height: number };
}

/** 请求前捕获可见行的位置与替身（不播、不隐藏）。
 *  行在请求返回后可能已被列表刷新移除，所以必须提前克隆。 */
export function captureRowsForTrash(rels: string[]): TrashShot[] {
  if (prefersReducedMotion()) return []; // 减少动效：不飞，列表照常刷新
  const vh = window.innerHeight;
  const shots: TrashShot[] = [];
  for (const rel of rels) {
    const el = findRowEl(rel);
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 8 || rect.bottom < 0 || rect.top > vh) continue; // 视口外不飞
    const ghost = el.cloneNode(true) as HTMLElement;
    // 替身不再是"列表里的行"：摘掉定位属性，后续动画查询不会误抓它
    ghost.removeAttribute('data-fs-rel');
    ghost.removeAttribute('data-dir-rel');
    shots.push({ rel, ghost, rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height } });
  }
  return shots;
}

/** 删除成功后播放捕获到的行（只传真正成功的项；失败项不传就不飞）。 */
export function playRowsToTrash(shots: TrashShot[]): void {
  if (!shots.length || prefersReducedMotion()) return;
  const vw = window.innerWidth;

  shots.forEach(({ rel, ghost, rect }, i) => {
    // 逐属性设置（不能 cssText 整体覆盖——行自带 inline style：缩进/选中底色要照抄）
    Object.assign(ghost.style, {
      position: 'fixed',
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      margin: '0',
      pointerEvents: 'none',
      zIndex: '290',
    });
    ghost.classList.add('anim-fly-ghost');
    document.body.appendChild(ghost);
    // 行若还在（刷新尚未完成）：隐藏原行，等刷新移除；不在则只播替身
    findRowEl(rel)?.classList.add('anim-fly-hidden');

    // 飞出目标：屏幕右缘之外；轻微上飘 + 顺时针旋转（每行随机一点，成排飞出更自然）
    const dx = vw + rect.width * 0.6 - rect.left;
    const dy = -6 - Math.random() * 18;
    const rot = 12 + Math.random() * 13;
    const anim = ghost.animate(
      [
        { transform: 'translate(0, 0) rotate(0deg) scale(1)' },
        // 中段过半：放一点水平位移和旋转，让加速曲线更"甩"（起步缓、末端冲出去）
        { transform: `translate(${(dx * 0.5).toFixed(1)}px, ${(dy * 0.45).toFixed(1)}px) rotate(${(rot * 0.3).toFixed(1)}deg) scale(0.985)`, offset: 0.5 },
        { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) rotate(${rot.toFixed(1)}deg) scale(0.9)` },
      ],
      {
        duration: FLY_MS,
        delay: Math.min(i * STAGGER_MS, STAGGER_CAP_MS),
        easing: 'cubic-bezier(.45,.05,.85,.3)', // 加速甩出（末端冲出去）
        fill: 'both', // delay 期间停原位（原行已隐藏，衔接不闪）、结束保持出屏
      },
    );
    const done = () => {
      ghost.remove();
      // 兜底恢复：行还在列表里（刷新未完成/被 React 复用）时别让它一直隐形
      findRowEl(rel)?.classList.remove('anim-fly-hidden');
    };
    anim.addEventListener('finish', done);
    anim.addEventListener('cancel', done);
  });
}

/** 兼容旧入口：立即捕获并播放（不等待结果）。新代码请走 capture → 请求 → play。 */
export function flyRowsToTrash(rels: string[]): void {
  playRowsToTrash(captureRowsForTrash(rels));
}
