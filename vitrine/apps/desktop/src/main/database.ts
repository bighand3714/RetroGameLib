import Database from 'better-sqlite3';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { SQL_INIT_SCHEMA, SUPPORTED_PLATFORMS, scanPlatformDirectory, ScannedWork } from '@vitrine/core';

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

  constructor(dbPath: string, romsDir: string) {
    this.romsDir = romsDir;
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.initSchema();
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
          } else {
            const yearGuess = w.titleZh.includes('19') ? parseInt(w.titleZh.match(/\b(19\d\d)\b/)?.[1] || '1990') : 1990;
            const res = insertWork.run({
              platformId: w.platformId,
              title: w.titleZh,
              titleAlt: w.titleOriginal,
              sortTitle: w.sortTitle,
              year: yearGuess,
              developer: '任天堂 (Nintendo)',
              publisher: '任天堂 (Nintendo)',
              synopsis: `${w.titleZh} (${w.titleOriginal})，典藏复古实体藏品。`,
            });
            workId = Number(res.lastInsertRowid);

            insertFts.run({
              rowid: workId,
              title: w.titleZh,
              titleAlt: w.titleOriginal,
              publisher: '任天堂 (Nintendo)',
              developer: '任天堂 (Nintendo)',
            });
          }

          // 清理旧版本防止重复累加
          this.db.prepare(`DELETE FROM releases WHERE work_id = ?`).run(workId);
          this.db.prepare(`DELETE FROM assets WHERE work_id = ?`).run(workId);

          for (let i = 0; i < w.releases.length; i++) {
            const rel = w.releases[i];
            const relRes = insertRelease.run({
              workId,
              region: rel.region,
              language: rel.region === 'CHS' || rel.region === 'CHT' ? 'zh' : 'ja',
              version: '1.0',
              editionTitle: rel.region,
              isDefault: i === 0 ? 1 : 0,
            });
            const releaseId = Number(relRes.lastInsertRowid);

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

    return rawWorks.map((rw) => {
      const releases = getReleasesStmt.all(rw.id) as any[];
      const assets = getAssetsStmt.all(rw.id) as any[];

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

        const regionLabels: Record<string, string> = {
          JP: '日版 · 原版',
          WORLD: '世界版 · 英语',
          EN: '美版 / 英文',
          CHS: '简体汉化版',
          CHT: '繁体中文版',
          JU: '日美双版',
        };

        return {
          id: `${rw.id}-${rel.id}`,
          region: rel.region,
          regionLabel: regionLabels[rel.region] || `${rel.region} 版`,
          romCode: `DMG-${rel.region}-${rw.id}`,
          releaseDate: rw.year ? `${rw.year}-01-01` : '1990-01-01',
          fileSize: '512 KB',
          crc32: '8BD09C34',
          frontCover: coverAsset?.source_locator || '',
          sideCover: sideAsset?.source_locator || '',
          backCover: backAsset?.source_locator || '',
          cartridge: cartAsset?.source_locator || coverAsset?.source_locator || '',
          manualPdf: manualAsset?.source_locator || '',
          description: `${rw.title} [${rel.region}] 实体包装复刻版。`,
        };
      });

      return {
        id: rw.id,
        platformId: rw.platform_id,
        titleZh: rw.title,
        titleOriginal: rw.title_alt,
        sortTitle: rw.sort_title,
        releaseYear: rw.year || 1990,
        developer: rw.developer,
        publisher: rw.publisher,
        genre: rw.genres || '经典复古',
        subInfo: `${rw.year || 1990} · ${releases.map((r) => r.region).join(' / ')}`,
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
