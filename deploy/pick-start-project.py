#!/usr/bin/env python3
"""部署后默认打开的项目选择（供 WSL 部署脚本调用）。

规则：
  1. 最近项目（~/.config/svngit/history.json）里带星标（fav）的项目，按最近打开排序
  2. 没有星标：退到最近打开的项目
  3. 排除部署目录本身（basename 以 svn-git- 开头）和已不存在的路径
  4. 都没有：不输出（调用方保持默认 cwd 启动）

用法：START=$(python3 pick-start-project.py) && SVNGIT_DIR="$START" ./node/bin/node dist/main/index.js -d
"""
import json
import os


def main() -> None:
    path = os.path.expanduser('~/.config/svngit/history.json')
    try:
        with open(path, encoding='utf-8') as f:
            items = json.load(f)
    except Exception:
        return
    if not isinstance(items, list):
        return

    def usable(item: dict) -> bool:
        p = item.get('path') or ''
        return bool(p) and os.path.isdir(p) and not os.path.basename(p.rstrip('/')).startswith('svn-git-')

    favs = [x for x in items if isinstance(x, dict) and x.get('fav') and usable(x)]
    if not favs:
        favs = [x for x in items if isinstance(x, dict) and usable(x)]
    if not favs:
        return
    favs.sort(key=lambda x: x.get('lastOpened', 0), reverse=True)
    print(favs[0]['path'])


if __name__ == '__main__':
    main()
