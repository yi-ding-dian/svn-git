/** 工作台迁移 API：导出（凭据 + 勾选项目）与导入。仅本机可用（服务端已限制远程访问）。 */
import { api, json } from './core.js';
import type {
  MigrateCredentials,
  MigrateExportResponse,
  MigrateImportResponse,
  MigrateProject,
} from '../../../shared/migrate.js';

export const postMigrate = {
  /** 取导出数据：服务端返回明文凭据，前端负责口令加密后下载 */
  exportData: (paths: string[], signal?: AbortSignal) =>
    api<MigrateExportResponse>('/api/migrate-export', json({ paths }, signal)),
  /** 写回凭据与项目清单（偏好由前端写 localStorage） */
  importData: (credentials: MigrateCredentials, projects: MigrateProject[], signal?: AbortSignal) =>
    api<MigrateImportResponse>('/api/migrate-import', json({ credentials, projects }, signal)),
};
