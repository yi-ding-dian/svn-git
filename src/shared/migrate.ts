/** 工作台迁移文件（.svnmig）的共享格式定义：前端加密/解密与服务端导出/导入共用。
 *
 *  迁移内容 = 凭据 + 界面偏好 + 用户勾选的 **Git 项目**（只迁 git：导入后靠 GitHub 克隆恢复，
 *  svn / 文件夹项目不在本功能范围）。文件里的凭据是明文 payload 经用户口令加密后的密文，
 *  加密/解密在前端 Web Crypto 完成，口令不经过服务端、不落盘。
 */

/** 文件外层标识（解密前就能识别） */
export const MIGRATE_FORMAT = 'svn-git-migrate';
export const MIGRATE_VERSION = 1;

/** 迁移的 Git 项目（字段与 history.json 的 HistoryItem 对齐，type 固定 git） */
export interface MigrateProject {
  path: string;
  type: 'git';
  /** 打开时的操作范围（相对仓库根的子项目） */
  scope?: string;
  fav?: boolean;
  remark?: string;
  lastOpened: number;
  /** 远端克隆地址（origin）：新电脑上项目不存在时，导入结果页可直接用它克隆 */
  url?: string;
}

/** 凭据与全局配置（只含可跨机器迁移的部分；SSH 私钥路径等本机路径不迁移） */
export interface MigrateCredentials {
  git?: { username: string; password: string };
  lang?: string;
  /** GitHub 下载加速偏好（公开仓库的克隆加速，跨机器可用） */
  update?: { githubDownloadProxy?: boolean; githubDownloadProxyUrl?: string };
}

/** 解密后的完整迁移数据 */
export interface MigratePayload {
  /** 导出时间（ISO） */
  exportedAt: string;
  appVersion?: string;
  credentials: MigrateCredentials;
  projects: MigrateProject[];
  /** localStorage 里的界面偏好键值（白名单见 client/shared/migrate-prefs.ts） */
  prefs: Record<string, string>;
}

/** 落盘/下载的文件外层：口令加密后的密文 */
export interface MigrateFile {
  format: typeof MIGRATE_FORMAT;
  version: number;
  createdAt: string;
  appVersion?: string;
  kdf: {
    name: 'PBKDF2';
    hash: 'SHA-256';
    iterations: number;
    salt: string;
  };
  cipher: {
    name: 'AES-GCM';
    iv: string;
  };
  /** base64 密文 */
  data: string;
}

/** 导出接口响应 */
export interface MigrateExportResponse {
  ok: boolean;
  credentials: MigrateCredentials;
  projects: MigrateProject[];
}

/** 导入接口响应 */
export interface MigrateImportResponse {
  ok: boolean;
  /** 是否写入了 git 凭据 */
  credentialsImported: boolean;
  /** 本机已有全局凭据：保留了本机的，没有用文件里的覆盖 */
  credentialsKept?: boolean;
  /** 合并进最近项目的条数 */
  projectsImported: number;
  /** 本机还不存在的项目（导入不自动克隆，前端列出让用户逐项克隆） */
  missing?: { path: string; url?: string }[];
  message?: string;
}
