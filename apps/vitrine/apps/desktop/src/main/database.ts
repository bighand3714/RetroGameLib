import Database from 'better-sqlite3';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { crc32 } from 'node:zlib';
import { SQL_INIT_SCHEMA, SUPPORTED_PLATFORMS, scanPlatformDirectory, ScannedWork } from '@vitrine/core';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface WorkRecord {
  id: number;
  platformId: string;
  titleZh: string;
  titleOriginal: string;
  sortTitle: string;
  releaseYear: number;
  developer: string;
  publisher: string;
  genre: string;
  subInfo: string;
  isFavorite: boolean;
  hasMap: boolean;
  badge?: string;
  defaultVariantIndex: number;
  variants: {
    id: string;
    region: string;
    regionLabel: string;
    romCode: string;
    fileName: string;
    releaseDate: string;
    fileSize: string;
    crc32: string;
    frontCover: string;
    sideCover: string;
    backCover: string;
    cartridge: string;
    manualPdf: string;
    description: string;
  }[];
  fanart?: string;
  screenshot?: string;
  map?: string;
  summary: string;
}

export class VitrineDatabase {
  private db: Database.Database;
  private romsDir: string;
  private storageRootId = 0;

  constructor(dbPath: string, romsDir: string) {
    this.romsDir = romsDir;
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.initSchema();
    this.storageRootId = this.ensureStorageRoot();
  }

  private ensureStorageRoot(): number {
    const uri = `file:///${this.romsDir.replace(/\\/g, '/')}`;
    const existing = this.db.prepare(`SELECT id FROM storage_roots WHERE uri = ?`).get(uri) as
      | { id: number }
      | undefined;
    if (existing) return existing.id;

    const result = this.db
      .prepare(
        `INSERT INTO storage_roots (
          kind, uri, display_name, permission_ok, last_scanned_at, created_at
        ) VALUES ('fs', ?, 'VITRINE ROM Library', 1, datetime('now'), datetime('now'))`
      )
      .run(uri);
    return Number(result.lastInsertRowid);
  }

