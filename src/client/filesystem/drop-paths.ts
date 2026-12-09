/** 拖入上传的路径改写（纯函数，独立文件便于单测）。
 *
 *  拖入的文件夹与目标目录同名（把 X 拖进 .../X）时，按文件管理器习惯**合并进当前目录**，
 *  不再套一层 X/X（否则会得到 .../X/X/文件，更新同名文件时还会撞权限问题）。
 *  只有全部条目都在这层同名目录下时才剥离；混合拖入（文件 + 同名目录）保持原样，避免歧义。 */
export function mergeSameNamePaths<T extends { path: string }>(items: T[], targetDir: string): T[] {
  const base = targetDir.split('/').filter(Boolean).pop() ?? '';
  if (!base) return items;
  const prefix = `${base}/`;
  if (!items.every((i) => i.path.startsWith(prefix))) return items;
  return items.map((i) => ({ ...i, path: i.path.slice(prefix.length) })).filter((i) => i.path !== '');
}
