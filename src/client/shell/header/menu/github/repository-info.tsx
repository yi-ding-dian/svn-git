/** GitHub 仓库信息（描述 / Star / 语言构成）：只对 origin 指向 github.com 的项目存在——
 *  其他远程（自建 git / GitLab / 无远程）这项整个不出现（用户定稿），不是灰置。 */
import React, { useEffect, useState } from 'react';
import { t } from '../../../../../shared/i18n/index.js';
import { get } from '../../../../shared/api.js';
import { GitHubAvatar } from '../../../../ui/github-avatar.js';
import type { ToolDef } from '../types.js';
import { isGithubRemote } from './shared.js';

/** 菜单图标：显示当前 GitHub 账号头像（/api/github-identity 服务端有 30 分钟缓存；
 *  拉不到/图片加载失败时 GitHubAvatar 回退默认头像） */
function GitHubAccountIcon() {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let cancelled = false;
    get
      .githubIdentity()
      .then((r) => {
        if (!cancelled && r.ok) setUrl(r.avatarUrl ?? '');
      })
      .catch(() => {
        /* 查不到：显示默认头像 */
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return <GitHubAvatar url={url} size={16} />;
}

export const githubRepositoryInfoTool: ToolDef = {
  key: 'githubRepo', zone: 'menu', menuLabelKey: 'shell.tool.githubRepo',
  visible: (c) => c.repoType === 'git' && isGithubRemote(c),
  render: (c) => ({
    icon: <GitHubAccountIcon />,
    label: t('shell.tool.githubRepo'),
    title: t('shell.tool.githubRepoTitle'),
    onClick: () => c.setModal({ type: 'github-repo' }),
  }),
};
