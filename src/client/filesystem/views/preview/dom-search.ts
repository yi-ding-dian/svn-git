/** 预览正文的 DOM 级搜索：给渲染后的文本节点里的命中词包 <mark>（当前项加 active）。
 *  用于 Markdown 渲染预览与 Word（docx-preview）预览——这些正文不是按源码行渲染的 DOM，
 *  预览搜索按源码行号定位用不上（Excel 是 React 管理的表格，用单元格高亮，不走这里）。 */

export const SEARCH_MARK_CLASS = 'dom-search-hit';

/** 总是跳过的界面文字区域（代码块「复制」按钮等） */
const BASE_SKIP = '.md-copy, script, style';

/** 清除上次搜索加的 <mark>：拆回原文本节点并合并，避免反复搜索把文本节点越切越碎 */
export function clearSearchMarks(root: HTMLElement): void {
  const marks = Array.from(root.querySelectorAll(`mark.${SEARCH_MARK_CLASS}`));
  if (marks.length === 0) return;
  const parents = new Set<Node>();
  for (const m of marks) {
    const parent = m.parentNode;
    if (!parent) continue;
    while (m.firstChild) parent.insertBefore(m.firstChild, m);
    parent.removeChild(m);
    parents.add(parent);
  }
  parents.forEach((p) => p.normalize());
}

/** 在渲染后的正文文本节点里查找查询词（不区分大小写），包裹 mark 并返回命中数；
 *  当前项加 active 类名。跨行内标签（加粗/链接中间断开的词）不合并匹配。
 *  extraSkip：额外要跳过的区域选择器（如界面提示文字），与基础跳过项合并。 */
export function markSearchHits(root: HTMLElement, query: string, activeIndex: number, extraSkip = ''): number {
  const q = query.toLowerCase();
  if (!q) return 0;
  const skip = extraSkip ? `${BASE_SKIP}, ${extraSkip}` : BASE_SKIP;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = (node as Text).parentElement;
      if (!parent || !node.nodeValue) return NodeFilter.FILTER_REJECT;
      if (parent.closest(skip)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: Text[] = [];
  let n: Node | null;
  while ((n = walker.nextNode())) nodes.push(n as Text);
  let count = 0;
  for (const node of nodes) {
    const value = node.nodeValue ?? '';
    const lower = value.toLowerCase();
    if (!lower.includes(q)) continue;
    const positions: number[] = [];
    let idx = lower.indexOf(q);
    while (idx >= 0) {
      positions.push(idx);
      idx = lower.indexOf(q, idx + q.length);
    }
    if (positions.length === 0) continue;
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const pos of positions) {
      if (pos > last) frag.appendChild(document.createTextNode(value.slice(last, pos)));
      const mark = document.createElement('mark');
      mark.className = SEARCH_MARK_CLASS;
      mark.dataset.domHit = String(count++);
      mark.textContent = value.slice(pos, pos + q.length);
      frag.appendChild(mark);
      last = pos + q.length;
    }
    if (last < value.length) frag.appendChild(document.createTextNode(value.slice(last)));
    node.parentNode?.replaceChild(frag, node);
  }
  if (count > 0) {
    const active = ((activeIndex % count) + count) % count;
    root.querySelector<HTMLElement>(`mark.${SEARCH_MARK_CLASS}[data-dom-hit="${active}"]`)?.classList.add('active');
  }
  return count;
}
