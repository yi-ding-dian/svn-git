/** 复制文本到剪贴板（浏览器 / 局域网共享通用）。
 *
 *  `navigator.clipboard` 只在**安全上下文**可用（HTTPS 或 localhost）。
 *  通过共享地址 `http://192.168.x.x:23456` 访问时是非安全上下文，navigator.clipboard 为
 *  undefined，原来的 `navigator.clipboard?.writeText()` 会静默失败——远程用户点了「复制路径」
 *  看起来毫无反应。这里回退到隐藏 textarea + document.execCommand('copy')（非安全上下文可用）。
 *
 *  返回是否成功：调用方据此提示，别再静默失败。 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 权限被拒 / 非安全上下文：走回退 */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    // 移出视口 + 透明：不能让页面闪一下滚动条
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    ta.style.opacity = '0';
    ta.setAttribute('readonly', '');
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/** 复制富文本到剪贴板：同时写 text/html 与 text/plain（表格选区粘贴到 WPS/Excel 还原结构，
 *  纯文本处仍能粘贴）。剪贴板富文本 API 不可用/被拒时回退为只写纯文本。 */
export async function copyRichText(text: string, html: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        }),
      ]);
      return true;
    }
  } catch {
    /* 权限被拒 / 非安全上下文：回退纯文本 */
  }
  return copyText(text);
}