  private initSchema() {
    this.db.exec(SQL_INIT_SCHEMA);

    // 创建 FTS5 三元组分词全文检索虚表 (§4.8)
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS works_fts USING fts5(
        title,
        title_alt,
        publisher,
        developer,
        tokenize = 'trigram'
      );
    `);

    // 预置默认支持平台
    const insertPlatform = this.db.prepare(`
      INSERT OR IGNORE INTO platforms (
        id, name, manufacturer, release_year, family, rom_exts, box_format, accent, view_mode, sort_index
      ) VALUES (
        @id, @name, @manufacturer, @releaseYear, @family, @romExts, @boxFormat, @accent, 'auto', @sortIndex
      )
    `);

    let idx = 0;
    for (const [id, p] of Object.entries(SUPPORTED_PLATFORMS)) {
      insertPlatform.run({
        id: p.id,
        name: p.name,
        manufacturer: p.manufacturer,
        releaseYear: p.releaseYear,
        family: p.family,
        romExts: JSON.stringify(p.extensions),
        boxFormat: p.boxFormat,
        accent: p.accent,
        sortIndex: idx++,
      });
    }
  }

  /**
   * 执行全库扫描并入库
   */
  public scanAll(): void {
    const platforms = ['gb', 'famicom', 'gba', 'sfc', 'n64'];

    const insertWork = this.db.prepare(`
      INSERT INTO works (
        platform_id, title, title_alt, sort_title, year, developer, publisher,
        synopsis, is_favorite, created_at, updated_at
      ) VALUES (
        @platformId, @title, @titleAlt, @sortTitle, @year, @developer, @publisher,
        @synopsis, 0, datetime('now'), datetime('now')
      )
    `);

    const updateWork = this.db.prepare(`
      UPDATE works SET
        title_alt = @titleAlt,
        sort_title = @sortTitle,
        year = @year,
        developer = @developer,
        publisher = @publisher,
        synopsis = @synopsis,
        updated_at = datetime('now')
      WHERE id = @id
    `);

    const deleteFts = this.db.prepare(`DELETE FROM works_fts WHERE rowid = ?`);

    const insertFts = this.db.prepare(`
      INSERT INTO works_fts (rowid, title, title_alt, publisher, developer)
      VALUES (@rowid, @title, @titleAlt, @publisher, @developer)
    `);

    const insertRelease = this.db.prepare(`
      INSERT INTO releases (
        work_id, region, language, version, edition_title, is_default, disc_count
      ) VALUES (
        @workId, @region, @language, @version, @editionTitle, @isDefault, 1
      )
    `);

    const insertFile = this.db.prepare(`
      INSERT INTO files (
        release_id, storage_root_id, locator, file_name, file_size,
        crc32, disc_index, is_missing, scanned_at
      ) VALUES (
        @releaseId, @rootId, @locator, @fileName, @fileSize,
        @crc32, 1, 0, datetime('now')
      )
    `);

    const insertAsset = this.db.prepare(`
      INSERT INTO assets (
        work_id, release_id, kind, source_locator, created_at
      ) VALUES (
        @workId, @releaseId, @kind, @sourceLocator, datetime('now')
      )
    `);

    const checkWorkExists = this.db.prepare(`
      SELECT id FROM works WHERE platform_id = ? AND title = ?
    `);

    for (const plat of platforms) {
      const platDir = path.join(this.romsDir, plat);
      if (!fs.existsSync(platDir)) continue;

      const scannedWorks = scanPlatformDirectory(platDir, plat);

      const tx = this.db.transaction((works: ScannedWork[]) => {
        for (const w of works) {
          const existing = checkWorkExists.get(w.platformId, w.titleZh) as { id: number } | undefined;
          let workId: number;

          if (existing) {
            workId = existing.id;
            updateWork.run({
              id: workId,
              titleAlt: w.titleOriginal,
              sortTitle: w.sortTitle,
              year: w.year ?? null,
              developer: w.developer ?? '',
              publisher: w.publisher ?? '',
              synopsis: w.synopsis ?? `${w.titleZh} (${w.titleOriginal})，典藏复古实体藏品。`,
            });
          } else {
            const result = insertWork.run({
              platformId: w.platformId,
              title: w.titleZh,
              titleAlt: w.titleOriginal,
              sortTitle: w.sortTitle,
              year: w.year ?? null,
              developer: w.developer ?? '',
              publisher: w.publisher ?? '',
              synopsis: w.synopsis ?? `${w.titleZh} (${w.titleOriginal})，典藏复古实体藏品。`,
            });
            workId = Number(result.lastInsertRowid);
          }

          // 同步 FTS（独立 FTS 表没有触发器，重扫时必须显式删除+重建）
          deleteFts.run(workId);
          insertFts.run({
            rowid: workId,
            title: w.titleZh,
            titleAlt: w.titleOriginal,
            publisher: w.publisher ?? '',
            developer: w.developer ?? '',
          });

          // 清理旧版本/资产/文件，防止重复累加（files 通过 release 级联删除）
          this.db.prepare(`DELETE FROM releases WHERE work_id = ?`).run(workId);
          this.db.prepare(`DELETE FROM assets WHERE work_id = ?`).run(workId);

          for (let i = 0; i < w.releases.length; i++) {
            const rel = w.releases[i];
            const relResult = insertRelease.run({
              workId,
              region: rel.region,
              language: rel.region === 'CHS' || rel.region === 'CHT' ? 'zh' : 'ja',
              version: '1.0',
              editionTitle: rel.region,
              isDefault: i === 0 ? 1 : 0,
            });
            const releaseId = Number(relResult.lastInsertRowid);

            insertFile.run({
              releaseId,
              rootId: this.storageRootId,
              locator: rel.filePath,
              fileName: rel.fileName,
              fileSize: rel.fileSize,
              // 真实的物理文件 CRC32（zip 压缩包也按文件字节计算，UI 明确写“文件 CRC32”）
              crc32: crc32(fs.readFileSync(rel.filePath)).toString(16).padStart(8, '0').toUpperCase(),
            });

            for (const asset of rel.assets) {
              insertAsset.run({
                workId,
                releaseId,
                kind: asset.kind,
                sourceLocator: asset.urlPath,
              });
            }
          }
        }
      });

      tx(scannedWorks);
    }

    this.db
      .prepare(`UPDATE storage_roots SET last_scanned_at = datetime('now') WHERE id = ?`)
      .run(this.storageRootId);
  }

  /**
   * 查询平台列表
   */
  public getPlatforms() {
    return this.db.prepare(`SELECT * FROM platforms ORDER BY sort_index ASC`).all();
  }

  /**
   * 查询指定平台（或全部）的逻辑作品完整视图
   */
  public getWorks(platformId?: string): WorkRecord[] {
    let sql = `SELECT * FROM works`;
    const params: any[] = [];
    if (platformId) {
      sql += ` WHERE platform_id = ?`;
      params.push(platformId);
    }
    sql += ` ORDER BY year ASC, sort_title ASC`;

    const rawWorks = this.db.prepare(sql).all(...params) as any[];

    const getReleasesStmt = this.db.prepare(`SELECT * FROM releases WHERE work_id = ? ORDER BY id ASC`);
    const getAssetsStmt = this.db.prepare(`SELECT * FROM assets WHERE work_id = ?`);
    const getFilesStmt = this.db.prepare(`
      SELECT f.*, r.work_id
      FROM files f
      JOIN releases r ON r.id = f.release_id
      WHERE r.work_id = ?
    `);

    return rawWorks.map((rw) => {
      const releases = getReleasesStmt.all(rw.id) as any[];
      const assets = getAssetsStmt.all(rw.id) as any[];
      const files = getFilesStmt.all(rw.id) as any[];

      // 提取通用资产
      const fanartAsset = assets.find((a) => a.kind === 'fanart');
      const ssAsset = assets.find((a) => a.kind === 'ss');
      const mapAsset = assets.find((a) => a.kind === 'map');

      const variants = releases.map((rel, idx) => {
        const coverAsset = assets.find((a) => a.release_id === rel.id && a.kind === 'cover') ||
                           assets.find((a) => a.kind === 'cover');
        const sideAsset = assets.find((a) => a.release_id === rel.id && a.kind === 'spine') ||
                          assets.find((a) => a.kind === 'spine');
        const backAsset = assets.find((a) => a.release_id === rel.id && a.kind === 'back') ||
                          assets.find((a) => a.kind === 'back');
        const cartAsset = assets.find((a) => a.release_id === rel.id && a.kind === 'cart') ||
                          assets.find((a) => a.kind === 'cart');
        const manualAsset = assets.find((a) => a.release_id === rel.id && a.kind === 'manual') ||
                            assets.find((a) => a.kind === 'manual');
        const fileRecord = files.find((file) => file.release_id === rel.id);

        const regionLabels: Record<string, string> = {
          JP: '日版 · 原版',
          WORLD: '世界版 · 英语',
          EN: '美版 / 英文',
          CHS: '简体汉化版',
          CHT: '繁体中文版',
          JU: '日美双版',
          IQUE: '神游官方版',
        };

        return {
          id: `${rw.id}-${rel.id}`,
          region: rel.region,
          regionLabel: regionLabels[rel.region] || `${rel.region} 版`,
          // 没有 DAT 序列号时不伪造；UI 显示“—”与真实文件名。
          romCode: '',
          fileName: fileRecord?.file_name || '',
          releaseDate: rw.year ? String(rw.year) : '',
          fileSize: fileRecord ? formatBytes(fileRecord.file_size) : '—',
          crc32: fileRecord?.crc32 || '—',
          frontCover: coverAsset?.source_locator || '',
          sideCover: sideAsset?.source_locator || '',
          backCover: backAsset?.source_locator || '',
          cartridge: cartAsset?.source_locator || coverAsset?.source_locator || '',
          manualPdf: manualAsset?.source_locator || '',
          description: `${rw.title} · ${rel.region}`,
        };
      });

      return {
        id: rw.id,
        platformId: rw.platform_id,
        titleZh: rw.title,
        titleOriginal: rw.title_alt,
        sortTitle: rw.sort_title,
        releaseYear: rw.year || 0,
        developer: rw.developer || '',
        publisher: rw.publisher || '',
        genre: rw.genres && rw.genres !== '[]' ? rw.genres : '',
        subInfo: `${rw.year || '年份未知'} · ${releases.map((r) => r.region).join(' / ')}`,
        isFavorite: Boolean(rw.is_favorite),
        hasMap: Boolean(mapAsset),
        badge: releases.length > 1 ? `${releases.length} 版` : undefined,
        defaultVariantIndex: 0,
        variants,
        fanart: fanartAsset?.source_locator,
        screenshot: ssAsset?.source_locator,
        map: mapAsset?.source_locator,
        summary: rw.synopsis || rw.title,
      };
    });
  }

  /**
   * 收藏状态切换
   */
  public toggleFavorite(workId: number): boolean {
    const current = this.db.prepare(`SELECT is_favorite FROM works WHERE id = ?`).get(workId) as any;
    if (!current) return false;
    const nextState = current.is_favorite ? 0 : 1;
    this.db.prepare(`UPDATE works SET is_favorite = ?, updated_at = datetime('now') WHERE id = ?`).run(nextState, workId);
    return Boolean(nextState);
  }

  /**
   * FTS5 全文搜索
   */
  public searchWorks(keyword: string): WorkRecord[] {
    if (!keyword.trim()) return this.getWorks();
    const rows = this.db.prepare(`
      SELECT rowid FROM works_fts WHERE works_fts MATCH ? ORDER BY rank
    `).all(keyword) as { rowid: number }[];

    const ids = rows.map((r) => r.rowid);
    if (ids.length === 0) return [];

    const placeholders = ids.map(() => '?').join(',');
    const rawWorks = this.db.prepare(`SELECT * FROM works WHERE id IN (${placeholders})`).all(...ids) as any[];

    // 复用映射逻辑
    return this.getWorks().filter((w) => ids.includes(w.id));
  }
}
