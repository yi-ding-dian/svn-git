/** GitHub 圆形头像：图片加载失败或无地址时回退内置默认头像（灰底人形 SVG，不依赖网络）。
 *
 *  放在 ui/：仓库信息弹窗、我的 GitHub 仓库列表、账户配置三个业务域共用。
 *  默认头像用内联 SVG 而不是外链占位图：断网/被墙时占位图同样加载不出来，
 *  内联的才能保证"始终有个头像"。 */
import React, { useState } from 'react';

export function GitHubAvatar(props: {
  /** 头像 URL（GitHub 的 avatar_url）；空串 = 直接显示默认头像 */
  url?: string;
  /** 直径（像素），默认 20 */
  size?: number;
  /** 悬浮提示（如登录名） */
  title?: string;
}) {
  const size = props.size ?? 20;
  const url = props.url ?? '';
  // 记录"加载失败的那个 URL"而不是布尔值：URL 变了（换项目/换账号）自动重新尝试加载
  const [failedUrl, setFailedUrl] = useState('');
  const showImg = url !== '' && failedUrl !== url;
  return (
    <span
      title={props.title}
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        overflow: 'hidden',
        flexShrink: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#c9d1d9',
        verticalAlign: 'middle',
      }}
    >
      {showImg ? (
        <img
          src={url}
          width={size}
          height={size}
          alt=""
          draggable={false}
          onError={() => setFailedUrl(url)}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      ) : (
        <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
          <rect width="24" height="24" fill="#c9d1d9" />
          <circle cx="12" cy="9.2" r="3.8" fill="#fff" />
          <path d="M4.5 21c.5-4.2 3.7-6.6 7.5-6.6s7 2.4 7.5 6.6z" fill="#fff" />
        </svg>
      )}
    </span>
  );
}
