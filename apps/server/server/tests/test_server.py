"""RetroGameLib 服务端核心自动化测试。"""
from __future__ import annotations

import base64
import http.cookiejar
import io
import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
import zipfile
import zlib
from pathlib import Path
from unittest import mock
from PIL import Image

from server.app import create_server
from server.config import PLATFORM_CATALOG, ROMS_EXAMPLE_DIR, ServerPaths
from server.db import LibraryDB
from server.fsutil import atomic_write_json, read_json
from server.network import build_lan_info, detect_lan_ipv4_addresses
from server.scanner import (
    parse_rom_filename,
    scan_all_platforms,
    scan_platform,
    scrape_first_per_platform,
)
from server.ss_client import check_and_crop_gba_us_side


def _make_zip_bytes(inner_name: str, inner_bytes: bytes) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(inner_name, inner_bytes)
    return buf.getvalue()


def _make_png(path: Path, size: tuple[int, int], color: tuple[int, int, int, int]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGBA", size, color).save(path, format="PNG")


def _http_json(
    url: str,
    method: str = "GET",
    payload: object | None = None,
    token: str = "",
    headers: dict[str, str] | None = None,
) -> tuple[int, object]:
    request_headers = dict(headers or {})
    if token:
        request_headers["Authorization"] = f"Bearer {token}"
    body = None
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        request_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=body, method=method, headers=request_headers)
    try:
        with urllib.request.urlopen(req) as resp:
            raw = resp.read()
            status = resp.status
    except urllib.error.HTTPError as exc:
        status = exc.code
        raw = exc.read()
    try:
        data = json.loads(raw.decode("utf-8")) if raw else {}
    except Exception:
        data = raw
    return status, data


class RetroServerTests(unittest.TestCase):
    def setUp(self) -> None:
        # 旧集成测试覆盖的是无账户的单机本地模式；账户模式由专门的测试验证。
        self._old_insecure = os.environ.get("RETRO_ALLOW_INSECURE_LOCAL")
        os.environ["RETRO_ALLOW_INSECURE_LOCAL"] = "1"

    def tearDown(self) -> None:
        if self._old_insecure is None:
            os.environ.pop("RETRO_ALLOW_INSECURE_LOCAL", None)
        else:
            os.environ["RETRO_ALLOW_INSECURE_LOCAL"] = self._old_insecure

    def test_scan_roms_example_readonly(self) -> None:
        roms_example = ROMS_EXAMPLE_DIR
        self.assertTrue(roms_example.exists())
        before_files = sorted(p.relative_to(roms_example).as_posix() for p in roms_example.rglob("*"))

        with tempfile.TemporaryDirectory() as tmp:
            paths = ServerPaths(roms_root=roms_example, data_root=Path(tmp) / "RetroGameLib")
            paths.ensure_data_dirs()
            db = LibraryDB(paths.db_file)
            summary = scan_all_platforms(paths, db, enable_scrape=False)

            self.assertEqual(summary["platforms_scanned"], len(PLATFORM_CATALOG))
            self.assertEqual(summary["works"], 59)
            self.assertEqual(summary["releases"], 59)

            after_files = sorted(p.relative_to(roms_example).as_posix() for p in roms_example.rglob("*"))
            self.assertEqual(before_files, after_files)

    def test_ssid_lookup_automerge_and_http_lifecycle(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            (roms_root / "famicom").mkdir(parents=True)
            (roms_root / "psx").mkdir(parents=True)
            (roms_root / "arcade").mkdir(parents=True)

            # 1) 两份同作品不同区/汉化 ROM
            orig_rom_data = b"NES_ORIGINAL_CASTLEVANIA_3_BYTES"
            orig_crc = format(zlib.crc32(orig_rom_data) & 0xFFFFFFFF, "08x")
            (roms_root / "famicom" / "Akumajou Densetsu [恶魔城传说][JP].zip").write_bytes(
                _make_zip_bytes("Akumajou Densetsu.nes", orig_rom_data)
            )
            (roms_root / "famicom" / "Castlevania III [恶魔城3][CHS].zip").write_bytes(
                _make_zip_bytes("Castlevania III CHS.nes", b"PATCHED_CHS_BYTES")
            )

            # 2) 多碟 .m3u + .cue/.bin 光盘 & 街机 BIOS 过滤
            psx_dir = roms_root / "psx"
            (psx_dir / "Final Fantasy VII (Disc 1).bin").write_bytes(b"DISC1_TRACK_DATA")
            (psx_dir / "Final Fantasy VII (Disc 1).cue").write_text(
                'FILE "Final Fantasy VII (Disc 1).bin" BINARY\n  TRACK 01 MODE2/2352\n',
                encoding="utf-8",
            )
            (psx_dir / "Final Fantasy VII (Disc 2).chd").write_bytes(b"DISC2_CHD_DATA")
            (psx_dir / "Final Fantasy VII [最终幻想7][CHS].m3u").write_text(
                "Final Fantasy VII (Disc 1).cue\nFinal Fantasy VII (Disc 2).chd\n",
                encoding="utf-8",
            )
            (roms_root / "arcade" / "neogeo.zip").write_bytes(_make_zip_bytes("sp-s2.sp1", b"BIOS"))

            # 3) 预置本地 raw + media/metadata.json + GameFAQs + 图像素材
            paths = ServerPaths(roms_root=roms_root, data_root=data_root)
            paths.ensure_data_dirs()
            atomic_write_json(
                paths.raw_dir / "famicom_1278.json",
                {
                    "response": {
                        "jeu": {
                            "id": "1278",
                            "roms": [{"romcrc": orig_crc.upper(), "romtaille": str(len(orig_rom_data))}],
                        }
                    }
                },
            )
            gdir = paths.media_dir / "famicom" / "1278"
            atomic_write_json(
                gdir / "metadata.json",
                {
                    "id": "1278",
                    "platform_id": "famicom",
                    "title": "Akumajou Densetsu",
                    "titles": {"ss": "Castlevania 3", "jp": "Akumajou Densetsu", "us": "Castlevania III"},
                    "synopses": {"en": "Belmont awakens."},
                    "release_dates": {"jp": "1989-12-22"},
                    "developer": "Konami",
                    "publisher": "Konami",
                    "genres": ["Platform"],
                    "players": "1",
                    "rating": "18",
                    "regions_available": ["jp", "us", "wor"],
                    "gamefaqs_key": "nes_587424_castlevania_iii",
                    "gamefaqs_id": "587424",
                    "media_inventory": [
                        {"type": "screenshot", "region": "wor", "filename": "screenshot_wor.png", "url": "/media/famicom/1278/screenshot_wor.png", "downloaded": True},
                        {"type": "box3d", "region": "jp", "filename": "box3d_jp.png", "url": "/media/famicom/1278/box3d_jp.png", "downloaded": True},
                        {"type": "support", "region": "jp", "filename": "support_jp.png", "url": "/media/famicom/1278/support_jp.png", "downloaded": True},
                        {"type": "wheel", "region": "jp", "filename": "wheel_jp.png", "url": "/media/famicom/1278/wheel_jp.png", "downloaded": True},
                    ],
                },
            )
            atomic_write_json(
                paths.gamefaqs_dir / "nes_587424_castlevania_iii.json",
                {
                    "game": {
                        "title": "Castlevania III: Dracula's Curse",
                        "community_stats": {"metascore": 89, "rating": {"score": 4.4}},
                    }
                },
            )
            _make_png(gdir / "screenshot_wor.png", (320, 240), (30, 60, 120, 255))
            _make_png(gdir / "box3d_jp.png", (200, 280), (180, 40, 40, 255))
            _make_png(gdir / "support_jp.png", (160, 110), (140, 20, 20, 255))
            _make_png(gdir / "wheel_jp.png", (300, 90), (240, 210, 80, 255))

            httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            port = httpd.server_address[1]
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            base_url = f"http://127.0.0.1:{port}"

            try:
                # 同步跑扫描验证自动合并
                fc_res = scan_platform(ctx.paths, ctx.db, "famicom")
                self.assertEqual(fc_res["works"], 1)
                self.assertEqual(fc_res["releases"], 2)
                self.assertEqual(fc_res["merged_hits"], 1)

                psx_res = scan_platform(ctx.paths, ctx.db, "psx")
                self.assertEqual(psx_res["works"], 1)
                self.assertEqual(psx_res["releases"], 1)

                arc_res = scan_platform(ctx.paths, ctx.db, "arcade")
                self.assertEqual(arc_res["works"], 0)

                # 验证 miximage 懒生成并落盘
                with urllib.request.urlopen(f"{base_url}/media/famicom/1278/miximage_jp.webp") as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertEqual(resp.headers.get("Content-Type"), "image/webp")
                    img_bytes = resp.read()
                    self.assertGreater(len(img_bytes), 200)
                self.assertTrue((gdir / "miximage_jp.webp").exists())

                # 验证多文件 .m3u 打包下载
                psx_works = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/platforms/psx/works").read())
                psx_rel_id = psx_works["works"][0]["releases"][0]["id"]
                pack_bytes = urllib.request.urlopen(f"{base_url}/api/v2/roms/{psx_rel_id}/download").read()
                with zipfile.ZipFile(io.BytesIO(pack_bytes), "r") as zf:
                    names = set(zf.namelist())
                    self.assertIn("Final Fantasy VII [最终幻想7][CHS].m3u", names)
                    self.assertIn("Final Fantasy VII (Disc 1).cue", names)
                    self.assertIn("Final Fantasy VII (Disc 1).bin", names)
                    self.assertIn("Final Fantasy VII (Disc 2).chd", names)

                # 验证元数据 overrides PATCH
                patch_req = urllib.request.Request(
                    f"{base_url}/api/v2/works/ss::famicom::1278/metadata",
                    data=json.dumps({"title_zh": "恶魔城传说（修订）", "year": 1989}).encode("utf-8"),
                    method="PATCH",
                    headers={"Content-Type": "application/json"},
                )
                patch_res = json.loads(urllib.request.urlopen(patch_req).read())
                self.assertEqual(patch_res["work"]["title_zh"], "恶魔城传说（修订）")
                self.assertTrue(patch_res["work"]["raw_available"])
                self.assertEqual(len(patch_res["work"]["ss_metadata"]["media_inventory"]), 4)
                self.assertEqual(patch_res["work"]["gamefaqs_data"]["game"]["community_stats"]["metascore"], 89)

                # 验证拆出 Release 并在重扫后保持独立
                fc_work = patch_res["work"]
                chs_rel = next(r for r in fc_work["releases"] if "CHS" in r["file_name"])
                split_req = urllib.request.Request(
                    f"{base_url}/api/v2/works/ss::famicom::1278/bind",
                    data=json.dumps({"action": "split", "release_id": chs_rel["id"]}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                split_res = json.loads(urllib.request.urlopen(split_req).read())
                self.assertEqual(split_res["scan"]["works"], 2)

                # 验证云存档上传、409 乐观锁冲突、及改名后 CRC32 找回
                save_zip = _make_zip_bytes("save.srm", b"SRAM_V1")
                up_req = urllib.request.Request(
                    f"{base_url}/api/v2/saves/upload",
                    data=json.dumps({
                        "platform_id": "famicom",
                        "work_key": "ss::famicom::1278",
                        "release_key": "jp",
                        "rom_rel_path": "famicom/OldName.zip",
                        "rom_crc32": orig_crc,
                        "device_id": "rp-duo",
                        "base_version": 0,
                        "play_seconds": 600,
                        "archive_base64": base64.b64encode(save_zip).decode("ascii"),
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                up_res = json.loads(urllib.request.urlopen(up_req).read())
                self.assertEqual(up_res["save"]["version"], 1)

                # 故意传错 base_version=0 触发 409
                conflict_req = urllib.request.Request(
                    f"{base_url}/api/v2/saves/upload",
                    data=json.dumps({
                        "platform_id": "famicom",
                        "work_key": "ss::famicom::1278",
                        "release_key": "jp",
                        "rom_rel_path": "famicom/OldName.zip",
                        "rom_crc32": orig_crc,
                        "device_id": "pc",
                        "base_version": 0,
                        "archive_base64": base64.b64encode(save_zip).decode("ascii"),
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx_err:
                    urllib.request.urlopen(conflict_req)
                self.assertEqual(ctx_err.exception.code, 409)

                # ROM 改名后凭 CRC32 找回历史存档
                resolved = json.loads(
                    urllib.request.urlopen(
                        f"{base_url}/api/v2/saves/resolve?platform=famicom&rom_rel_path=famicom/Renamed.zip&rom_crc32={orig_crc}"
                    ).read()
                )
                self.assertIsNotNone(resolved["save"])
                self.assertEqual(resolved["save"]["migrated_from"], "famicom/OldName.zip")
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_lan_network_cors_and_token_auth(self) -> None:
        # 1) 验证 LAN IP 过滤逻辑：排除 127.0.0.1 / 169.254.x.x / 198.18.x.x
        fake_addrinfo = [
            (2, 1, 0, "", ("127.0.0.1", 0)),
            (2, 1, 0, "", ("198.18.0.1", 0)),
            (2, 1, 0, "", ("169.254.12.34", 0)),
            (2, 1, 0, "", ("192.168.31.168", 0)),
        ]
        with mock.patch("server.network._primary_route_ipv4", return_value="192.168.31.168"), \
             mock.patch("server.network.socket.getaddrinfo", return_value=fake_addrinfo):
            ips = detect_lan_ipv4_addresses()
            self.assertEqual(ips, ["192.168.31.168"])
            info_lan = build_lan_info("0.0.0.0", 8780)
            self.assertTrue(info_lan["lan_enabled"])
            self.assertEqual(info_lan["primary_lan_url"], "http://192.168.31.168:8780")
            info_local = build_lan_info("127.0.0.1", 8780)
            self.assertFalse(info_local["lan_enabled"])
            self.assertEqual(info_local["lan_urls"], [])

        # 2) 验证 0.0.0.0 绑定、CORS 预检、/api/v2/network 与读写 Token 分级鉴权
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            (roms_root / "famicom").mkdir(parents=True)

            env_patch = {"RETRO_READ_TOKEN": "read123", "RETRO_ADMIN_TOKEN": "admin999"}
            with mock.patch.dict(os.environ, env_patch):
                httpd, ctx = create_server("0.0.0.0", 0, roms_root=roms_root, data_root=data_root)
            port = httpd.server_address[1]
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            base_url = f"http://127.0.0.1:{port}"

            try:
                # OPTIONS CORS 预检
                opt_req = urllib.request.Request(
                    f"{base_url}/api/v2/platforms",
                    method="OPTIONS",
                    headers={"Origin": "http://192.168.31.99:5173"},
                )
                with urllib.request.urlopen(opt_req) as opt_resp:
                    self.assertEqual(opt_resp.status, 204)
                    self.assertEqual(opt_resp.headers.get("Access-Control-Allow-Origin"), "http://192.168.31.99:5173")
                    self.assertIn("Authorization", opt_resp.headers.get("Access-Control-Allow-Headers", ""))

                # /api/v2/network 返回端口与 LAN 状态
                net_res = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/network").read())
                self.assertTrue(net_res["lan_enabled"])
                self.assertEqual(net_res["port"], port)
                self.assertTrue(net_res["read_auth_enabled"])

                # 无 Token 访问 /api/v2/platforms 被拦截 401
                with self.assertRaises(urllib.error.HTTPError) as e_no_auth:
                    urllib.request.urlopen(f"{base_url}/api/v2/platforms")
                self.assertEqual(e_no_auth.exception.code, 401)

                # 只读 Token 可读取 /api/v2/platforms，但不能触发 POST /api/v2/scan
                read_req = urllib.request.Request(
                    f"{base_url}/api/v2/platforms?include_empty=1",
                    headers={"Authorization": "Bearer read123"},
                )
                read_res = json.loads(urllib.request.urlopen(read_req).read())
                self.assertTrue(read_res["ok"])

                scan_with_read = urllib.request.Request(
                    f"{base_url}/api/v2/scan",
                    data=b"{}",
                    method="POST",
                    headers={"Authorization": "Bearer read123", "Content-Type": "application/json"},
                )
                with self.assertRaises(urllib.error.HTTPError) as e_read_admin:
                    urllib.request.urlopen(scan_with_read)
                self.assertEqual(e_read_admin.exception.code, 403)

                # 管理 Token 可以触发 POST /api/v2/scan
                scan_with_admin = urllib.request.Request(
                    f"{base_url}/api/v2/scan",
                    data=json.dumps({"platform": "famicom"}).encode("utf-8"),
                    method="POST",
                    headers={"Authorization": "Bearer admin999", "Content-Type": "application/json"},
                )
                with urllib.request.urlopen(scan_with_admin) as admin_resp:
                    self.assertEqual(admin_resp.status, 202)
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_real_unraid_filename_parsing_and_scrape_first_per_platform(self) -> None:
        p1 = parse_rom_filename("Shining Soul II [光明之魂II][CHS] [rom].gba")
        self.assertEqual(p1["title_zh"], "光明之魂II")
        self.assertEqual(p1["clean_title_en"], "Shining Soul II")
        self.assertEqual(p1["region"], "chs")

        p2 = parse_rom_filename("Super Mario 64 DS [神游马力欧][iQue][CHS].7z")
        self.assertEqual(p2["title_zh"], "神游马力欧")
        self.assertEqual(p2["region"], "chs")

        p3 = parse_rom_filename("Metroid Prime 3 - Corruption [密特罗德 PRIME3 堕落][EN].nkit.rvz")
        self.assertEqual(p3["title_zh"], "密特罗德 PRIME3 堕落")
        self.assertEqual(p3["region"], "en")

        p4 = parse_rom_filename("Azel - Panzer Dragoon RPG (Japan) (Disc 4) [铁甲飞龙RPG][JP]].chd")
        self.assertEqual(p4["title_zh"], "铁甲飞龙RPG")
        self.assertEqual(p4["clean_title_en"], "Azel - Panzer Dragoon RPG")
        self.assertEqual(p4["region"], "jp")

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            (roms_root / "famicom").mkdir(parents=True)
            (roms_root / "pcenginecd").mkdir(parents=True)
            (roms_root / "famicom" / "1942 [1942][CHS].zip").write_bytes(_make_zip_bytes("1942.nes", b"1942_ROM"))
            (roms_root / "famicom" / "Zelda [塞尔达][CHS].zip").write_bytes(_make_zip_bytes("zelda.nes", b"ZELDA_ROM"))
            (roms_root / "pcenginecd" / "[BIOS]Super CD-ROM System (CN) (3.0_v2).pce").write_bytes(b"BIOS")

            paths = ServerPaths(roms_root=roms_root, data_root=data_root)
            paths.ensure_data_dirs()
            db = LibraryDB(paths.db_file)
            scan_platform(paths, db, "famicom")
            pce_res = scan_platform(paths, db, "pcenginecd")
            self.assertEqual(pce_res["works"], 0)

            fake_ss = mock.MagicMock()
            fake_ss.is_configured.return_value = True
            fake_ss.lookup_by_fingerprint.return_value = {
                "id": "999",
                "noms": [{"region": "ss", "text": "1942"}],
            }
            fake_ss.download_missing_regions.side_effect = lambda pid, sid, regs, jeu=None, logger=None: (
                atomic_write_json(paths.media_dir / pid / sid / "metadata.json", {
                    "id": sid,
                    "platform_id": pid,
                    "title": "1942",
                    "titles": {"ss": "1942"},
                    "regions_available": ["jp"],
                    "media_inventory": [],
                }) or 0
            )
            res = scrape_first_per_platform(paths, db, ss_service=fake_ss)
            self.assertTrue(res["ok"])
            self.assertEqual(res["platforms_total"], 1)
            self.assertEqual(res["matched"], 1)
            # 只调用了第一款作品（1942），没有刮削第二款（Zelda）
            self.assertEqual(fake_ss.lookup_by_fingerprint.call_count, 1)

    def test_zcci_upload_and_file_manager(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            (roms_root / "n3ds").mkdir(parents=True)
            (roms_root / "n3ds" / "Mario Kart 7 [马力欧卡丁车7][CHS].zcci").write_bytes(b"ZCCI_HEADER_123")

            httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            port = httpd.server_address[1]
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            base_url = f"http://127.0.0.1:{port}"

            try:
                # 1) 验证 favicon.svg 正常返回
                with urllib.request.urlopen(f"{base_url}/favicon.svg") as fav:
                    self.assertEqual(fav.status, 200)
                    self.assertIn("image/svg+xml", fav.headers.get("Content-Type", ""))

                # 2) 验证 .zcci 被扫描入 n3ds
                scan_res = scan_platform(ctx.paths, ctx.db, "n3ds")
                self.assertEqual(scan_res["works"], 1)
                n3ds_works = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/platforms/n3ds/works").read())
                self.assertEqual(n3ds_works["works"][0]["title_zh"], "马力欧卡丁车7")

                # 3) 验证流式上传新 ROM 并自动重扫刷新
                up_name = urllib.parse.quote("Luigi's Mansion [路易吉洋馆1][CHS].zcci")
                up_req = urllib.request.Request(
                    f"{base_url}/api/v2/roms/upload?platform=n3ds&filename={up_name}&rescan=1",
                    data=b"ZCCI_LUIGI_BYTES",
                    method="POST",
                    headers={"Content-Type": "application/octet-stream"},
                )
                up_res = json.loads(urllib.request.urlopen(up_req).read())
                self.assertTrue(up_res["ok"])
                self.assertEqual(up_res["scan"]["works"], 2)

                # 4) 验证文件管理器列举、mkdir、重命名（含自动重扫）、下载、删除及越界/保护拦截
                ls_res = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/fs/list?root=roms&path=n3ds").read())
                self.assertEqual(len(ls_res["items"]), 2)

                mk_req = urllib.request.Request(
                    f"{base_url}/api/v2/fs/mkdir",
                    data=json.dumps({"root": "data", "path": "", "name": "notes"}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                self.assertTrue(json.loads(urllib.request.urlopen(mk_req).read())["ok"])

                ren_req = urllib.request.Request(
                    f"{base_url}/api/v2/fs/rename",
                    data=json.dumps({
                        "root": "roms",
                        "path": "n3ds/Luigi's Mansion [路易吉洋馆1][CHS].zcci",
                        "new_name": "Luigi's Mansion [路易吉洋楼][CHS].zcci",
                        "rescan": True,
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                ren_res = json.loads(urllib.request.urlopen(ren_req).read())
                self.assertTrue(ren_res["ok"])
                n3ds_after = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/platforms/n3ds/works").read())
                titles = {w["title_zh"] for w in n3ds_after["works"]}
                self.assertIn("路易吉洋楼", titles)

                dl_path = urllib.parse.quote("n3ds/Luigi's Mansion [路易吉洋楼][CHS].zcci")
                dl_bytes = urllib.request.urlopen(f"{base_url}/api/v2/fs/download?root=roms&path={dl_path}").read()
                self.assertEqual(dl_bytes, b"ZCCI_LUIGI_BYTES")

                del_req = urllib.request.Request(
                    f"{base_url}/api/v2/fs/delete",
                    data=json.dumps({"root": "roms", "path": "n3ds/Luigi's Mansion [路易吉洋楼][CHS].zcci", "rescan": True}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                del_res = json.loads(urllib.request.urlopen(del_req).read())
                self.assertEqual(del_res["scan"]["works"], 1)

                # 保护 _server/.env 与 _server/library.db 禁止删除/下载
                with self.assertRaises(urllib.error.HTTPError) as e_prot:
                    urllib.request.urlopen(f"{base_url}/api/v2/fs/download?root=data&path=_server/.env")
                self.assertEqual(e_prot.exception.code, 403)
                # 规范化路径（./、.）不能绕过 _server 保护
                with self.assertRaises(urllib.error.HTTPError) as e_prot_norm:
                    urllib.request.urlopen(f"{base_url}/api/v2/fs/download?root=data&path=_server/./.env")
                self.assertEqual(e_prot_norm.exception.code, 403)
                with self.assertRaises(urllib.error.HTTPError) as e_prot_list:
                    urllib.request.urlopen(f"{base_url}/api/v2/fs/list?root=data&path=_server")
                self.assertEqual(e_prot_list.exception.code, 403)

                prot_del = urllib.request.Request(
                    f"{base_url}/api/v2/fs/delete",
                    data=json.dumps({"root": "data", "path": "_server/library.db"}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                with self.assertRaises(urllib.error.HTTPError) as e_db:
                    urllib.request.urlopen(prot_del)
                self.assertEqual(e_db.exception.code, 403)
                prot_del_norm = urllib.request.Request(
                    f"{base_url}/api/v2/fs/delete",
                    data=json.dumps({"root": "data", "path": "_server/."}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                with self.assertRaises(urllib.error.HTTPError) as e_db_norm:
                    urllib.request.urlopen(prot_del_norm)
                self.assertEqual(e_db_norm.exception.code, 403)

                # 越界路径拦截
                with self.assertRaises(urllib.error.HTTPError) as e_trav:
                    urllib.request.urlopen(f"{base_url}/api/v2/fs/list?root=roms&path=../data")
                self.assertEqual(e_trav.exception.code, 400)
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_esde_platform_extensions_and_fast_incremental_scan(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            (roms_root / "wiiu").mkdir(parents=True)
            (roms_root / "psvita").mkdir(parents=True)
            (roms_root / "psx").mkdir(parents=True)
            (roms_root / "wiiu" / "Mario Kart 8 [马力欧卡丁车8][CHS].wua").write_bytes(b"WUA_FAKE")
            (roms_root / "psvita" / "Persona 4 Golden [女神异闻录4][CHS].psvita").write_bytes(b"VITA_ID")
            # psx 里的辅助 .bat 不应被扫入游戏（ES-DE 规范隔离）
            (roms_root / "psx" / "helper.bat").write_text("echo hi", encoding="utf-8")

            paths = ServerPaths(roms_root=roms_root, data_root=data_root)
            paths.ensure_data_dirs()
            db = LibraryDB(paths.db_file)

            self.assertEqual(scan_platform(paths, db, "wiiu")["works"], 1)
            self.assertEqual(scan_platform(paths, db, "psvita")["works"], 1)
            self.assertEqual(scan_platform(paths, db, "psx")["works"], 0)

            # 第二次扫描应命中 file_size + file_mtime 指纹缓存，不再调用 extract_rom_fingerprint
            with mock.patch("server.scanner.extract_rom_fingerprint", side_effect=AssertionError("Should hit incremental cache!")):
                res2 = scan_platform(paths, db, "wiiu")
                self.assertEqual(res2["works"], 1)

    def test_ss_credentials_regions_and_gba_crop(self) -> None:
        env_keys = ("SS_DEV_ID", "SS_DEV_PASSWORD", "SS_SOFT_NAME", "SS_USER", "SS_PASSWORD")
        old_env = {k: os.environ.get(k) for k in env_keys}
        try:
            with tempfile.TemporaryDirectory() as tmp:
                tmp_path = Path(tmp)
                roms_root = tmp_path / "ROMs"
                data_root = tmp_path / "RetroGameLib"
                roms_root.mkdir(parents=True)

                # 1) 测试 GBA 美版侧封顶部黑块自动裁剪
                gba_side = tmp_path / "gba_us_side.png"
                img = Image.new("RGBA", (40, 160), (200, 40, 40, 255))
                px = img.load()
                for y in range(4):
                    for x in range(40):
                        px[x, y] = (245, 245, 245, 255)
                for y in range(4, 42):
                    for x in range(40):
                        px[x, y] = (10, 10, 10, 255)
                for y in range(42, 46):
                    for x in range(40):
                        px[x, y] = (245, 245, 245, 255)
                img.save(gba_side, format="PNG")
                self.assertTrue(check_and_crop_gba_us_side(gba_side))
                with Image.open(gba_side) as cropped:
                    self.assertLess(cropped.height, 125)
                    self.assertGreater(cropped.height, 100)

                # 普通日版彩色侧封不应被误裁
                gba_jp = tmp_path / "gba_jp_side.png"
                _make_png(gba_jp, (40, 160), (40, 120, 220, 255))
                self.assertFalse(check_and_crop_gba_us_side(gba_jp))

                # 2) HTTP 接口测试 SS 凭据脱敏保存 + 默认区域配置 + 配额 mock
                httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
                t = threading.Thread(target=httpd.serve_forever, daemon=True)
                t.start()
                base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
                try:
                    cred_req = urllib.request.Request(
                        f"{base_url}/api/v2/ss/credentials",
                        data=json.dumps({
                            "devid": "my_dev",
                            "devpassword": "super_secret_dev_pw",
                            "ssid": "my_user",
                            "sspassword": "super_secret_user_pw",
                            "softname": "VITRINE",
                        }).encode("utf-8"),
                        method="POST",
                        headers={"Content-Type": "application/json"},
                    )
                    cred_res = json.loads(urllib.request.urlopen(cred_req).read())
                    self.assertTrue(cred_res["ok"])
                    self.assertTrue(cred_res["credentials"]["configured"])
                    self.assertNotIn("super_secret_dev_pw", json.dumps(cred_res))
                    self.assertNotIn("super_secret_user_pw", json.dumps(cred_res))
                    self.assertTrue(ctx.paths.env_file.exists())

                    reg_req = urllib.request.Request(
                        f"{base_url}/api/v2/ss/regions",
                        data=json.dumps({"fetch_regions": ["cn", "jp", "us"]}).encode("utf-8"),
                        method="POST",
                        headers={"Content-Type": "application/json"},
                    )
                    reg_res = json.loads(urllib.request.urlopen(reg_req).read())
                    self.assertEqual(reg_res["fetch_regions"], ["cn", "jp", "us"])
                    reg_get = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/ss/regions").read())
                    self.assertEqual(reg_get["fetch_regions"], ["cn", "jp", "us"])

                    fake_quota_resp = mock.Mock(ok=True, status_code=200)
                    fake_quota_resp.json.return_value = {
                        "response": {
                            "ssuser": {
                                "nom": "my_user",
                                "id": "42",
                                "niveau": "1",
                                "maxthreads": "2",
                                "maxdownloadspeed": "1024",
                                "requeststoday": "15",
                                "maxrequestsperday": "10000",
                            }
                        }
                    }
                    with mock.patch.object(ctx.ss, "_get_with_retry", return_value=fake_quota_resp):
                        quota_res = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/ss/quota").read())
                        self.assertTrue(quota_res["ok"])
                        self.assertEqual(quota_res["pseudo"], "my_user")
                        self.assertEqual(quota_res["remaining_today"], 9985)
                finally:
                    httpd.shutdown()
                    httpd.server_close()
        finally:
            for k, v in old_env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

    def test_custom_asset_upload_audit_backfill_and_gamefaqs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            (roms_root / "sfc").mkdir(parents=True)
            rom_bytes = b"ZELDA_ALTTP_SFC_BYTES"
            rom_crc = format(zlib.crc32(rom_bytes) & 0xFFFFFFFF, "08x")
            (roms_root / "sfc" / "Legend of Zelda - A Link to the Past [塞尔达传说 众神的三角力量][JP].zip").write_bytes(
                _make_zip_bytes("zelda.sfc", rom_bytes)
            )

            paths = ServerPaths(roms_root=roms_root, data_root=data_root)
            paths.ensure_data_dirs()

            # 预置 raw JSON（含 secret 用于测脱敏），但不给完整 metadata.json，且硬盘已有未登记截图
            atomic_write_json(
                paths.raw_dir / "sfc_2001.json",
                {
                    "response": {
                        "jeu": {
                            "id": "2001",
                            "noms": [
                                {"region": "jp", "text": "ゼルダの伝説 神々のトライフォース"},
                                {"region": "us", "text": "The Legend of Zelda: A Link to the Past"},
                                {"region": "ss", "text": "The Legend of Zelda: A Link to the Past"},
                            ],
                            "synopsis": [{"region": "en", "text": "Classic Hyrule action adventure."}],
                            "dates": [{"region": "jp", "text": "1991-11-21"}],
                            "developpeur": {"text": "Nintendo EAD"},
                            "editeur": {"text": "Nintendo"},
                            "note": {"text": "19"},
                            "roms": [{"romcrc": rom_crc.upper()}],
                            "medias": [
                                {"type": "ss", "region": "jp", "format": "png", "url": "https://ss.local/m?devpassword=leak"},
                            ],
                        }
                    }
                },
            )
            gdir = paths.media_dir / "sfc" / "2001"
            gdir.mkdir(parents=True, exist_ok=True)
            _make_png(gdir / "screenshot_jp.png", (256, 224), (30, 120, 60, 255))

            httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                scan_res = scan_platform(ctx.paths, ctx.db, "sfc", enable_scrape=False)
                self.assertEqual(scan_res["works"], 1)
                wk = "ss::sfc::2001"

                # 1) 审计应发现缺失 metadata.json 与未登记截图
                audit_req = urllib.request.Request(f"{base_url}/api/v2/works/{wk}/audit", data=b"{}", method="POST")
                audit_res = json.loads(urllib.request.urlopen(audit_req).read())
                self.assertTrue(audit_res["has_raw"])
                self.assertFalse(audit_res["has_metadata"])
                self.assertIn("screenshot_jp.png", audit_res["unmarked_files"])

                # 2) 零配额离线回填应重建 metadata.json 并刷新 DB 开发商/年份
                bf_req = urllib.request.Request(
                    f"{base_url}/api/v2/works/{wk}/backfill",
                    data=json.dumps({"download_missing": False}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                bf_res = json.loads(urllib.request.urlopen(bf_req).read())
                self.assertTrue(bf_res["used_raw"])
                self.assertEqual(bf_res["fixed_file_records"], 1)
                work_after = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/works/{wk}").read())["work"]
                self.assertEqual(work_after["developer"], "Nintendo EAD")
                self.assertEqual(work_after["year"], 1991)

                # 3) Raw JSON 查看接口（密码需已脱敏）
                raw_res = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/works/{wk}/raw").read())
                self.assertTrue(raw_res["ok"])
                self.assertNotIn("leak", json.dumps(raw_res))

                # 4) 上传自定义封面 -> 生成 miximage_wor.webp -> 再次上传替换 -> 验证旧 miximage 被清理
                buf1 = io.BytesIO()
                Image.new("RGBA", (180, 140), (220, 40, 40, 255)).save(buf1, format="PNG")
                up1_req = urllib.request.Request(
                    f"{base_url}/api/v2/works/{wk}/assets/upload?media_type=box2dfront&region=wor&filename=custom_cover.png",
                    data=buf1.getvalue(),
                    method="POST",
                )
                up1_res = json.loads(urllib.request.urlopen(up1_req).read())
                self.assertTrue(up1_res["ok"])
                self.assertTrue(up1_res["asset"]["custom"])

                with urllib.request.urlopen(f"{base_url}/media/sfc/2001/miximage_wor.webp") as mresp:
                    mix1_bytes = mresp.read()
                self.assertTrue((gdir / "miximage_wor.webp").exists())

                buf2 = io.BytesIO()
                Image.new("RGBA", (180, 140), (40, 80, 230, 255)).save(buf2, format="PNG")
                up2_req = urllib.request.Request(
                    f"{base_url}/api/v2/works/{wk}/assets/upload?media_type=box2dfront&region=wor&filename=custom_cover2.png",
                    data=buf2.getvalue(),
                    method="POST",
                )
                urllib.request.urlopen(up2_req).read()
                self.assertFalse((gdir / "miximage_wor.webp").exists())
                with urllib.request.urlopen(f"{base_url}/media/sfc/2001/miximage_wor.webp") as mresp2:
                    mix2_bytes = mresp2.read()
                self.assertNotEqual(mix1_bytes, mix2_bytes)

                # 5) GameFAQs 待抓队列 + 直传导入（自动匹配绑定）+ 封面上传 + 油猴参数绑定
                pend_res = json.loads(urllib.request.urlopen(f"{base_url}/api/gamefaqs/pending?include_outdated=1").read())
                self.assertTrue(pend_res["ok"])
                self.assertEqual(pend_res["missing_count"], 1)
                self.assertEqual(pend_res["items"][0]["screenscraper_id"], "2001")
                self.assertIn("snes", pend_res["items"][0]["gf_platforms"])

                gf_payload = {
                    "header": {
                        "script_version": "0.10",
                        "game_url": "https://gamefaqs.gamespot.com/snes/588436-the-legend-of-zelda-a-link-to-the-past",
                    },
                    "game": {
                        "title": "The Legend of Zelda: A Link to the Past",
                        "platform": "SNES",
                        "cover_url": "https://cdn.example.com/zelda_cover.jpg",
                        "release_date": "1991-11-21",
                        "community_stats": {
                            "rating": {"score": 4.68},
                            "difficulty": {"level": "Just Right"},
                            "length": {"hours": 16.5},
                            "also_playing": [
                                {"title": "The Legend of Zelda: A Link to the Past", "url": "https://gamefaqs.gamespot.com/snes/588436-the-legend-of-zelda-a-link-to-the-past"},
                                {"title": "Secret of Mana", "url": "https://gamefaqs.gamespot.com/snes/588646-secret-of-mana", "cover_url": "https://cdn.example.com/som.jpg"}
                            ],
                        },
                    },
                }
                gf_imp = urllib.request.Request(
                    f"{base_url}/api/gamefaqs/import",
                    data=json.dumps({"data": gf_payload}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                gf_imp_res = json.loads(urllib.request.urlopen(gf_imp).read())
                self.assertTrue(gf_imp_res["ok"])
                self.assertTrue(gf_imp_res["match"]["auto_bound"])
                # 导入不应主动下载图片，仅保留外链 URL
                self.assertIsNone(gf_imp_res["item"]["cover_file"])
                self.assertEqual(gf_imp_res["item"]["cover_url"], "https://cdn.example.com/zelda_cover.jpg")
                gf_key = gf_imp_res["item"]["key"]

                # 上传封面
                cov_req = urllib.request.Request(
                    f"{base_url}/api/v2/gamefaqs/upload-cover?gf_key={urllib.parse.quote(gf_key)}&filename=zelda.png",
                    data=buf1.getvalue(),
                    method="POST",
                )
                cov_res = json.loads(urllib.request.urlopen(cov_req).read())
                self.assertTrue(cov_res["ok"])
                with urllib.request.urlopen(f"{base_url}{cov_res['url']}") as cget:
                    self.assertGreater(len(cget.read()), 50)

                # 兼容油猴脚本 platform + game_id + gamefaqs_key 参数绑定
                bind_gf_req = urllib.request.Request(
                    f"{base_url}/api/gamefaqs/bind",
                    data=json.dumps({"platform": "sfc", "game_id": "2001", "gamefaqs_key": gf_key}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                bind_gf_res = json.loads(urllib.request.urlopen(bind_gf_req).read())
                self.assertEqual(bind_gf_res["gf_rating"], 4.68)
                cw_saved = read_json(ctx.paths.crosswalk_file, {})
                self.assertIsInstance(cw_saved.get("mappings"), list)
                self.assertEqual(len(cw_saved["mappings"]), 1)

                # 重扫 sfc 应保留 crosswalk 关联与 GF 评分，且 /raw 返回双源数据
                scan_platform(ctx.paths, ctx.db, "sfc", enable_scrape=False)
                work_bound = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/works/{wk}").read())["work"]
                self.assertEqual(work_bound["rating_gf"], 4.68)
                dual_raw = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/works/{wk}/raw").read())
                self.assertTrue(dual_raw["ss_available"])
                self.assertTrue(dual_raw["gamefaqs_available"])
                self.assertEqual(dual_raw["gamefaqs"]["game"]["community_stats"]["rating"]["score"], 4.68)

                # 默认不下载图片，外链条目直接返回 external_link
                ap_req = urllib.request.Request(
                    f"{base_url}/api/v2/gamefaqs/resolve-playing-covers",
                    data=json.dumps({"gf_key": gf_key}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                ap_res = json.loads(urllib.request.urlopen(ap_req).read())
                self.assertEqual(ap_res["cached_count"], 1)
                self.assertEqual(ap_res["linked_count"], 1)
                self.assertEqual(ap_res["downloaded_count"], 0)
                self.assertEqual(ap_res["items"][1]["local_cover_url"], "https://cdn.example.com/som.jpg")
                ap_url = ap_res["items"][0]["local_cover_url"]
                with urllib.request.urlopen(f"{base_url}{ap_url}") as ap_img:
                    self.assertGreater(len(ap_img.read()), 50)
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_marquee_excluded_rom_zh_priority_and_centered_miximage(self) -> None:
        from server.miximage import ensure_miximage, rebuild_existing_miximages
        from server.scanner import _pick_rom_title_zh
        from server.ss_client import parse_ss_jeu_to_metadata

        # 1) screenmarquee 与 screenmarqueesmall 不应再被纳入 media_inventory
        meta = parse_ss_jeu_to_metadata(
            {
                "id": "999",
                "noms": [{"region": "jp", "text": "Test"}],
                "medias": [
                    {"type": "screenmarquee", "region": "us", "format": "png", "url": "https://x/m1"},
                    {"type": "screenmarqueesmall", "region": "jp", "format": "png", "url": "https://x/m2"},
                    {"type": "ss", "region": "jp", "format": "png", "url": "https://x/ss"},
                ],
            },
            "famicom",
        )
        inv_types = {it["type"] for it in meta["media_inventory"]}
        self.assertEqual(inv_types, {"screenshot"})

        # 2) ROM 中文名严格按 CHS -> CHT -> JP -> EN 优先级
        rels_all = [
            {"file_name": "A Game [英文版中文名][EN].zip", "region": "en", "title_en": "A Game", "title_zh": "英文版中文名"},
            {"file_name": "B Game [日版中文名][JP].zip", "region": "jp", "title_en": "B Game", "title_zh": "日版中文名"},
            {"file_name": "C Game [繁中名][CHT].zip", "region": "cht", "title_en": "C Game", "title_zh": "繁中名"},
            {"file_name": "D Game [简中名][CHS].zip", "region": "chs", "title_en": "D Game", "title_zh": "简中名"},
        ]
        self.assertEqual(_pick_rom_title_zh(rels_all), "简中名")
        self.assertEqual(_pick_rom_title_zh(rels_all[:3]), "繁中名")
        self.assertEqual(_pick_rom_title_zh(rels_all[:2]), "日版中文名")
        self.assertEqual(_pick_rom_title_zh(rels_all[:1]), "英文版中文名")

        # 3) miximage 截图横向居中 & 现存图片重建
        with tempfile.TemporaryDirectory() as tmp:
            paths = ServerPaths(roms_root=Path(tmp) / "ROMs", data_root=Path(tmp) / "RetroGameLib")
            paths.ensure_data_dirs()
            gdir = paths.media_dir / "famicom" / "999"
            gdir.mkdir(parents=True, exist_ok=True)
            _make_png(gdir / "screenshot_jp.png", (320, 240), (220, 60, 40, 255))
            atomic_write_json(
                gdir / "metadata.json",
                {
                    "id": "999",
                    "platform_id": "famicom",
                    "media_inventory": [
                        {"type": "screenshot", "region": "jp", "format": "png", "filename": "screenshot_jp.png", "downloaded": True}
                    ],
                },
            )
            mix = ensure_miximage(paths, "famicom", "999", "jp")
            self.assertIsNotNone(mix)
            with Image.open(mix) as im:
                alpha = im.getchannel("A")
                bbox = alpha.getbbox()
                self.assertIsNotNone(bbox)
                left_margin = bbox[0]
                right_margin = im.width - bbox[2]
                self.assertLessEqual(abs(left_margin - right_margin), 2)

            res_rebuild = rebuild_existing_miximages(paths)
            self.assertEqual(res_rebuild["rebuilt"], 1)
            self.assertEqual(res_rebuild["failed"], 0)

    def test_interactive_single_work_scrape_search_and_progress_job(self) -> None:
        env_keys = ("SS_DEV_ID", "SS_DEV_PASSWORD", "SS_USER", "SS_PASSWORD")
        old_env = {k: os.environ.get(k) for k in env_keys}
        try:
            os.environ["SS_DEV_ID"] = "dev"
            os.environ["SS_DEV_PASSWORD"] = "secret_dev"
            os.environ["SS_USER"] = "usr"
            os.environ["SS_PASSWORD"] = "secret_usr"

            with tempfile.TemporaryDirectory() as tmp:
                tmp_path = Path(tmp)
                roms_root = tmp_path / "ROMs"
                data_root = tmp_path / "RetroGameLib"
                (roms_root / "famicom").mkdir(parents=True)
                rom_bytes = b"CONTRA_FC_ROM"
                (roms_root / "famicom" / "Contra [魂斗罗][JP].zip").write_bytes(_make_zip_bytes("contra.nes", rom_bytes))

                httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
                t = threading.Thread(target=httpd.serve_forever, daemon=True)
                t.start()
                base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
                try:
                    scan_platform(ctx.paths, ctx.db, "famicom", enable_scrape=False)
                    works = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/platforms/famicom/works").read())["works"]
                    wk = works[0]["work_key"]

                    fake_jeu = {
                        "id": "1357",
                        "noms": [{"region": "jp", "text": "魂斗羅"}, {"region": "us", "text": "Contra"}],
                        "dates": [{"region": "jp", "text": "1988-02-09"}],
                        "developpeur": {"text": "Konami"},
                        "synopsis": [{"region": "en", "text": "Run and gun classic."}],
                        "medias": [
                            {"type": "box-2D", "region": "jp", "format": "png", "url": "https://ss.mock/box_jp.png?devpassword=leak"},
                            {"type": "ss", "region": "jp", "format": "png", "url": "https://ss.mock/ss_jp.png"},
                        ],
                    }

                    png_buf = io.BytesIO()
                    Image.new("RGBA", (120, 90), (220, 120, 40, 255)).save(png_buf, format="PNG")
                    fake_img_resp = mock.Mock(ok=True, status_code=200, content=png_buf.getvalue(), headers={"Content-Type": "image/png"})

                    with mock.patch.object(ctx.ss, "lookup_by_fingerprint", return_value=fake_jeu), \
                         mock.patch.object(ctx.ss, "search_by_name", return_value=[fake_jeu]), \
                         mock.patch.object(ctx.ss, "fetch_game_by_id", return_value=fake_jeu), \
                         mock.patch.object(ctx.ss, "_get_with_retry", return_value=fake_img_resp):

                        search_url = f"{base_url}/api/v2/ss/search?platform=famicom&q=Contra&work_key={urllib.parse.quote(wk)}&probe=1"
                        s_res = json.loads(urllib.request.urlopen(search_url).read())
                        self.assertTrue(s_res["ok"])
                        self.assertTrue(s_res["results"][0]["fingerprint_match"])
                        self.assertNotIn("secret_dev", json.dumps(s_res))
                        thumb_url = s_res["results"][0]["thumb_url"]
                        self.assertTrue(thumb_url.startswith("/api/v2/ss/preview?id="))
                        with urllib.request.urlopen(f"{base_url}{thumb_url}") as tresp:
                            self.assertGreater(len(tresp.read()), 50)

                        # 触发异步交互刮削（仅勾选 box2dfront，不下载 screenshot）
                        scrape_req = urllib.request.Request(
                            f"{base_url}/api/v2/works/{urllib.parse.quote(wk)}/scrape",
                            data=json.dumps({
                                "async": True,
                                "ss_game_id": "1357",
                                "regions": ["jp"],
                                "media_types": ["box2dfront"],
                                "overwrite": False,
                                "build_miximage": True,
                            }).encode("utf-8"),
                            method="POST",
                            headers={"Content-Type": "application/json"},
                        )
                        start_res = json.loads(urllib.request.urlopen(scrape_req).read())
                        self.assertTrue(start_res["ok"])
                        jid = start_res["job"]["job_id"]

                        final_job = None
                        for _ in range(50):
                            j = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/jobs/{jid}").read())["job"]
                            if j["state"] in ("done", "error"):
                                final_job = j
                                break
                            os.sys.modules["time"].sleep(0.05) if "time" in os.sys.modules else None
                        self.assertIsNotNone(final_job)
                        self.assertEqual(final_job["state"], "done")
                        self.assertEqual(final_job["current"], 100)
                        self.assertEqual(final_job["result"]["downloaded_files"], 1)

                        gdir = ctx.paths.media_dir / "famicom" / "1357"
                        self.assertTrue((gdir / "box2dfront_jp.png").exists())
                        self.assertFalse((gdir / "screenshot_jp.png").exists())
                finally:
                    httpd.shutdown()
                    httpd.server_close()
        finally:
            for k, v in old_env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

    def test_also_playing_libretro_cdn_resolution_and_persistence(self) -> None:
        from unittest.mock import patch
        from server import gamefaqs_service as gf_svc

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            paths = ServerPaths(roms_root=root / "roms", data_root=root / "RetroGameLib")
            paths.ensure_data_dirs()
            db = LibraryDB(paths.db_file)

            # 本地已有 Chrono Trigger 封面 (media/sfc/9001/box2dfront_jp.png)
            local_box = paths.media_dir / "sfc" / "9001" / "box2dfront_jp.png"
            _make_png(local_box, (64, 64), (40, 120, 200, 255))
            (paths.media_dir / "sfc" / "9001" / "metadata.json").write_text(
                json.dumps({"title": "Chrono Trigger", "title_en": "Chrono Trigger", "title_jp": "クロノ・トリガー"}),
                encoding="utf-8",
            )

            gf_key = "snes__final_fantasy_vi"
            gf_path = paths.gamefaqs_dir / f"{gf_key}.json"
            gf_path.write_text(
                json.dumps(
                    {
                        "header": {"gamefaqs_id": "554041"},
                        "game": {
                            "title": "Final Fantasy VI",
                            "platform": "SNES",
                            "also_playing": [
                                {"title": "Chrono Trigger", "platform": "SNES", "url": "https://gamefaqs.gamespot.com/snes/563538-chrono-trigger"},
                                {"title": "Terranigma", "platform": "SNES", "url": "https://gamefaqs.gamespot.com/snes/588784-terranigma"},
                                {"title": "CF Blocked", "platform": "SNES", "cover_url": "https://gamefaqs.gamespot.com/a/box/123.jpg"},
                            ],
                        },
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            def fake_head(url: str, timeout: float = 4.0) -> bool:
                return "Terranigma" in url and ("(Europe).png" in url or "%28Europe%29.png" in url)

            with patch.object(gf_svc, "_ap_check_url_exists", side_effect=fake_head):
                res = gf_svc.resolve_also_playing_covers(
                    paths,
                    gf_key=gf_key,
                    download_remote=False,
                    persist=True,
                    verify_cdn=True,
                    db=db,
                )

            self.assertTrue(res["ok"])
            self.assertEqual(res["downloaded_count"], 0)
            self.assertGreaterEqual(res["cached_count"], 1)
            self.assertGreaterEqual(res["linked_count"], 1)

            items = res["items"]
            self.assertEqual(items[0]["source"], "local_media")
            self.assertIn("/media/sfc/9001/box2dfront_jp.png", items[0]["local_cover_url"])

            self.assertEqual(items[1]["source"], "libretro_cdn")
            self.assertIn("cdn.jsdelivr.net/gh/libretro-thumbnails/", items[1]["cover_url"])
            self.assertIn("Terranigma%20%28Europe%29.png", items[1]["cover_url"])
            self.assertTrue(items[1]["ss_resolved"])

            # Cloudflare 链接已被清理，未写入 cover_url
            self.assertIsNone(items[2].get("cover_url"))

            # 验证确实回写持久化到了 gamefaqs/<gf_key>.json
            persisted = json.loads(gf_path.read_text(encoding="utf-8"))
            self.assertEqual(persisted["game"]["also_playing"][1]["cover_url"], items[1]["cover_url"])
            self.assertTrue(persisted["game"]["also_playing"][1]["ss_resolved"])

            # 验证 SS 候选打分跳过 hack 错配，且在 Libretro 缺失时缓存 SS box-2D 到本地
            fake_jeux = [
                {
                    "id": "99991",
                    "nom": "Secret of Mana (Hack Edition)",
                    "noms": [{"region": "us", "text": "Secret of Mana (Hack Edition)"}],
                    "medias": [{"type": "box-2D", "region": "jp", "url": "https://ss.example/hack.png", "format": "png"}],
                },
                {
                    "id": "99992",
                    "nom": "Secret of Mana",
                    "noms": [{"region": "jp", "text": "Seiken Densetsu 2"}, {"region": "us", "text": "Secret of Mana"}],
                    "medias": [{"type": "box-2D", "region": "jp", "url": "https://ss.example/real_jp.png", "format": "png"}],
                },
            ]

            class FakeSsSvc:
                def is_configured(self):
                    return True

                def search_by_name(self, pid, q):
                    return fake_jeux

            buf = io.BytesIO()
            Image.new("RGBA", (80, 120), (200, 60, 40, 255)).save(buf, format="PNG")
            png_bytes = buf.getvalue()

            class FakeResp:
                status_code = 200
                content = png_bytes
                headers = {"Content-Type": "image/png"}

            with patch.object(gf_svc, "_ap_check_url_exists", return_value=False), \
                 patch.object(gf_svc.requests, "get", return_value=FakeResp()):
                ss_res = gf_svc.resolve_also_playing_covers(
                    paths,
                    items=[{"title": "Secret of Mana", "platform": "SNES"}],
                    persist=False,
                    verify_cdn=True,
                    force=True,
                    ss_service=FakeSsSvc(),
                )
            ss_item = ss_res["items"][0]
            self.assertEqual(ss_item["source"], "local_ss_cache")
            self.assertTrue(str(ss_item["cover_url"]).startswith("/also-playing-covers/SNES_99992_jp.png"))
            self.assertEqual(ss_item["titles"]["jp"], "Seiken Densetsu 2")

    def test_release_date_yyyymmdd_and_gf_platform_release_filter(self) -> None:
        from server.scanner import _format_release_date, merge_work_metadata
        from server.gamefaqs_service import normalize_gamefaqs_payload_releases

        with tempfile.TemporaryDirectory() as tmp:
            paths = ServerPaths(roms_root=Path(tmp) / "roms", data_root=Path(tmp) / "RetroGameLib")
            paths.ensure_data_dirs()

            self.assertEqual(_format_release_date("1985-12-11"), "1985-12-11")
            self.assertEqual(_format_release_date("19851211"), "1985-12-11")
            self.assertEqual(_format_release_date("19841200"), "1984-12")
            self.assertEqual(_format_release_date("19860000"), "1986")

            merged = merge_work_metadata(
                "famicom",
                "1461",
                [{"file_name": "1942 [1942][EN].zip", "region": "en", "clean_title_en": "1942", "title_zh": "1942"}],
                {"release_dates": {"us": "1986-11-01", "jp": "1985-12-11"}, "titles": {"jp": "1942"}},
                None,
                paths,
            )
            self.assertEqual(merged["release_date"], "1985-12-11")
            self.assertEqual(merged["year"], 1985)

            gf_sample = {
                "header": {"gamefaqs_id": "587058", "platform_slug": "nes"},
                "game": {
                    "title": "1942",
                    "platform": "NES",
                    "release_data": [
                        {"title": "1942", "platform": "NES", "region": "JP", "release_date": "19851211", "publisher": "Capcom", "product_id": "CAP-19"},
                        {"title": "1942", "platform": "NES", "region": "US", "release_date": "19861100", "publisher": "Capcom", "product_id": "NES-NF-USA"},
                        {"title": "1942 (Williams)", "platform": "NES", "region": "US", "release_date": "19850300", "publisher": "Williams", "product_id": None},
                        {"title": "1942", "platform": "NES", "region": "JP", "release_date": "20101221", "publisher": "Capcom", "distribution": "Virtual Console Wii"},
                        {"title": "1942 (MSX2)", "platform": "NES", "region": "JP", "release_date": "19860000", "publisher": "ASCII"},
                        {"title": "1942", "platform": "NES", "region": "US", "release_date": "20000500", "publisher": "Capcom", "product_id": "CGB-AQ4E-USA"},
                        {"title": "Parodius Da!", "platform": "NES", "region": "JP", "release_date": "19910405", "publisher": "Konami", "product_id": "DMG-PVJ"},
                        {"title": "Parodius Da!", "platform": "NES", "region": "JP", "release_date": "19920703", "publisher": "Konami", "product_id": "SHVC-PD"},
                        {"title": "1942 MOBILE", "platform": "NES", "region": "US", "release_date": "20170308", "publisher": "Capcom", "product_id": "jp.co.capcom.mobile1942wd"},
                    ],
                    "game_credits": {
                        "NES": {"Design": ["Yoshiki Okamoto"]},
                        "ARC": {"Design": ["Yoshiki Okamoto"]},
                        "C64": {"Graphics": ["Stephen Green"]},
                    },
                },
            }
            cleaned = normalize_gamefaqs_payload_releases(gf_sample)["game"]
            self.assertEqual(len(cleaned["release_data"]), 9)
            fc_rows = [r for r in cleaned["release_data"] if r.get("canon_platform") == "famicom"]
            self.assertEqual({r["product_id"] for r in fc_rows}, {"CAP-19", "NES-NF-USA"})
            by_pid = {str(r.get("product_id") or r.get("distribution") or r.get("title")): r for r in cleaned["release_data"]}
            self.assertEqual(by_pid["Virtual Console Wii"]["canon_platform"], "wii")
            self.assertEqual(by_pid["1942 (Williams)"]["canon_platform"], "arcade")
            self.assertIn("Wii (Virtual Console)", cleaned["other_platforms"])
            self.assertIn("MSX", cleaned["other_platforms"])
            self.assertIn("Arcade", cleaned["other_platforms"])
            self.assertIn("GBC", cleaned["other_platforms"])
            self.assertIn("GB", cleaned["other_platforms"])
            self.assertIn("SNES", cleaned["other_platforms"])
            self.assertIn("Mobile", cleaned["other_platforms"])
            self.assertIn("C64", cleaned["other_platforms"])

    def test_cloud_save_import_and_export(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            roms_root = root / "roms"
            data_root = root / "RetroGameLib"
            fdir = roms_root / "famicom"
            fdir.mkdir(parents=True, exist_ok=True)
            (fdir / "1942 [1942][EN].zip").write_bytes(_make_zip_bytes("1942.nes", b"NES_SAVE_TEST_DATA"))

            httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                scan_platform(ctx.paths, ctx.db, "famicom", enable_scrape=False)
                works = ctx.db.list_works("famicom")
                wk = works[0]["work_key"]
                rel_id = works[0]["releases"][0]["id"]

                # 1) 直接导入裸 .srm 文件（自动封装为 ZIP v1）
                srm_bytes = b"SRAM_DATA_BLOCK_0123456789"
                imp1_req = urllib.request.Request(
                    f"{base_url}/api/v2/works/{urllib.parse.quote(wk)}/saves/import?release_id={urllib.parse.quote(rel_id)}&filename=1942.srm",
                    data=srm_bytes,
                    method="POST",
                    headers={"Content-Type": "application/octet-stream"},
                )
                imp1_res = json.loads(urllib.request.urlopen(imp1_req).read())
                self.assertTrue(imp1_res["ok"])
                self.assertTrue(imp1_res["wrapped_zip"])
                self.assertEqual(imp1_res["save"]["version"], 1)
                save_key = imp1_res["save"]["save_key"]

                # 2) 再导入一次 .zip 存档（升级 v2 并生成历史快照）
                zip_v2 = _make_zip_bytes("1942.srm", b"SRAM_V2_UPDATED")
                imp2_req = urllib.request.Request(
                    f"{base_url}/api/v2/works/{urllib.parse.quote(wk)}/saves/import?release_id={urllib.parse.quote(rel_id)}&filename=1942_v2.zip",
                    data=zip_v2,
                    method="POST",
                    headers={"Content-Type": "application/octet-stream"},
                )
                imp2_res = json.loads(urllib.request.urlopen(imp2_req).read())
                self.assertTrue(imp2_res["ok"])
                self.assertFalse(imp2_res["wrapped_zip"])
                self.assertEqual(imp2_res["save"]["version"], 2)

                # 3) /api/v2/works/<wk> 应返回包含 history 与 size_bytes 的 saves
                w_detail = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/works/{urllib.parse.quote(wk)}").read())["work"]
                self.assertEqual(len(w_detail["saves"]), 1)
                self.assertEqual(len(w_detail["saves"][0]["history"]), 1)
                self.assertGreater(w_detail["saves"][0]["size_bytes"], 0)

                # 4) 导出最新存档 ZIP 与历史快照 ZIP
                dl_resp = urllib.request.urlopen(f"{base_url}/api/v2/saves/{urllib.parse.quote(save_key)}/download?name=1942_export.zip")
                dl_bytes = dl_resp.read()
                with zipfile.ZipFile(io.BytesIO(dl_bytes), "r") as zf:
                    self.assertEqual(zf.read("1942.srm"), b"SRAM_V2_UPDATED")

                hist_name = w_detail["saves"][0]["history"][0]["filename"]
                hist_bytes = urllib.request.urlopen(
                    f"{base_url}/api/v2/saves/{urllib.parse.quote(save_key)}/download?history={urllib.parse.quote(hist_name)}"
                ).read()
                with zipfile.ZipFile(io.BytesIO(hist_bytes), "r") as zf:
                    self.assertEqual(zf.read("1942.srm"), srm_bytes)
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_ss_search_subtitle_fallback_for_dq3(self) -> None:
        from unittest.mock import patch
        from server.config import save_ss_credentials
        from server.scanner import _pick_best_ss_candidate
        from server.ss_client import ScreenScraperService

        with tempfile.TemporaryDirectory() as tmp:
            paths = ServerPaths(roms_root=Path(tmp) / "roms", data_root=Path(tmp) / "RetroGameLib")
            paths.ensure_data_dirs()
            save_ss_credentials(paths, {"devid": "d", "devpassword": "p", "ssid": "u", "sspassword": "pw"})
            svc = ScreenScraperService(paths)

            fake_dq3 = {
                "id": "2345",
                "noms": [
                    {"region": "wor", "text": "Dragon Quest III"},
                    {"region": "us", "text": "Dragon Warrior III"},
                    {"region": "jp", "text": "ドラゴンクエストIII そして伝説へ…"},
                ],
            }
            queried: List[str] = []

            def fake_query(creds: Dict[str, Any], sys_id: Any, q: str) -> List[Dict[str, Any]]:
                queried.append(q)
                if q == "Dragon Quest III":
                    return [fake_dq3]
                return []

            with patch.object(svc, "_query_recherche", side_effect=fake_query):
                res = svc.search_by_name("famicom", "Dragon Quest III - Soshite Densetsu e...")

            self.assertEqual(len(res), 1)
            self.assertEqual(res[0]["id"], "2345")
            self.assertIn("Dragon Quest III", queried)
            best, score = _pick_best_ss_candidate(res, "Dragon Quest III - Soshite Densetsu e...")
            self.assertIsNotNone(best)
            self.assertGreaterEqual(score, 0.88)

    def test_romfilename_local_index_and_pure_romnom_lookup(self) -> None:
        from server.config import save_ss_credentials
        from server.scanner import _build_local_lookup_indexes
        from server.ss_client import ScreenScraperService, build_romnom_candidates

        with tempfile.TemporaryDirectory() as tmp:
            paths = ServerPaths(roms_root=Path(tmp) / "roms", data_root=Path(tmp) / "RetroGameLib")
            paths.ensure_data_dirs()
            save_ss_credentials(paths, {"devid": "d", "devpassword": "p", "ssid": "u", "sspassword": "pw"})

            # 1) 本地 raw JSON 的 romfilename 应自动纳入 title_to_ssid 索引（零网络合并汉化包）
            (paths.raw_dir / "famicom_18652.json").write_text(
                json.dumps(
                    {
                        "response": {
                            "jeu": {
                                "id": "18652",
                                "roms": [
                                    {
                                        "romcrc": "AABBCCDD",
                                        "romfilename": "Dragon Quest III - Soshite Densetsu e... (Japan).nes",
                                    }
                                ],
                            }
                        }
                    }
                ),
                encoding="utf-8",
            )
            indexes = _build_local_lookup_indexes(paths, "famicom")
            self.assertEqual(indexes["title_to_ssid"].get("dragonquestiiisoshitedensetsue"), "18652")

            # 2) 纯 romnom 候选构造与无哈希调用
            cands = build_romnom_candidates(
                "famicom",
                file_name="Dragon Quest III - Soshite Densetsu e... [勇者斗恶龙3][JP].zip",
                inner_name="DQ3.nes",
                clean_title_en="Dragon Quest III - Soshite Densetsu e...",
            )
            self.assertEqual(cands[0], "Dragon Quest III - Soshite Densetsu e....nes")
            self.assertIn("DQ3.nes", cands)

            svc = ScreenScraperService(paths)
            captured_params: List[Dict[str, Any]] = []
            fake_resp = mock.Mock(ok=True, status_code=200)
            fake_resp.json.return_value = {"response": {"jeu": {"id": "18652"}}}

            def fake_get(url: str, params: Dict[str, Any] = None, **kwargs: Any) -> Any:
                captured_params.append(dict(params or {}))
                return fake_resp

            with mock.patch.object(svc, "_get_with_retry", side_effect=fake_get):
                jeu = svc.lookup_by_romnom("famicom", cands[0])

            self.assertIsNotNone(jeu)
            self.assertEqual(jeu["id"], "18652")
            self.assertEqual(captured_params[0]["romnom"], "Dragon Quest III - Soshite Densetsu e....nes")
            self.assertNotIn("crc", captured_params[0])
            self.assertNotIn("sha1", captured_params[0])

            # 2.5) raw.roms 中掺杂的异作脏 romfilename 不得污染 title_to_ssid
            (paths.raw_dir / "sfc_2298.json").write_text(
                json.dumps(
                    {
                        "response": {
                            "jeu": {
                                "id": "2298",
                                "noms": [{"region": "ss", "text": "Fire Emblem - Seisen No Keifu"}],
                                "roms": [
                                    {"romfilename": "Fire Emblem - Seisen No Keifu (Japan).sfc"},
                                    {"romfilename": "Fire Emblem - Mystery of the Emblem (Japan) [T-En].zip"},
                                ],
                            }
                        }
                    }
                ),
                encoding="utf-8",
            )
            (paths.raw_dir / "gc_4747.json").write_text(
                json.dumps(
                    {
                        "response": {
                            "jeu": {
                                "id": "4747",
                                "noms": [{"region": "ss", "text": "Resident Evil"}],
                                "roms": [
                                    {"romfilename": "Resident Evil (USA) (Disc 1).iso"},
                                    {"romfilename": "Resident Evil 0 (USA) (Disc 1).iso"},
                                    {"romfilename": "Resident Evil - The Umbrella Chronicles (USA).iso"},
                                ],
                            }
                        }
                    }
                ),
                encoding="utf-8",
            )
            sfc_idx = _build_local_lookup_indexes(paths, "sfc")
            self.assertEqual(sfc_idx["title_to_ssid"].get("fireemblemseisennokeifu"), "2298")
            self.assertNotIn("fireemblemmysteryofemblem", sfc_idx["title_to_ssid"])
            gc_idx = _build_local_lookup_indexes(paths, "gc")
            self.assertEqual(gc_idx["title_to_ssid"].get("residentevil"), "4747")
            self.assertNotIn("residentevil0", gc_idx["title_to_ssid"])
            self.assertNotIn("residentevilumbrellachronicles", gc_idx["title_to_ssid"])

            # 3) 自动忽略 ZZZ(notgame):#NONGAME 占位条目
            ng_resp = mock.Mock(ok=True, status_code=200)
            ng_resp.json.return_value = {
                "response": {
                    "jeu": {
                        "id": "175790",
                        "noms": [{"region": "ss", "text": "ZZZ(notgame):#NONGAME"}],
                    }
                }
            }
            with mock.patch.object(svc, "_get_with_retry", return_value=ng_resp):
                self.assertIsNone(svc.lookup_by_fingerprint("famicom", crc32="046803db", size=131088, romnom="zh.nes"))
                self.assertIsNone(svc.lookup_by_romnom("famicom", "zh.nes"))

    def test_miximage_layout_studio_apis_and_rebuild(self) -> None:
        from server.miximage import DEFAULT_MIXIMAGE_LAYOUT, compute_anchored_pos

        # 1) 锚点计算正确性校验
        self.assertEqual(compute_anchored_pos(960, 720, 680, 490, "top-center", 0, 128), (140, 128))
        self.assertEqual(compute_anchored_pos(960, 720, 200, 300, "bottom-left", 36, 32), (36, 388))
        self.assertEqual(compute_anchored_pos(960, 720, 180, 160, "bottom-right", 84, 24), (696, 536))

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            roms_root.mkdir(parents=True)
            paths = ServerPaths(roms_root=roms_root, data_root=data_root)
            paths.ensure_data_dirs()

            # 预置一个媒体样本目录
            gdir = paths.media_dir / "famicom" / "999"
            _make_png(gdir / "screenshot_wor.png", (640, 480), (40, 110, 210, 255))
            _make_png(gdir / "box2dfront_jp.png", (300, 220), (210, 60, 60, 255))
            _make_png(gdir / "support_jp.png", (200, 140), (230, 190, 40, 255))
            _make_png(gdir / "wheel_wor.png", (420, 120), (255, 255, 255, 255))
            atomic_write_json(gdir / "metadata.json", {
                "ss_game_id": "999",
                "platform": "famicom",
                "titles": {"zh": "调校样本测试", "en": "Studio Sample"},
                "media_inventory": [
                    {"type": "screenshot", "region": "wor", "filename": "screenshot_wor.png"},
                    {"type": "box2dfront", "region": "jp", "filename": "box2dfront_jp.png"},
                    {"type": "support", "region": "jp", "filename": "support_jp.png"},
                    {"type": "wheel", "region": "wor", "filename": "wheel_wor.png"},
                ],
            })
            # 先生成一版默认 miximage
            (gdir / "miximage_jp.webp").write_bytes(b"OLD_PLACEHOLDER")

            httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                layout_res = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/miximages/layout").read())
                self.assertTrue(layout_res["ok"])
                self.assertEqual(layout_res["layout"]["layers"]["box"]["anchor"], "bottom-left")

                samples_res = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/miximages/samples").read())
                self.assertEqual(samples_res["total"], 1)
                self.assertEqual(samples_res["items"][0]["ss_game_id"], "999")

                assets_res = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/miximages/sample-assets?platform_id=famicom&ss_game_id=999&region=jp").read())
                self.assertTrue(assets_res["sources"]["box"].endswith("box2dfront_jp.png"))

                # 调整参数并请求 PIL 实时预览
                custom_layout = json.loads(json.dumps(DEFAULT_MIXIMAGE_LAYOUT))
                custom_layout["layers"]["wheel"]["anchor"] = "top-center"
                custom_layout["layers"]["wheel"]["x"] = 0
                custom_layout["layers"]["box"]["x"] = 72
                prev_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/preview",
                    data=json.dumps({
                        "platform_id": "famicom",
                        "ss_game_id": "999",
                        "region": "jp",
                        "layout": custom_layout,
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                prev_res = json.loads(urllib.request.urlopen(prev_req).read())
                self.assertTrue(prev_res["ok"])
                self.assertTrue(prev_res["data_url"].startswith("data:image/webp;base64,"))
                self.assertEqual((prev_res["width"], prev_res["height"]), (960, 720))

                # 同时也支持 custom_images_b64 占位测试图预览
                buf = io.BytesIO()
                Image.new("RGBA", (320, 240), (30, 200, 120, 255)).save(buf, format="PNG")
                b64_png = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
                custom_prev_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/preview",
                    data=json.dumps({
                        "layout": custom_layout,
                        "custom_images_b64": {"box": b64_png},
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                custom_prev_res = json.loads(urllib.request.urlopen(custom_prev_req).read())
                self.assertTrue(custom_prev_res["ok"])

                # 保存并触发重建现存 miximage_*.webp
                save_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/layout",
                    data=json.dumps({"layout": custom_layout, "rebuild": True}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                save_res = json.loads(urllib.request.urlopen(save_req).read())
                self.assertTrue(save_res["ok"])
                self.assertEqual(save_res["rebuild_stats"]["rebuilt"], 1)
                self.assertEqual(save_res["layout"]["layers"]["box"]["x"], 72)
                with Image.open(gdir / "miximage_jp.webp") as rebuilt_im:
                    self.assertEqual(rebuilt_im.size, (960, 720))

                # 恢复默认
                reset_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/layout",
                    data=json.dumps({"reset": True}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                reset_res = json.loads(urllib.request.urlopen(reset_req).read())
                self.assertEqual(reset_res["layout"]["layers"]["box"]["x"], 36)
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_miximage_smart_crop_bezels_profiles_and_etag(self) -> None:
        from PIL import ImageDraw
        from server.miximage import (
            DEFAULT_MIXIMAGE_LAYOUT,
            classify_game_profile,
            crop_screenshot_black_bars,
            render_miximage_from_images,
        )

        # 1) 智能去黑边：普通四周过扫描黑边应裁掉
        overscan_im = Image.new("RGB", (280, 240), (0, 0, 0))
        ImageDraw.Draw(overscan_im).rectangle([12, 10, 267, 229], fill=(40, 140, 220))
        cropped_os, info_os = crop_screenshot_black_bars(overscan_im, mode="smart", threshold=16)
        self.assertTrue(info_os["cropped"])
        self.assertFalse(info_os["preserved_letterbox"])
        self.assertEqual(cropped_os.size, (256, 220))

        # 2) 4:3 屏幕内嵌 16:9 宽银幕黑边，smart 模式必须保留上下黑边
        widescreen_in_43 = Image.new("RGB", (640, 480), (0, 0, 0))
        ImageDraw.Draw(widescreen_in_43).rectangle([0, 60, 639, 419], fill=(60, 180, 90))
        kept_im, info_kept = crop_screenshot_black_bars(widescreen_in_43, mode="smart", threshold=16)
        self.assertTrue(info_kept["preserved_letterbox"])
        self.assertEqual(kept_im.size, (640, 480))
        # 若切换为 mode="all" 则强制裁掉
        forced_im, _ = crop_screenshot_black_bars(widescreen_in_43, mode="all", threshold=16)
        self.assertEqual(forced_im.size, (640, 360))

        # 2b) 单侧大面积深黑背景（如《女神异闻录2 罪》下半屏纯黑构图），smart 必须保留底部而仅裁窄过扫描边
        dark_bottom_im = Image.new("RGB", (320, 240), (0, 0, 0))
        ImageDraw.Draw(dark_bottom_im).rectangle([6, 4, 313, 139], fill=(80, 120, 200))
        kept_dark, info_dark = crop_screenshot_black_bars(dark_bottom_im, mode="smart", threshold=16)
        self.assertIn("bottom", info_dark["guarded_edges"])
        self.assertTrue(info_dark["cropped"])
        self.assertEqual(kept_dark.size, (308, 236))
        all_dark, _ = crop_screenshot_black_bars(dark_bottom_im, mode="all", threshold=16)
        self.assertEqual(all_dark.size, (308, 136))

        # 2c) 单侧极端不对称黑边 (>8% 且对边 <1.5%) 与纵横比畸变守卫
        asym_im = Image.new("RGB", (320, 240), (0, 0, 0))
        ImageDraw.Draw(asym_im).rectangle([0, 0, 319, 214], fill=(90, 150, 70))  # 底部 25/240 = 10.4% 纯黑
        kept_asym, info_asym = crop_screenshot_black_bars(asym_im, mode="smart", threshold=16)
        self.assertIn("bottom", info_asym["guarded_edges"])
        self.assertFalse(info_asym["cropped"])
        self.assertEqual(kept_asym.size, (320, 240))

        narrow_squash_im = Image.new("RGB", (400, 300), (0, 0, 0))  # 4:3 画幅左右各 12% 纯黑 -> 比例偏移 < 0.78
        ImageDraw.Draw(narrow_squash_im).rectangle([48, 0, 351, 299], fill=(120, 90, 210))
        kept_ar, info_ar = crop_screenshot_black_bars(narrow_squash_im, mode="smart", threshold=16)
        self.assertEqual(info_ar["rejected_reason"], "aspect_shift_guard")
        self.assertFalse(info_ar["cropped"])
        self.assertEqual(kept_ar.size, (400, 300))

        # 2d) 边缘细小字体保护（如吃豆人右上角 HI-SCORE 最右侧 2~3px 笔画的 E），smart/all 都不得裁掉
        pacman_im = Image.new("RGB", (256, 224), (0, 0, 0))
        d_pac = ImageDraw.Draw(pacman_im)
        d_pac.rectangle([10, 4, 230, 219], fill=(30, 60, 180))
        d_pac.rectangle([233, 18, 234, 24], fill=(200, 30, 30))  # E 竖笔
        d_pac.rectangle([235, 18, 239, 18], fill=(200, 30, 30))  # E 上横 1px
        d_pac.rectangle([235, 21, 238, 21], fill=(200, 30, 30))  # E 中横 1px
        d_pac.rectangle([235, 24, 239, 24], fill=(200, 30, 30))  # E 下横 1px
        pac_smart, pac_info = crop_screenshot_black_bars(pacman_im, mode="smart", threshold=16)
        self.assertTrue(pac_info["cropped"])
        self.assertEqual(pac_info["box"], (10, 4, 240, 220))
        self.assertEqual(pac_smart.size, (230, 216))
        pac_all, pac_all_info = crop_screenshot_black_bars(pacman_im, mode="all", threshold=16)
        self.assertEqual(pac_all_info["box"], (10, 4, 240, 220))
        self.assertEqual(pac_all.size, (230, 216))

        # 3) 截图比例覆写 (FC 8:7 vs 4:3) 与默认边框/阴影/遮罩渲染
        fc_raw = Image.new("RGBA", (256, 240), (90, 120, 220, 255))
        lay_43 = json.loads(json.dumps(DEFAULT_MIXIMAGE_LAYOUT))
        lay_43["layers"]["screenshot"]["aspect_mode"] = "4:3"
        lay_43["layers"]["screenshot"]["mask_preset"] = "crt"
        lay_43["layers"]["screenshot"]["shadow_alpha"] = 230
        out_crt = render_miximage_from_images({"screenshot": fc_raw}, layout=lay_43, platform_id="famicom")
        self.assertIsNotNone(out_crt)
        self.assertEqual(out_crt.size, (960, 720))

        # 真实 ScreenScraper / RetroArch 遮罩窗口探测校验
        from server.miximage import list_available_bezels
        bezels_map = {b["id"]: b for b in list_available_bezels()}
        for req_id in ("gb", "gbc", "gba", "gamegear", "wonderswancolor", "ngpc", "crt"):
            self.assertIn(req_id, bezels_map)
        self.assertEqual(bezels_map["gba"]["window"], [32, 64, 960, 640])
        self.assertEqual(bezels_map["gbc"]["window"], [197, 95, 640, 577])

        # 4) 6 类合并规则识别
        vert_ss = Image.new("RGBA", (224, 384), (20, 20, 20, 255))
        tall_box = Image.new("RGBA", (320, 600), (20, 20, 20, 255))
        wide_box = Image.new("RGBA", (540, 300), (20, 20, 20, 255))
        self.assertEqual(classify_game_profile("fbneo", {"screenshot": vert_ss, "box": tall_box})["profile_id"], "vertical_tate_dual")
        self.assertEqual(classify_game_profile("gba", {"screenshot": fc_raw, "box": wide_box})["profile_id"], "wide_box_landscape")
        self.assertEqual(classify_game_profile("gb", {"screenshot": fc_raw, "box": tall_box})["profile_id"], "handheld_gb_gbc")
        self.assertEqual(classify_game_profile("famicom", {"screenshot": fc_raw, "box": tall_box})["profile_id"], "console_4_3")

        # 5) HTTP 接口：遮罩列表/自定义上传 + ETag 304 与重建后失效刷新
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            roms_root.mkdir(parents=True)
            paths = ServerPaths(roms_root=roms_root, data_root=data_root)
            paths.ensure_data_dirs()

            gdir = paths.media_dir / "famicom" / "1461"
            _make_png(gdir / "screenshot_wor.png", (256, 240), (30, 120, 200, 255))
            _make_png(gdir / "box3d_jp.png", (325, 600), (200, 50, 50, 255))
            atomic_write_json(gdir / "metadata.json", {
                "ss_game_id": "1461",
                "platform": "famicom",
                "titles": {"en": "1942"},
                "media_inventory": [
                    {"type": "screenshot", "region": "wor", "filename": "screenshot_wor.png"},
                    {"type": "box3d", "region": "jp", "filename": "box3d_jp.png"},
                ],
            })

            httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                # 首次请求 miximage 返回 no-cache + ETag
                with urllib.request.urlopen(f"{base_url}/media/famicom/1461/miximage_jp.webp") as r1:
                    self.assertIn("no-cache", r1.headers.get("Cache-Control", ""))
                    etag1 = r1.headers.get("ETag")
                    self.assertTrue(etag1)

                # 带相同 ETag 命中 304
                req_304 = urllib.request.Request(
                    f"{base_url}/media/famicom/1461/miximage_jp.webp",
                    headers={"If-None-Match": etag1},
                )
                with self.assertRaises(urllib.error.HTTPError) as e_304:
                    urllib.request.urlopen(req_304)
                self.assertEqual(e_304.exception.code, 304)

                # 上传自定义 PNG 遮罩（中央透明开窗）
                bezel_im = Image.new("RGBA", (200, 160), (25, 25, 30, 255))
                ImageDraw.Draw(bezel_im).rectangle([20, 20, 179, 139], fill=(0, 0, 0, 0))
                buf = io.BytesIO()
                bezel_im.save(buf, format="PNG")
                up_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/bezel",
                    data=json.dumps({
                        "filename": "my_custom.png",
                        "data_b64": "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii"),
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                up_res = json.loads(urllib.request.urlopen(up_req).read())
                self.assertEqual(up_res["bezel_id"], "custom:my_custom.png")
                self.assertTrue(any(b["id"] == "custom:my_custom.png" for b in up_res["bezels"]))

                # 启用智能分流 + famicom 4:3 覆写并保存重建，ETag 必须更新（避免旧缓存粘连）
                new_layout = json.loads(json.dumps(DEFAULT_MIXIMAGE_LAYOUT))
                new_layout["layers"]["box"]["x"] = 88
                save_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/layout",
                    data=json.dumps({
                        "layout": new_layout,
                        "profiles_cfg": {"enabled": True, "platform_aspects": {"famicom": "4:3"}},
                        "rebuild": True,
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                save_res = json.loads(urllib.request.urlopen(save_req).read())
                self.assertEqual(save_res["rebuild_stats"]["rebuilt"], 1)
                self.assertEqual(save_res["profiles_cfg"]["platform_aspects"]["famicom"], "4:3")

                with urllib.request.urlopen(f"{base_url}/media/famicom/1461/miximage_jp.webp") as r2:
                    etag2 = r2.headers.get("ETag")
                    self.assertNotEqual(etag1, etag2)

                # 刷新缓存接口测试
                ref_req = urllib.request.Request(
                    f"{base_url}/api/v2/cache/refresh",
                    data=json.dumps({"clear_miximages": False, "rebuild_miximages": True}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                ref_res = json.loads(urllib.request.urlopen(ref_req).read())
                self.assertTrue(ref_res["ok"])
                self.assertTrue(ref_res["cleared_bezel_cache"])
                self.assertEqual(ref_res["rebuilt_miximages"], 1)
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_pending_gamefaqs_english_query_filtering(self) -> None:
        from server.gamefaqs_service import list_pending_works_for_gamefaqs

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            paths = ServerPaths(roms_root=root / "roms", data_root=root / "RetroGameLib")
            paths.ensure_data_dirs()
            db = LibraryDB(paths.db_file)
            db.replace_platform_catalog(
                "dreamcast",
                [
                    {
                        "work_key": "ss::dreamcast::197237",
                        "platform_id": "dreamcast",
                        "ss_game_id": "197237",
                        "title_zh": "永恒的阿卡迪亚",
                        "title_en": "Skies of Arcadia",
                        "title_jp": "Eternal Arcadia",
                        "sort_title": "Skies of Arcadia",
                        "pinyin_initial": "Y",
                        "bind_status": "bound",
                        "year": 2000,
                        "release_date": "2000-10-05",
                        "default_region": "jp",
                        "regions": ["jp"],
                        "media_summary": {},
                    },
                    {
                        "work_key": "ss::dreamcast::99999",
                        "platform_id": "dreamcast",
                        "ss_game_id": "99999",
                        "title_zh": "中文Fallback作品",
                        "title_en": "中文Fallback作品",
                        "title_jp": "ZZZZ(notgame)",
                        "sort_title": "中文Fallback作品",
                        "pinyin_initial": "Z",
                        "bind_status": "bound",
                        "year": 2001,
                        "release_date": "2001-01-01",
                        "default_region": "chs",
                        "regions": ["chs"],
                        "media_summary": {},
                    },
                ],
                [
                    {
                        "id": "rel_dreamcast_99999",
                        "work_key": "ss::dreamcast::99999",
                        "platform_id": "dreamcast",
                        "rel_path": "dreamcast/Fallback Hero (USA).chd",
                        "file_name": "Fallback Hero (USA).chd",
                        "file_size": 100,
                        "file_mtime": 1,
                        "region": "us",
                        "title_en": "Fallback Hero (USA)",
                        "title_zh": "中文Fallback作品",
                    }
                ],
            )
            res = list_pending_works_for_gamefaqs(paths, db)
            by_key = {it["work_key"]: it for it in res["items"]}
            self.assertEqual(by_key["ss::dreamcast::197237"]["title"], "Skies of Arcadia")
            self.assertEqual(by_key["ss::dreamcast::197237"]["title_zh"], "永恒的阿卡迪亚")
            self.assertEqual(by_key["ss::dreamcast::197237"]["search_titles"], ["Skies of Arcadia", "Eternal Arcadia"])
            self.assertEqual(by_key["ss::dreamcast::99999"]["title_en"], "Fallback Hero")
            self.assertEqual(by_key["ss::dreamcast::99999"]["search_titles"], ["Fallback Hero"])

    def test_ss_archives_import_list_backfill_and_delete(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            roms_root = root / "roms"
            data_root = root / "RetroGameLib"
            (roms_root / "famicom").mkdir(parents=True, exist_ok=True)
            srv, _ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            port = srv.server_address[1]
            threading.Thread(target=srv.serve_forever, daemon=True).start()
            base_url = f"http://127.0.0.1:{port}"
            try:
                raw_payload = {
                    "filename": "famicom_1461.json",
                    "data": {
                        "response": {
                            "jeu": {
                                "id": "1461",
                                "nom": "1942",
                                "systeme": {"id": "3", "text": "NES"},
                                "note": {"text": "16"},
                                "noms": [{"region": "jp", "text": "1942"}, {"region": "us", "text": "1942"}],
                                "developpeur": {"text": "Capcom"},
                                "editeur": {"text": "Capcom"},
                                "medias": [],
                            }
                        }
                    },
                }
                imp_req = urllib.request.Request(
                    f"{base_url}/api/v2/ss/archives/import",
                    data=json.dumps(raw_payload).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                imp_res = json.loads(urllib.request.urlopen(imp_req).read())
                self.assertTrue(imp_res["ok"])
                self.assertEqual(imp_res["platform"], "famicom")
                self.assertEqual(imp_res["ss_id"], "1461")

                lst_res = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/ss/archives").read())
                self.assertTrue(lst_res["ok"])
                self.assertEqual(lst_res["total"], 1)
                self.assertEqual(lst_res["items"][0]["rating_10"], "8.0 / 10")
                self.assertTrue(lst_res["items"][0]["has_raw"])

                bf_req = urllib.request.Request(
                    f"{base_url}/api/v2/ss/archives/backfill",
                    data=json.dumps({}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                bf_res = json.loads(urllib.request.urlopen(bf_req).read())
                self.assertTrue(bf_res["ok"])
                self.assertEqual(bf_res["processed"], 1)

                del_req = urllib.request.Request(
                    f"{base_url}/api/v2/ss/archives/delete",
                    data=json.dumps({"key": "famicom_1461.json"}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                del_res = json.loads(urllib.request.urlopen(del_req).read())
                self.assertTrue(del_res["ok"])
                self.assertEqual(del_res["deleted"], "famicom_1461.json")
            finally:
                srv.shutdown()
                srv.server_close()

    def test_merge_split_and_delete_region_endpoints(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            roms_root = root / "roms"
            data_root = root / "RetroGameLib"
            fc_dir = roms_root / "famicom"
            fc_dir.mkdir(parents=True, exist_ok=True)
            (fc_dir / "Alpha Game (JP).nes").write_bytes(b"NES\x1a" + b"\x01" * 64)
            (fc_dir / "Beta Game (US).nes").write_bytes(b"NES\x1a" + b"\x02" * 64)

            srv, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            port = srv.server_address[1]
            threading.Thread(target=srv.serve_forever, daemon=True).start()
            base_url = f"http://127.0.0.1:{port}"
            try:
                scan_platform(ctx.paths, ctx.db, "famicom")
                works_res = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/platforms/famicom/works").read())
                works = works_res["works"]
                self.assertEqual(len(works), 2)
                alpha = next(w for w in works if any("Alpha Game" in r["file_name"] for r in w["releases"]))
                beta = next(w for w in works if any("Beta Game" in r["file_name"] for r in w["releases"]))

                # Merge Beta into Alpha
                merge_req = urllib.request.Request(
                    f"{base_url}/api/v2/works/{urllib.parse.quote(alpha['work_key'])}/bind",
                    data=json.dumps({"action": "merge", "source_work_key": beta["work_key"]}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                merge_res = json.loads(urllib.request.urlopen(merge_req).read())
                self.assertTrue(merge_res["ok"])
                self.assertEqual(merge_res["merged_count"], 1)

                works_after_merge = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/platforms/famicom/works").read())["works"]
                self.assertEqual(len(works_after_merge), 1)
                self.assertEqual(len(works_after_merge[0]["releases"]), 2)

                # Split anchor release out -> must yield 2 separate works again
                merged_work = works_after_merge[0]
                alpha_rel = next(r for r in merged_work["releases"] if "Alpha Game" in r["file_name"])
                split_req = urllib.request.Request(
                    f"{base_url}/api/v2/works/{urllib.parse.quote(merged_work['work_key'])}/bind",
                    data=json.dumps({"action": "split", "release_id": alpha_rel["id"]}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                split_res = json.loads(urllib.request.urlopen(split_req).read())
                self.assertTrue(split_res["ok"])
                works_after_split = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/platforms/famicom/works").read())["works"]
                self.assertEqual(len(works_after_split), 2)

                # Test delete-region on an SS-bound work
                media_dir = data_root / "media" / "famicom" / "9001"
                media_dir.mkdir(parents=True, exist_ok=True)
                jp_file = media_dir / "box2dfront_jp.png"
                us_file = media_dir / "box2dfront_us.png"
                jp_file.write_bytes(b"\x89PNG\r\n\x1a\nJP")
                us_file.write_bytes(b"\x89PNG\r\n\x1a\nUS")
                # 跨区域层覆盖场景：删除 jp 后，引用 jp 的 us 合成缓存也必须失效
                (media_dir / "miximage_jp.webp").write_bytes(b"OLD_JP_MIX")
                (media_dir / "miximage_us.webp").write_bytes(b"OLD_US_MIX")
                (media_dir / "metadata.json").write_text(
                    json.dumps(
                        {
                            "ss_game_id": "9001",
                            "regions_available": ["jp", "us"],
                            "media_inventory": [
                                {"media_type": "box2dfront", "region": "jp", "filename": "box2dfront_jp.png", "downloaded": True, "url": "http://x/jp.png"},
                                {"media_type": "box2dfront", "region": "us", "filename": "box2dfront_us.png", "downloaded": True, "url": "http://x/us.png"},
                            ],
                        }
                    ),
                    encoding="utf-8",
                )
                bind_req = urllib.request.Request(
                    f"{base_url}/api/v2/works/{urllib.parse.quote(works_after_split[0]['work_key'])}/bind",
                    data=json.dumps({"action": "bind", "ss_game_id": "9001"}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                urllib.request.urlopen(bind_req).read()

                del_reg_req = urllib.request.Request(
                    f"{base_url}/api/v2/works/{urllib.parse.quote('ss::famicom::9001')}/delete-region",
                    data=json.dumps({"region": "jp"}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                del_reg_res = json.loads(urllib.request.urlopen(del_reg_req).read())
                self.assertTrue(del_reg_res["ok"])
                self.assertEqual(del_reg_res["deleted_files"], 1)
                self.assertFalse(jp_file.exists())
                self.assertTrue(us_file.exists())
                self.assertFalse((media_dir / "miximage_jp.webp").exists())
                self.assertFalse((media_dir / "miximage_us.webp").exists())
                detail_res = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/works/{urllib.parse.quote('ss::famicom::9001')}").read())
                self.assertEqual(detail_res["work"]["ss_metadata"]["regions_available"], ["us"])
            finally:
                srv.shutdown()
                srv.server_close()

    def test_miximage_platform_layout_and_platform_rebuild(self) -> None:
        from server.miximage import DEFAULT_MIXIMAGE_LAYOUT, resolve_effective_layout_for_game

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            roms_root.mkdir(parents=True)
            paths = ServerPaths(roms_root=roms_root, data_root=data_root)
            paths.ensure_data_dirs()

            dc_dir = paths.media_dir / "dreamcast" / "101"
            fc_dir = paths.media_dir / "famicom" / "202"
            for gdir, plat, gid in ((dc_dir, "dreamcast", "101"), (fc_dir, "famicom", "202")):
                _make_png(gdir / "screenshot_wor.png", (640, 480), (50, 120, 210, 255))
                _make_png(gdir / "box2dfront_wor.png", (300, 300), (200, 80, 80, 255))
                atomic_write_json(gdir / "metadata.json", {
                    "ss_game_id": gid,
                    "platform": plat,
                    "default_region": "wor",
                    "regions_available": ["wor"],
                    "media_inventory": [
                        {"type": "screenshot", "region": "wor", "filename": "screenshot_wor.png"},
                        {"type": "box2dfront", "region": "wor", "filename": "box2dfront_wor.png"},
                    ],
                })
            # 预置占位 miximage 以便验证仅按平台重制
            (fc_dir / "miximage_wor.webp").write_bytes(b"FC_UNTOUCHED")

            httpd, _ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                dc_lay = json.loads(json.dumps(DEFAULT_MIXIMAGE_LAYOUT))
                dc_lay["layers"]["box"]["x"] = 88
                save_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/layout",
                    data=json.dumps({
                        "platform_layout_id": "dreamcast",
                        "platform_layout": dc_lay,
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                save_res = json.loads(urllib.request.urlopen(save_req).read())
                self.assertTrue(save_res["ok"])
                self.assertEqual(save_res["profiles_cfg"]["platform_layouts"]["dreamcast"]["layers"]["box"]["x"], 88)
                self.assertEqual(save_res["layout"]["layers"]["box"]["x"], 36)

                eff_dc, matched_dc = resolve_effective_layout_for_game(paths, "dreamcast", {})
                eff_fc, matched_fc = resolve_effective_layout_for_game(paths, "famicom", {})
                self.assertTrue(matched_dc["has_platform_layout"])
                self.assertFalse(matched_fc["has_platform_layout"])
                self.assertEqual(eff_dc["layers"]["box"]["x"], 88)
                self.assertEqual(eff_fc["layers"]["box"]["x"], 36)

                # 按平台重制 dreamcast（应补全缺失的 miximage_wor.webp，且不覆盖 famicom）
                reb_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/rebuild",
                    data=json.dumps({"platform": "dreamcast", "include_missing": True}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                reb_res = json.loads(urllib.request.urlopen(reb_req).read())
                self.assertTrue(reb_res["ok"])
                self.assertEqual(reb_res["platform_id"], "dreamcast")
                self.assertEqual(reb_res["rebuilt"], 1)
                self.assertTrue((dc_dir / "miximage_wor.webp").exists())
                self.assertEqual((fc_dir / "miximage_wor.webp").read_bytes(), b"FC_UNTOUCHED")

                # 移除 dreamcast 平台专属布局
                clr_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/layout",
                    data=json.dumps({
                        "platform_layout_id": "dreamcast",
                        "clear_platform_layout": True,
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                clr_res = json.loads(urllib.request.urlopen(clr_req).read())
                self.assertNotIn("dreamcast", clr_res["profiles_cfg"]["platform_layouts"])
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_mobile_ui_routes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            roms_root.mkdir(parents=True)
            httpd, _ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                for sub in ("/m", "/m/"):
                    with urllib.request.urlopen(f"{base_url}{sub}") as resp:
                        self.assertEqual(resp.status, 200)
                        body = resp.read().decode("utf-8")
                        self.assertIn("m-bottom-nav", body)
                        self.assertIn("/m/mobile.js", body)
                with urllib.request.urlopen(f"{base_url}/m/mobile.css") as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertIn("text/css", resp.headers.get("Content-Type", ""))
                with urllib.request.urlopen(f"{base_url}/m/mobile.js") as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertIn("javascript", resp.headers.get("Content-Type", ""))
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_strict_fingerprint_and_cjk_romnom_guards(self) -> None:
        from server.config import ServerPaths
        from server.scanner import _pick_best_ss_candidate
        from server.ss_client import ScreenScraperService, build_romnom_candidates

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            paths = ServerPaths(roms_root=tmp_path / "ROMs", data_root=tmp_path / "RetroGameLib")
            paths.server_dir.mkdir(parents=True, exist_ok=True)
            paths.env_file.write_text("SS_DEV_ID=dev\nSS_DEV_PASSWORD=pw\nSS_SOFT_NAME=RetroGameLib\n", encoding="utf-8")
            svc = ScreenScraperService(paths)

            # 1) build_romnom_candidates 必须过滤含中文的内外文件名，只保留纯净英文标题候选
            cands = build_romnom_candidates(
                "famicom",
                file_name="Castlevania II - Simon's Quest [恶魔城II 诅咒的封印][CHS].zip",
                inner_name="恶魔城2 西蒙的任务(v1.2)(简)[未名](US)[ACT](4Mb).nes",
                clean_title_en="Castlevania II - Simon's Quest",
            )
            self.assertEqual(cands, ["Castlevania II - Simon's Quest.nes"])
            self.assertEqual(
                build_romnom_candidates(
                    "famicom",
                    file_name="纯中文名2.zip",
                    inner_name="纯中文2.nes",
                    clean_title_en="2",
                ),
                [],
            )

            # 2) lookup_by_fingerprint 对非街机平台不得附带 romnom，且返回体 romcrc 不匹配时必须拒绝
            captured_params: List[Dict[str, Any]] = []
            mismatch_resp = mock.MagicMock()
            mismatch_resp.status_code = 200
            mismatch_resp.ok = True
            mismatch_resp.json.return_value = {
                "response": {
                    "jeu": {
                        "id": "1482",
                        "noms": [{"region": "wor", "text": "Dynablaster"}],
                        "rom": {"romcrc": "DE808339"},
                        "roms": [{"romcrc": "DE808339"}],
                    }
                }
            }

            def fake_get_mismatch(_url: str, params: Dict[str, Any]):
                captured_params.append(dict(params))
                return mismatch_resp

            with mock.patch.object(svc, "_get_with_retry", side_effect=fake_get_mismatch):
                res = svc.lookup_by_fingerprint(
                    "famicom",
                    crc32="CB170CA0",
                    sha1="AAAA",
                    romnom="恶魔城2 西蒙的任务(v1.2).nes",
                )
            self.assertIsNone(res)
            self.assertEqual(len(captured_params), 1)
            self.assertNotIn("romnom", captured_params[0])

            # 3) 当 romcrc 真正命中时允许通过
            exact_resp = mock.MagicMock()
            exact_resp.status_code = 200
            exact_resp.ok = True
            exact_resp.json.return_value = {
                "response": {
                    "jeu": {
                        "id": "1281",
                        "noms": [{"region": "us", "text": "Castlevania II : Simon's Quest"}],
                        "rom": {"romcrc": "CB170CA0"},
                    }
                }
            }
            with mock.patch.object(svc, "_get_with_retry", return_value=exact_resp):
                ok_res = svc.lookup_by_fingerprint("famicom", crc32="cb170ca0")
            self.assertIsNotNone(ok_res)
            self.assertEqual(ok_res["id"], "1281")

            # 4) lookup_by_romnom 若携带 expected_title，必须拦截不相关撞库游戏与跨代误匹配
            wrong_rn_resp = mock.MagicMock()
            wrong_rn_resp.status_code = 200
            wrong_rn_resp.ok = True
            wrong_rn_resp.json.return_value = {
                "response": {
                    "jeu": {
                        "id": "109290",
                        "noms": [{"region": "jp", "text": "Ganbare Goemon 2"}],
                    }
                }
            }
            with mock.patch.object(svc, "_get_with_retry", return_value=wrong_rn_resp):
                self.assertIsNone(
                    svc.lookup_by_romnom(
                        "famicom",
                        "Castlevania II - Simon's Quest.nes",
                        expected_title="Castlevania II - Simon's Quest",
                    )
                )

            with mock.patch.object(svc, "_get_with_retry", return_value=exact_resp):
                self.assertIsNotNone(
                    svc.lookup_by_romnom(
                        "famicom",
                        "Castlevania II - Simon's Quest.nes",
                        expected_title="Castlevania II - Simon's Quest",
                    )
                )

            # 5) _pick_best_ss_candidate 对续作代差（如 2 vs 1 / 3）实施降权，防止自动错绑
            c1 = {"id": "1280", "noms": [{"region": "us", "text": "Castlevania"}]}
            c3 = {"id": "1282", "noms": [{"region": "us", "text": "Castlevania III"}]}
            best_wrong, wrong_score = _pick_best_ss_candidate([c1, c3], "Castlevania II")
            self.assertLess(wrong_score, 0.72)

    def test_ss_cross_region_alias_filter_and_wheel_hd_priority(self) -> None:
        from server.config import ServerPaths
        from server.ss_client import ScreenScraperService, parse_ss_jeu_to_metadata

        jeu = {
            "id": "1340",
            "noms": [
                {"region": "jp", "text": "Dr. Mario"},
                {"region": "us", "text": "Dr. Mario"},
            ],
            "medias": [
                {"type": "wheel", "region": "jp", "format": "png", "url": "https://example.com/mediaJeu.php?media=wheel(jp)"},
                {"type": "wheel", "region": "us", "format": "png", "url": "https://example.com/mediaJeu.php?media=wheel(jp)"},
                {"type": "wheel", "region": "wor", "format": "png", "url": "https://example.com/mediaJeu.php?media=wheel(wor)"},
                {"type": "wheel", "region": "eu", "format": "png", "url": "https://example.com/mediaJeu.php?media=wheel(wor)"},
                {"type": "wheel", "region": "jp", "format": "png", "url": "https://example.com/mediaJeu.php?media=wheel(wor)"},
                {"type": "wheel-hd", "region": "jp", "format": "png", "url": "https://example.com/mediaJeu.php?media=wheel-hd(jp)"},
                {"type": "maps", "region": "wor", "format": "jpg", "url": "https://example.com/mediaJeu.php?media=maps(1)"},
                {"type": "fanart", "format": "jpg", "url": "https://example.com/mediaJeu.php?media=fanart"},
            ],
        }
        meta = parse_ss_jeu_to_metadata(jeu, "famicom")
        wheels = [it for it in meta["media_inventory"] if it["type"] == "wheel"]
        maps = [it for it in meta["media_inventory"] if it["type"] == "map"]
        self.assertEqual(len(maps), 1)
        # 跨区假别名 (us->wheel(jp), eu->wheel(wor), jp->wheel(wor)) 必须全部被剔除
        self.assertEqual(
            [(w["region"], w["raw_type"], w["filename"]) for w in wheels],
            [
                ("jp", "wheel-hd", "wheel_jp.png"),
                ("jp", "wheel", "wheel_jp_2.png"),
                ("wor", "wheel", "wheel_wor.png"),
            ],
        )
        # 假别名产生的 eu/us 不得污染 regions_available
        self.assertNotIn("eu", meta["regions_available"])

        # save_raw_and_metadata 遇到同文件名自定义/借用覆盖时，不能丢失 custom / borrowed_from 标记
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            paths = ServerPaths(roms_root=tmp_path / "ROMs", data_root=tmp_path / "RetroGameLib")
            paths.server_dir.mkdir(parents=True, exist_ok=True)
            svc = ScreenScraperService(paths)
            png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 24
            with mock.patch("PIL.Image.open") as mock_open:
                mock_im = mock.MagicMock()
                mock_im.__enter__.return_value = mock_im
                mock_im.width, mock_im.height = 320, 120
                mock_open.return_value = mock_im
                svc.upload_custom_asset(
                    "famicom",
                    "1340",
                    media_type="wheel",
                    region="jp",
                    filename="custom_jp.png",
                    content=png_bytes,
                    borrowed_from="SS FDS #88156 wheel (jp)",
                )
            refreshed = svc.save_raw_and_metadata("famicom", jeu)
            jp_wheels = [it for it in refreshed["media_inventory"] if it["type"] == "wheel" and it["region"] == "jp"]
            self.assertEqual(len(jp_wheels), 1)
            self.assertTrue(jp_wheels[0].get("custom"))
            self.assertEqual(jp_wheels[0].get("borrowed_from"), "SS FDS #88156 wheel (jp)")

    def test_cross_platform_borrow_search_and_import_apis(self) -> None:
        from PIL import Image
        import io

        buf = io.BytesIO()
        Image.new("RGBA", (32, 16), (255, 80, 40, 255)).save(buf, format="PNG")
        png_bytes = buf.getvalue()

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            (roms_root / "famicom").mkdir(parents=True)
            (roms_root / "sfc").mkdir(parents=True)
            (roms_root / "famicom" / "Donkey Kong Jr. (Japan).nes").write_bytes(b"NES\x1a" + b"\x00" * 32)
            (roms_root / "sfc" / "Donkey Kong Country 2 (Japan).sfc").write_bytes(b"SFC" + b"\x00" * 32)

            httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                ctx.paths.config_file.write_text(
                    json.dumps({"ss": {"devid": "dev", "devpassword": "pw", "ssid": "u", "sspassword": "p", "softname": "RetroGameLib"}}),
                    encoding="utf-8",
                )
                # 初始化两个已绑定作品：famicom/1351（无 wheel_jp）与 sfc/2169（有 wheel_jp）
                scan_platform(ctx.paths, ctx.db, "famicom", enable_scrape=False)
                scan_platform(ctx.paths, ctx.db, "sfc", enable_scrape=False)
                fc_works = ctx.db.list_works("famicom")
                sfc_works = ctx.db.list_works("sfc")
                self.assertEqual(len(fc_works), 1)
                self.assertEqual(len(sfc_works), 1)

                from server.scanner import load_bindings, save_bindings
                bindings = load_bindings(ctx.paths)
                bindings["by_rel_path"]["famicom/Donkey Kong Jr. (Japan).nes"] = {
                    "platform_id": "famicom", "ss_game_id": "1351", "bind_status": "bound",
                }
                bindings["by_rel_path"]["sfc/Donkey Kong Country 2 (Japan).sfc"] = {
                    "platform_id": "sfc", "ss_game_id": "2169", "bind_status": "bound",
                }
                save_bindings(ctx.paths, bindings)
                ctx.paths.env_file.write_text("SS_DEV_ID=dev\nSS_DEV_PASSWORD=pw\nSS_USER=u\nSS_PASSWORD=p\nSS_SOFT_NAME=RetroGameLib\n", encoding="utf-8")
                ctx.ss.save_raw_and_metadata(
                    "famicom",
                    {
                        "id": "1351",
                        "noms": [{"region": "us", "text": "Donkey Kong Jr."}],
                        "medias": [
                            {"type": "wheel", "region": "eu", "format": "png", "url": "https://example.com/mediaJeu.php?devid=***&ssid=***&media=wheel(eu)"},
                            {"type": "wheel-carbon", "region": "eu", "format": "png", "url": "https://example.com/mediaJeu.php?devid=***&ssid=***&media=wheel-carbon(eu)"},
                            {"type": "wheel", "region": "us", "format": "png", "url": "https://example.com/mediaJeu.php?devid=***&ssid=***&media=wheel(us)"},
                        ],
                    },
                )
                ctx.ss.upload_custom_asset("famicom", "1351", media_type="wheel", region="us", filename="wheel_us.png", content=png_bytes)
                ctx.ss.save_raw_and_metadata("sfc", {"id": "2169", "noms": [{"region": "jp", "text": "Super Donkey Kong 2"}], "medias": []})
                ctx.ss.upload_custom_asset("sfc", "2169", media_type="wheel", region="jp", filename="wheel_jp.png", content=png_bytes)
                scan_platform(ctx.paths, ctx.db, "famicom", enable_scrape=False)
                scan_platform(ctx.paths, ctx.db, "sfc", enable_scrape=False)

                # 1) 验证新版页面包含媒体槽位矩阵与跨平台借用筛选控件
                html = urllib.request.urlopen(f"{base_url}/").read().decode("utf-8")
                self.assertIn("asset-slot-grid", html)
                self.assertIn("borrow-results-grid", html)

                # 2) 验证 SS 跨平台借用搜索（如 FDS #88156），并自动过滤伪跨区别名
                fake_fds_jeux = [
                    {
                        "id": "88156",
                        "noms": [{"region": "jp", "text": "Donkey Kong Jr."}],
                        "medias": [
                            {"type": "wheel", "region": "jp", "format": "png", "url": "https://example.com/mediaJeu.php?media=wheel(jp)"},
                            {"type": "wheel", "region": "jp", "format": "png", "url": "https://example.com/mediaJeu.php?media=wheel(wor)"},
                        ],
                    }
                ]
                fake_dl_resp = mock.MagicMock()
                fake_dl_resp.ok = True
                fake_dl_resp.content = png_bytes
                fake_dl_resp.headers = {"Content-Type": "image/png"}

                with mock.patch.object(ctx.ss, "is_configured", return_value=True), \
                     mock.patch.object(ctx.ss, "search_by_system_id", return_value=fake_fds_jeux), \
                     mock.patch.object(ctx.ss, "_get_with_retry", return_value=fake_dl_resp):
                    s_res = json.loads(
                        urllib.request.urlopen(
                            f"{base_url}/api/v2/ss/borrow/search?platform=fds&source_platform=famicom&media_type=wheel&region=jp&q=Donkey+Kong+Jr"
                        ).read()
                    )
                    self.assertTrue(s_res["ok"])
                    self.assertEqual(len(s_res["items"]), 1)
                    item = s_res["items"][0]
                    self.assertEqual(item["ss_game_id"], "88156")
                    self.assertEqual(item["region"], "jp")

                    # 导入借用的 FDS JP Logo 到 famicom/1351
                    imp_req = urllib.request.Request(
                        f"{base_url}/api/v2/works/ss::famicom::1351/assets/borrow",
                        data=json.dumps({
                            "source": "ss",
                            "media_type": "wheel",
                            "target_region": "jp",
                            "token": item["token"],
                            "format": "png",
                            "borrowed_from": item["borrowed_from"],
                        }).encode("utf-8"),
                        method="POST",
                        headers={"Content-Type": "application/json"},
                    )
                    imp_res = json.loads(urllib.request.urlopen(imp_req).read())
                    self.assertTrue(imp_res["ok"])
                    self.assertEqual(imp_res["asset"]["filename"], "wheel_jp.png")
                    self.assertTrue((ctx.paths.media_dir / "famicom" / "1351" / "wheel_jp.png").exists())

                # 3) 验证“本作品其他区域”可同时列出已下载与 SS 未下载的其他区素材（如欧版 wheel(eu) / wheel-carbon(eu)）
                sc_res = json.loads(
                    urllib.request.urlopen(
                        f"{base_url}/api/v2/works/ss::famicom::1351/assets/self-candidates?media_type=wheel&exclude_region=jp&include_variants=0"
                    ).read()
                )
                self.assertTrue(sc_res["ok"])
                self.assertEqual(
                    [(it["region"], it["raw_type"], it["downloaded"]) for it in sc_res["items"]],
                    [("us", "wheel", True), ("eu", "wheel", False)],
                )
                sc_var = json.loads(
                    urllib.request.urlopen(
                        f"{base_url}/api/v2/works/ss::famicom::1351/assets/self-candidates?media_type=wheel&exclude_region=jp&include_variants=1"
                    ).read()
                )
                self.assertTrue(any(it["region"] == "eu" and it["raw_type"] == "wheel-carbon" for it in sc_var["items"]))

                # 4) 验证本地库跨作品检索与本作品其他区域借用
                loc_res = json.loads(
                    urllib.request.urlopen(
                        f"{base_url}/api/v2/assets/local-search?media_type=wheel&region=jp&exclude_work_key=ss::famicom::1351"
                    ).read()
                )
                self.assertTrue(loc_res["ok"])
                self.assertEqual(len(loc_res["items"]), 1)
                self.assertEqual(loc_res["items"][0]["ss_game_id"], "2169")

                self_req = urllib.request.Request(
                    f"{base_url}/api/v2/works/ss::famicom::1351/assets/borrow",
                    data=json.dumps({
                        "source": "self",
                        "media_type": "wheel",
                        "target_region": "eu",
                        "source_work_key": "ss::famicom::1351",
                        "source_filename": "wheel_us.png",
                        "borrowed_from": "本作品 (US) wheel_us.png",
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                self_res = json.loads(urllib.request.urlopen(self_req).read())
                self.assertTrue(self_res["ok"])
                self.assertTrue((ctx.paths.media_dir / "famicom" / "1351" / "wheel_eu.png").exists())
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_miximage_p0_region_prefs_backfill_and_fingerprint_cache(self) -> None:
        import time
        from server.audit_backfill import backfill_work_metadata
        from server.miximage import (
            apply_miximage_config_patch,
            bezel_cache_key,
            ensure_miximage,
            get_miximage_layout,
            merge_miximage_layout_patch,
        )

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            paths = ServerPaths(roms_root=tmp_path / "ROMs", data_root=tmp_path / "RetroGameLib")
            paths.ensure_data_dirs()

            atomic_write_json(
                paths.raw_dir / "famicom_1278.json",
                {"response": {"jeu": {"id": "1278", "roms": [{"romcrc": "AABBCCDD"}]}}},
            )
            gdir = paths.media_dir / "famicom" / "1278"
            _make_png(gdir / "screenshot_jp.png", (256, 240), (30, 90, 200, 255))
            atomic_write_json(gdir / "metadata.json", {
                "id": "1278",
                "platform_id": "famicom",
                "titles": {"en": "Cache Test"},
                "regions_available": ["jp"],
                "default_region": "jp",
                "miximage_regions": {"screenshot": "us"},
                "media_inventory": [
                    {"type": "screenshot", "region": "jp", "filename": "screenshot_jp.png", "downloaded": True},
                ],
            })

            # 1) 回填必须保留每游戏区域偏好
            backfill_work_metadata(paths, None, "famicom", "1278")
            meta_after = read_json(gdir / "metadata.json", {}) or {}
            self.assertEqual(meta_after.get("default_region"), "jp")
            self.assertEqual(meta_after.get("miximage_regions"), {"screenshot": "us"})

            # 2) 懒生成后修改布局，缓存指纹需自动判定失效并重建
            mix_path = ensure_miximage(paths, "famicom", "1278", "jp")
            self.assertIsNotNone(mix_path)
            sidecar = gdir / ".miximage_jp.json"
            self.assertTrue(sidecar.exists())
            sig_before = (read_json(sidecar, {}) or {}).get("signature")
            mtime_before = mix_path.stat().st_mtime_ns
            new_base = merge_miximage_layout_patch(
                get_miximage_layout(paths),
                {"layers": {"box": {"x": 77}}},
            )
            apply_miximage_config_patch(paths, {"layout": new_base})
            time.sleep(0.02)
            mix_path2 = ensure_miximage(paths, "famicom", "1278", "jp")
            self.assertIsNotNone(mix_path2)
            self.assertGreater(mix_path2.stat().st_mtime_ns, mtime_before)
            self.assertNotEqual((read_json(sidecar, {}) or {}).get("signature"), sig_before)

            # 3) 遮罩缓存 key 必须随文件 mtime/size 变化
            bdir = paths.server_dir / "bezels"
            bdir.mkdir(parents=True, exist_ok=True)
            bezel_fp = bdir / "cache_test.png"
            Image.new("RGBA", (100, 80), (255, 255, 255, 255)).save(bezel_fp)
            key1 = bezel_cache_key(bezel_fp)
            time.sleep(0.02)
            Image.new("RGBA", (120, 90), (255, 255, 255, 255)).save(bezel_fp)
            key2 = bezel_cache_key(bezel_fp)
            self.assertNotEqual(key1, key2)

    def test_miximage_v2_rules_traits_preview_and_rule_preview(self) -> None:
        import time
        from server.miximage import (
            DEFAULT_PROFILE_DIFFS,
            apply_miximage_config_patch,
            get_miximage_config_payload,
            get_miximage_layout,
            merge_miximage_layout_patch,
            resolve_miximage_recipe,
        )

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            roms_root.mkdir(parents=True)
            paths = ServerPaths(roms_root=roms_root, data_root=data_root)
            paths.ensure_data_dirs()

            def _setup(pid: str, sid: str, *, screenshot_size, box_size=None, support=True):
                gdir = paths.media_dir / pid / sid
                inv = [{"type": "screenshot", "region": "wor", "filename": "screenshot_wor.png", "downloaded": True}]
                _make_png(gdir / "screenshot_wor.png", screenshot_size, (80, 120, 200, 255))
                _make_png(gdir / "screenshot_jp.png", screenshot_size, (200, 120, 80, 255))
                inv.append({"type": "screenshot", "region": "jp", "filename": "screenshot_jp.png", "downloaded": True})
                if box_size:
                    _make_png(gdir / "box2dfront_jp.png", box_size, (180, 90, 90, 255))
                    inv.append({"type": "box2dfront", "region": "jp", "filename": "box2dfront_jp.png", "downloaded": True})
                if support:
                    _make_png(gdir / "support_jp.png", (200, 100), (90, 180, 90, 255))
                    inv.append({"type": "support", "region": "jp", "filename": "support_jp.png", "downloaded": True})
                _make_png(gdir / "wheel_wor.png", (300, 80), (255, 255, 255, 255))
                inv.append({"type": "wheel", "region": "wor", "filename": "wheel_wor.png", "downloaded": True})
                atomic_write_json(gdir / "metadata.json", {
                    "id": sid,
                    "platform_id": pid,
                    "titles": {"en": f"{pid}-{sid}"},
                    "regions_available": ["wor", "jp"],
                    "media_inventory": inv,
                })
                return gdir

            _setup("gba", "1", screenshot_size=(240, 160), box_size=(500, 300))
            _setup("nds", "2", screenshot_size=(256, 192), box_size=(300, 400))
            _setup("pico8", "3", screenshot_size=(320, 240), box_size=(300, 400), support=False)
            apply_miximage_config_patch(paths, {"enabled": True})

            # 1) 正交规则 + 平台特性：横盒胜出，但 GBA 遮罩/比例仍保留
            recipe = resolve_miximage_recipe(paths, "gba", "1", "wor")
            self.assertEqual(recipe["matched"]["profile_id"], "wide_box_landscape")
            self.assertEqual(recipe["layout"]["layers"]["screenshot"]["mask_preset"], "gba")
            self.assertEqual(recipe["layout"]["layers"]["screenshot"]["aspect_mode"], "3:2")
            # 手动平台比例应能覆盖内置平台特性
            apply_miximage_config_patch(paths, {"platform_aspects": {"gba": "4:3"}})
            recipe_manual_aspect = resolve_miximage_recipe(paths, "gba", "1", "wor")
            self.assertEqual(recipe_manual_aspect["layout"]["layers"]["screenshot"]["aspect_mode"], "4:3")
            # 2) NDS 上屏横向截图不再被平台强制成竖屏
            recipe_nds = resolve_miximage_recipe(paths, "nds", "2", "wor")
            self.assertNotEqual(recipe_nds["matched"]["profile_id"], "vertical_tate_dual")
            self.assertAlmostEqual(recipe_nds["features"]["screenshot_ar"], 1.333, places=3)
            # 3) 数字平台缺载体进入兜底
            recipe_pico = resolve_miximage_recipe(paths, "pico8", "3", "wor")
            self.assertEqual(recipe_pico["matched"]["profile_id"], "minimal_missing")

            # 4) 稀疏配置：保存与内置相同的 profile 不应固化成自定义
            base = get_miximage_layout(paths)
            builtin_full = merge_miximage_layout_patch(base, DEFAULT_PROFILE_DIFFS["wide_box_landscape"])
            apply_miximage_config_patch(paths, {"profile_diffs": {"wide_box_landscape": builtin_full}})
            payload = get_miximage_config_payload(paths)
            self.assertNotIn("wide_box_landscape", payload["custom_profile_diffs"])
            custom_full = json.loads(json.dumps(builtin_full))
            custom_full["layers"]["box"]["x"] = 77
            apply_miximage_config_patch(paths, {"profile_diffs": {"wide_box_landscape": custom_full}})
            payload = get_miximage_config_payload(paths)
            self.assertIn("wide_box_landscape", payload["custom_profile_diffs"])
            self.assertEqual(payload["custom_profile_diffs"]["wide_box_landscape"]["layers"]["box"]["x"], 77)
            # 修改基准布局时，profile 没覆盖的字段应继承新基准（而不是被旧快照冻结）
            profile_full_before_base_change = merge_miximage_layout_patch(
                payload["base_layout"], payload["profile_diffs"]["wide_box_landscape"]
            )
            new_base = merge_miximage_layout_patch(
                payload["base_layout"], {"layers": {"screenshot": {"shadow_blur": 31}}}
            )
            apply_miximage_config_patch(paths, {
                "layout": new_base,
                "profile_diffs": {"wide_box_landscape": profile_full_before_base_change},
            })
            payload = get_miximage_config_payload(paths)
            rec_inherit = resolve_miximage_recipe(paths, "gba", "1", "wor")
            self.assertEqual(rec_inherit["layout"]["layers"]["screenshot"]["shadow_blur"], 31)
            self.assertEqual(rec_inherit["layout"]["layers"]["box"]["x"], 77)

            httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                # 4b) HTTP 范围保存接口
                patch_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/layout",
                    data=json.dumps({"config_patch": {"platform_aspects": {"gba": "4:3"}}}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                patch_res = json.loads(urllib.request.urlopen(patch_req).read())
                self.assertTrue(patch_res["ok"])
                self.assertEqual(patch_res["config_v2"]["platform_aspects"]["gba"], "4:3")
                # 5) 预览接口接受草稿配置与层区域覆盖，并返回每层实测矩形
                draft = {
                    "base_layout": payload["base_layout"],
                    "enabled": True,
                    "custom_profile_diffs": payload["custom_profile_diffs"],
                    "platform_layout_diffs": payload["platform_layout_diffs"],
                    "platform_aspects": payload["platform_aspects"],
                    "rules": payload["rules"],
                    "traits": payload["traits"],
                }
                preview_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/preview",
                    data=json.dumps({
                        "platform_id": "gba",
                        "ss_game_id": "1",
                        "region": "wor",
                        "layer_regions": {"screenshot": "jp"},
                        "config_draft": draft,
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                preview = json.loads(urllib.request.urlopen(preview_req).read())
                self.assertTrue(preview["ok"])
                self.assertEqual(preview["recipe"]["matched"]["profile_id"], "wide_box_landscape")
                self.assertEqual(preview["recipe"]["sources"]["screenshot"]["filename"], "screenshot_jp.png")
                self.assertEqual(preview["layout"]["layers"]["screenshot"]["mask_preset"], "gba")
                self.assertEqual(preview["layer_boxes"]["box"]["w"] > 0, True)

                # 6) 预置区域偏好接口保存并合成
                pref_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/preferences",
                    data=json.dumps({
                        "platform_id": "gba",
                        "ss_game_id": "1",
                        "default_region": "wor",
                        "layer_regions": {"screenshot": "jp"},
                        "build": True,
                        "force": True,
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                pref = json.loads(urllib.request.urlopen(pref_req).read())
                self.assertTrue(pref["ok"])
                self.assertTrue(pref["built"])
                meta = read_json(paths.media_dir / "gba" / "1" / "metadata.json", {}) or {}
                self.assertEqual(meta.get("miximage_regions"), {"screenshot": "jp"})

                # 7) 规则影响预演
                all_console_rules = [{
                    "id": "all_console",
                    "name": "all console",
                    "facet": "layout",
                    "priority": 200,
                    "profile": "console_4_3",
                    "when": {},
                }]
                draft["rules"] = all_console_rules
                rule_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/rules/preview",
                    data=json.dumps({"config_draft": draft}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                rule_res = json.loads(urllib.request.urlopen(rule_req).read())
                self.assertTrue(rule_res["ok"])
                self.assertGreaterEqual(rule_res["total"], 3)
                self.assertGreaterEqual(rule_res["changed_count"], 1)

                # 8) 后台增量重建任务
                job_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/rebuild",
                    data=json.dumps({
                        "platform": "gba",
                        "include_missing": True,
                        "async": True,
                        "force": False,
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                job_res = json.loads(urllib.request.urlopen(job_req).read())
                self.assertTrue(job_res["ok"])
                job_id = job_res["job"]["job_id"]
                final_job = {}
                for _ in range(100):
                    final_job = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/jobs/{job_id}").read())["job"]
                    if final_job.get("state") in ("done", "error", "cancelled"):
                        break
                    time.sleep(0.05)
                self.assertEqual(final_job.get("state"), "done")
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_multidisc_support_parsing_and_miximage_horizontal_stack(self) -> None:
        import base64
        import io
        from PIL import Image, ImageDraw
        from server.miximage import (
            DEFAULT_MIXIMAGE_LAYOUT,
            miximage_cache_signature,
            normalize_miximage_layout,
            render_miximage_from_dir,
            resolve_miximage_support_files,
        )
        from server.ss_client import parse_ss_jeu_to_metadata

        # 1) 验证多碟 disc_index 解析，及“有分碟编号时过滤无编号汇总重复项”
        jeu = {
            "id": "22054",
            "noms": [{"region": "us", "text": "Shadow Hearts : Covenant"}],
            "medias": [
                {"type": "support-2D", "region": "us", "format": "png", "url": "https://example.com/mediaJeu.php?media=support-2D(us)"},
                {"type": "support-2D", "region": "us", "format": "png", "url": "https://example.com/mediaJeu.php?media=support-2D(us)[2]"},
                {"type": "support-2D", "region": "us", "format": "png", "url": "https://example.com/mediaJeu.php?media=support-2D(us)[1]"},
                {"type": "support-2D", "region": "jp", "format": "png", "url": "https://example.com/mediaJeu.php?media=support-2D(jp)[1]"},
                {"type": "support-2D", "region": "jp", "format": "png", "url": "https://example.com/mediaJeu.php?media=support-2D(jp)[2]"},
            ],
        }
        parsed = parse_ss_jeu_to_metadata(jeu, "ps2")
        us_sup = [it for it in parsed["media_inventory"] if it["type"] == "support" and it["region"] == "us"]
        jp_sup = [it for it in parsed["media_inventory"] if it["type"] == "support" and it["region"] == "jp"]
        self.assertEqual([(it["filename"], it.get("disc_index")) for it in us_sup], [("support_us.png", 1), ("support_us_2.png", 2)])
        self.assertEqual([(it["filename"], it.get("disc_index")) for it in jp_sup], [("support_jp.png", 1), ("support_jp_2.png", 2)])

        def _disc_png(color: tuple[int, int, int, int]) -> bytes:
            im = Image.new("RGBA", (200, 200), (0, 0, 0, 0))
            dr = ImageDraw.Draw(im)
            dr.ellipse((8, 8, 192, 192), fill=color)
            b = io.BytesIO()
            im.save(b, format="PNG")
            return b.getvalue()

        d1_bytes = _disc_png((220, 40, 40, 255))
        d2_bytes = _disc_png((40, 180, 60, 255))
        d3_bytes = _disc_png((40, 90, 220, 255))

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            (roms_root / "ps2").mkdir(parents=True)
            httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                gdir = ctx.paths.media_dir / "ps2" / "22131"
                gdir.mkdir(parents=True, exist_ok=True)
                (gdir / "support_jp.png").write_bytes(d1_bytes)
                meta_obj = {
                    "id": "22131",
                    "platform_id": "ps2",
                    "titles": {"jp": "Xenosaga III"},
                    "regions_available": ["jp"],
                    "media_inventory": [
                        {"type": "support", "raw_type": "support-2D", "region": "jp", "disc_index": 1, "format": "png", "filename": "support_jp.png", "downloaded": True},
                        {"type": "support", "raw_type": "support-2D", "region": "jp", "disc_index": 2, "format": "png", "filename": "support_jp_2.png", "downloaded": True},
                        {"type": "support", "raw_type": "support-2D", "region": "jp", "disc_index": 3, "format": "png", "filename": "support_jp_3.png", "downloaded": True},
                    ],
                }
                (gdir / "metadata.json").write_text(json.dumps(meta_obj), encoding="utf-8")

                single_layout = normalize_miximage_layout(DEFAULT_MIXIMAGE_LAYOUT)
                for k in ("screenshot", "box", "wheel"):
                    single_layout["layers"][k]["visible"] = False
                single_layout["layers"]["support"].update({"anchor": "top-left", "x": 0, "y": 0, "max_w": 200, "max_h": 200, "shadow_alpha": 0})
                sig_single = miximage_cache_signature(ctx.paths, "ps2", "22131", "jp", explicit_layout=single_layout)
                im_single = render_miximage_from_dir(gdir, "jp", layout=single_layout, platform_id="ps2", paths=ctx.paths)
                self.assertIsNotNone(im_single)
                bbox_single = im_single.getbbox()
                self.assertIsNotNone(bbox_single)
                self.assertLessEqual(bbox_single[2] - bbox_single[0], 205)

                # 补入第 2/3 碟后：v2 缓存签名必须失效并自动横向堆叠
                (gdir / "support_jp_2.png").write_bytes(d2_bytes)
                (gdir / "support_jp_3.png").write_bytes(d3_bytes)
                sig_stack = miximage_cache_signature(ctx.paths, "ps2", "22131", "jp", explicit_layout=single_layout)
                self.assertNotEqual(sig_single, sig_stack)
                sup_files = resolve_miximage_support_files(gdir, "jp")
                self.assertEqual([p.name for p in sup_files], ["support_jp.png", "support_jp_2.png", "support_jp_3.png"])

                im_stack = render_miximage_from_dir(gdir, "jp", layout=single_layout, platform_id="ps2", paths=ctx.paths)
                self.assertIsNotNone(im_stack)
                bbox_stack = im_stack.getbbox()
                self.assertIsNotNone(bbox_stack)
                stack_w = bbox_stack[2] - bbox_stack[0]
                self.assertGreater(stack_w, 280)
                self.assertLessEqual(stack_w, 425)

                # stack_mode = "single" 时应强制只显示第 1 张
                forced_single = normalize_miximage_layout(single_layout)
                forced_single["layers"]["support"]["stack_mode"] = "single"
                im_forced = render_miximage_from_dir(gdir, "jp", layout=forced_single, platform_id="ps2", paths=ctx.paths)
                bbox_forced = im_forced.getbbox()
                self.assertLessEqual(bbox_forced[2] - bbox_forced[0], 205)

                # 3) 验证 sample-assets 返回 support_list / disc_count 与 preview 支持多碟 custom_images_b64 列表
                sa_res = json.loads(
                    urllib.request.urlopen(f"{base_url}/api/v2/miximages/sample-assets?platform_id=ps2&ss_game_id=22131&region=jp").read()
                )
                self.assertTrue(sa_res["ok"])
                self.assertEqual(len(sa_res["support_list"]), 3)
                self.assertEqual(sa_res["source_info"]["support"]["disc_count"], 3)

                b64_list = ["data:image/png;base64," + base64.b64encode(raw).decode("ascii") for raw in (d1_bytes, d2_bytes)]
                prev_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/preview",
                    data=json.dumps({
                        "platform_id": "",
                        "ss_game_id": "",
                        "region": "jp",
                        "layout": single_layout,
                        "custom_images_b64": {"support": b64_list},
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                prev_res = json.loads(urllib.request.urlopen(prev_req).read())
                self.assertTrue(prev_res["ok"])
                self.assertTrue(prev_res["data_url"].startswith("data:image/webp;base64,"))
                self.assertGreater(prev_res["layer_boxes"]["support"]["w"], 240)
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_multidisc_encoded_index_and_rom_disc_count_filter(self) -> None:
        from server.ss_client import parse_ss_jeu_to_metadata

        jeu = {
            "id": "19260",
            "noms": [{"region": "ss", "text": "Metal Gear Solid"}],
            "roms": [
                {"romfilename": "Metal Gear Solid (USA) (Disc 1).chd"},
                {"romfilename": "Metal Gear Solid (USA) (Disc 2).chd"},
            ],
            "medias": [
                {"type": "support-2D", "region": "jp", "format": "png", "url": "https://example.com/mediaJeu.php?media=support-2D%28jp%29%5B1%5D"},
                {"type": "support-2D", "region": "jp", "format": "png", "url": "https://example.com/mediaJeu.php?media=support-2D%28jp%29%5B2%5D"},
                {"type": "support-2D", "region": "jp", "format": "png", "url": "https://example.com/mediaJeu.php?media=support-2D%28jp%29%5B3%5D"},
            ],
        }
        parsed = parse_ss_jeu_to_metadata(jeu, "psx")
        support = [it for it in parsed["media_inventory"] if it["type"] == "support"]
        self.assertEqual(parsed.get("disc_count"), 2)
        self.assertEqual([it.get("disc_index") for it in support], [1, 2])
        self.assertEqual([it["filename"] for it in support], ["support_jp.png", "support_jp_2.png"])

    def test_asia_jp_fallback_and_multi_cover_regions(self) -> None:
        from server.config import media_region_candidates, normalize_region, region_base
        from server.ss_client import parse_ss_jeu_to_metadata

        jeu = {
            "id": "19249",
            "noms": [{"region": "us", "text": "Final Fantasy VII"}],
            "roms": [{"romfilename": "Final Fantasy VII (USA) (Disc 1).chd"}],
            "medias": [
                {"type": "box-2D", "region": "asi", "format": "png", "url": "https://example.com/mediaJeu.php?media=box-2D(asi)[1]"},
                {"type": "box-2D", "region": "asi", "format": "png", "url": "https://example.com/mediaJeu.php?media=box-2D(asi)[2]"},
                {"type": "box-2D", "region": "us", "format": "png", "url": "https://example.com/mediaJeu.php?media=box-2D(us)"},
            ],
        }
        parsed = parse_ss_jeu_to_metadata(jeu, "psx")
        fronts = [it for it in parsed["media_inventory"] if it["type"] == "box2dfront"]
        self.assertEqual(
            [(it["region"], it["filename"], it.get("cover_index")) for it in fronts],
            [("asi", "box2dfront_asi.png", None), ("asi2", "box2dfront_asi_2.png", 2), ("us", "box2dfront_us.png", None)],
        )
        self.assertIn("asi2", parsed["regions_available"])
        self.assertEqual(normalize_region("asia"), "asi")
        self.assertEqual(region_base("asi2"), "asi")
        self.assertEqual(media_region_candidates("jp")[:3], ["jp", "asi", "asi2"])

    def test_multi_media_suffix_and_duplicate_fingerprint_filter(self) -> None:
        from server.ss_client import parse_ss_jeu_to_metadata

        jeu = {
            "id": "1250",
            "noms": [{"region": "jp", "text": "The Legend of Zelda"}],
            "medias": [
                {"type": "fanart", "format": "jpg", "crc": "aaaa", "url": "https://example.com/mediaJeu.php?media=fanart"},
                {"type": "fanart", "format": "jpg", "crc": "bbbb", "url": "https://example.com/mediaJeu.php?media=fanart"},
                # 同一 CRC 的不同格式条目是重复内容，不应生成两个文件
                {"type": "maps", "region": "wor", "format": "jpg", "crc": "cccc", "url": "https://example.com/mediaJeu.php?media=maps(1)"},
                {"type": "maps", "region": "wor", "format": "png", "crc": "cccc", "url": "https://example.com/mediaJeu.php?media=maps(2)"},
                {"type": "maps", "region": "wor", "format": "png", "crc": "dddd", "url": "https://example.com/mediaJeu.php?media=maps(3)"},
            ],
        }
        parsed = parse_ss_jeu_to_metadata(jeu, "famicom")
        fanarts = [it for it in parsed["media_inventory"] if it["type"] == "fanart"]
        maps = [it for it in parsed["media_inventory"] if it["type"] == "map"]
        self.assertEqual([it["filename"] for it in fanarts], ["fanart_wor.jpg", "fanart_wor_2.jpg"])
        self.assertEqual([it["filename"] for it in maps], ["map_wor.jpg", "map_wor.png"])
        self.assertEqual({it["region"] for it in fanarts}, {"wor"})
        self.assertEqual({it["region"] for it in maps}, {"wor"})

    def test_quick_download_keeps_all_distinct_multi_media(self) -> None:
        from server.ss_client import ScreenScraperService

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            paths = ServerPaths(roms_root=root / "roms", data_root=root / "RetroGameLib")
            paths.ensure_data_dirs()
            svc = ScreenScraperService(paths)
            jeu = {
                "id": "1250",
                "noms": [{"region": "jp", "text": "The Legend of Zelda"}],
                "medias": [
                    {"type": "maps", "region": "wor", "format": "jpg", "crc": "a1", "url": "https://example.com/mediaJeu.php?media=maps(1)"},
                    {"type": "maps", "region": "wor", "format": "jpg", "crc": "a2", "url": "https://example.com/mediaJeu.php?media=maps(2)"},
                ],
            }

            class _Resp:
                ok = True
                content = b"fake-image"

            svc._get_with_retry = lambda *args, **kwargs: _Resp()
            n = svc.download_missing_regions(
                "famicom",
                "1250",
                ["wor"],
                jeu=jeu,
                media_types=["map"],
                region_priority=["jp", "asi", "en", "us", "eu", "wor"],
            )
            self.assertEqual(n, 2)
            gdir = paths.media_dir / "famicom" / "1250"
            self.assertTrue((gdir / "map_wor.jpg").is_file())
            self.assertTrue((gdir / "map_wor_2.jpg").is_file())

    def test_document_upload_stores_text_and_unique_names(self) -> None:
        from server.app import _collect_release_documents, _store_release_document

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            paths = ServerPaths(roms_root=root / "roms", data_root=root / "RetroGameLib")
            rom = paths.roms_root / "sfc" / "Game.zip"
            rom.parent.mkdir(parents=True)
            rom.write_bytes(b"rom")
            rel = {"id": "rel1", "rel_path": "sfc/Game.zip", "file_name": "Game.zip"}

            first = _store_release_document(
                paths,
                rel,
                filename="汉化说明.txt",
                raw="第一版汉化说明".encode("utf-8"),
                mode="paste",
            )
            second = _store_release_document(
                paths,
                rel,
                filename="汉化说明.txt",
                raw="第二版汉化说明".encode("utf-8"),
                mode="paste",
            )
            self.assertEqual(first["name"], "汉化说明.txt")
            self.assertEqual(second["name"], "汉化说明_2.txt")
            docs_dir = paths.docs_dir / "sfc" / "Game.zip"
            self.assertTrue((docs_dir / "汉化说明.txt").is_file())
            self.assertTrue((docs_dir / "汉化说明_2.txt").is_file())
            collected = _collect_release_documents(paths, rel, store_kind="docs")
            self.assertEqual([doc["name"] for doc in collected], ["汉化说明.txt", "汉化说明_2.txt"])
            with self.assertRaises(ValueError):
                _store_release_document(
                    paths,
                    rel,
                    filename="说明.docx",
                    raw=b"x",
                    mode="upload",
                )

    def test_miximage_three_tier_hierarchy_and_full_platform_samples(self) -> None:
        from server.miximage import (
            DEFAULT_MIXIMAGE_LAYOUT,
            apply_miximage_config_patch,
            miximage_cache_signature,
            normalize_miximage_layout,
            resolve_miximage_recipe,
        )

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            (roms_root / "famicom").mkdir(parents=True)
            (roms_root / "ps2").mkdir(parents=True)
            httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                for gid, title in (("101", "FC One"), ("102", "FC Two")):
                    gd = ctx.paths.media_dir / "famicom" / gid
                    _make_png(gd / "screenshot_jp.png", (256, 240), (30, 80, 180, 255))
                    atomic_write_json(gd / "metadata.json", {
                        "id": gid,
                        "platform_id": "famicom",
                        "titles": {"zh": title},
                        "regions_available": ["jp"],
                        "media_inventory": [{"type": "screenshot", "region": "jp", "filename": "screenshot_jp.png", "downloaded": True}],
                    })

                ps2_dir = ctx.paths.media_dir / "ps2" / "22001"
                _make_png(ps2_dir / "screenshot_jp.png", (640, 480), (40, 140, 200, 255))
                _make_png(ps2_dir / "box3d_jp.png", (300, 420), (190, 60, 60, 255))
                atomic_write_json(ps2_dir / "metadata.json", {
                    "id": "22001",
                    "platform_id": "ps2",
                    "titles": {"zh": "PS2 Sample"},
                    "regions_available": ["jp"],
                    "default_region": "jp",
                    "media_inventory": [
                        {"type": "screenshot", "region": "jp", "filename": "screenshot_jp.png", "downloaded": True},
                        {"type": "box3d", "region": "jp", "filename": "box3d_jp.png", "downloaded": True},
                    ],
                })

                # 1) 全平台清单不应因 limit=1 被截断
                lim_res = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/miximages/samples?limit=1").read())
                self.assertTrue(lim_res["ok"])
                self.assertEqual(len(lim_res["items"]), 1)
                plat_ids = [p["id"] for p in lim_res["platforms"]]
                self.assertIn("famicom", plat_ids)
                self.assertIn("ps2", plat_ids)

                # 按平台过滤应能精确拿回 ps2 样本
                ps2_res = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/miximages/samples?platform=ps2&limit=50").read())
                self.assertEqual(len(ps2_res["items"]), 1)
                self.assertEqual(ps2_res["items"][0]["ss_game_id"], "22001")

                # 2) 全局 -> 平台 -> 游戏三级叠加与稀疏差异存储
                plat_lay = normalize_miximage_layout(DEFAULT_MIXIMAGE_LAYOUT)
                plat_lay["layers"]["box"]["x"] = 66
                apply_miximage_config_patch(ctx.paths, {"platform_layout_diffs": {"ps2": plat_lay}})
                sig_before = miximage_cache_signature(ctx.paths, "ps2", "22001", "jp")

                game_lay = normalize_miximage_layout(plat_lay)
                game_lay["layers"]["screenshot"]["x"] = 123
                pref_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/preferences",
                    data=json.dumps({
                        "platform_id": "ps2",
                        "ss_game_id": "22001",
                        "default_region": "jp",
                        "layer_regions": {},
                        "game_layout": game_lay,
                        "build": True,
                        "force": True,
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                pref_res = json.loads(urllib.request.urlopen(pref_req).read())
                self.assertTrue(pref_res["ok"])
                self.assertTrue(pref_res["has_game_layout"])
                self.assertTrue(pref_res["built"])
                # 仅应持久化差异字段 screenshot.x=123
                self.assertEqual(pref_res["game_layout"], {"layers": {"screenshot": {"x": 123}}})

                sig_after = miximage_cache_signature(ctx.paths, "ps2", "22001", "jp")
                self.assertNotEqual(sig_before, sig_after)

                recipe = resolve_miximage_recipe(ctx.paths, "ps2", "22001", "jp")
                self.assertEqual(recipe["layout"]["layers"]["box"]["x"], 66)
                self.assertEqual(recipe["layout"]["layers"]["screenshot"]["x"], 123)
                self.assertTrue(recipe["matched"]["applied_game_layout"])

                # preview 支持 active_game_layout=False 临时对比上一级（平台层）
                prev_parent_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/preview",
                    data=json.dumps({
                        "platform_id": "ps2",
                        "ss_game_id": "22001",
                        "region": "jp",
                        "active_game_layout": False,
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                prev_parent = json.loads(urllib.request.urlopen(prev_parent_req).read())
                self.assertEqual(prev_parent["layout"]["layers"]["box"]["x"], 66)
                self.assertNotEqual(prev_parent["layout"]["layers"]["screenshot"]["x"], 123)

                # game_layout=null 清除游戏级覆盖
                clear_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/preferences",
                    data=json.dumps({
                        "platform_id": "ps2",
                        "ss_game_id": "22001",
                        "default_region": "jp",
                        "layer_regions": {},
                        "game_layout": None,
                        "build": True,
                    }).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                clear_res = json.loads(urllib.request.urlopen(clear_req).read())
                self.assertTrue(clear_res["ok"])
                self.assertFalse(clear_res["has_game_layout"])
                self.assertIsNone(clear_res["game_layout"])
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_miximage_align_platform_region_presets_and_media_regions(self) -> None:
        from io import BytesIO
        from PIL import Image
        from server.miximage import (
            DEFAULT_MIXIMAGE_LAYOUT,
            apply_miximage_config_patch,
            normalize_miximage_layout,
            render_miximage_from_images_with_boxes,
            resolve_miximage_recipe,
        )

        # 1) 验证 align_x / align_y 与 region_x / region_y / region_w / region_h 盒模型数学
        lay = normalize_miximage_layout(DEFAULT_MIXIMAGE_LAYOUT)
        lay["layers"]["screenshot"]["visible"] = False
        lay["layers"]["support"]["visible"] = False
        lay["layers"]["wheel"]["visible"] = False
        lay["layers"]["box"] = {
            **lay["layers"]["box"],
            "visible": True,
            "anchor": "top-left",
            "x": 100,
            "y": 50,
            "max_w": 400,
            "max_h": 400,
            "align_x": "right",
            "align_y": "bottom",
            "shadow_alpha": 0,
            "border_width": 0,
        }
        wide_box = Image.new("RGBA", (200, 100), (220, 80, 60, 255))
        _, boxes = render_miximage_from_images_with_boxes({"box": wide_box}, lay)
        b_info = boxes["box"]
        self.assertEqual((b_info["region_x"], b_info["region_y"], b_info["region_w"], b_info["region_h"]), (100, 50, 400, 400))
        self.assertEqual((b_info["w"], b_info["h"]), (400, 200))
        # align_x=right (100 + 400 - 400 = 100), align_y=bottom (50 + 400 - 200 = 250)
        self.assertEqual((b_info["x"], b_info["y"]), (100, 250))

        tall_box = Image.new("RGBA", (100, 200), (60, 140, 220, 255))
        lay["layers"]["box"]["align_x"] = "left"
        lay["layers"]["box"]["align_y"] = "top"
        _, boxes_lt = render_miximage_from_images_with_boxes({"box": tall_box}, lay)
        self.assertEqual((boxes_lt["box"]["w"], boxes_lt["box"]["h"]), (200, 400))
        self.assertEqual((boxes_lt["box"]["x"], boxes_lt["box"]["y"]), (100, 50))

        lay["layers"]["box"]["align_x"] = "right"
        lay["layers"]["box"]["align_y"] = "middle"
        _, boxes_rm = render_miximage_from_images_with_boxes({"box": tall_box}, lay)
        self.assertEqual((boxes_rm["box"]["x"], boxes_rm["box"]["y"]), (300, 50))

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            fc_dir = roms_root / "famicom"
            fc_dir.mkdir(parents=True)
            (fc_dir / "Region Test (JP).nes").write_bytes(b"NES\x1a" + b"\x05" * 64)

            httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                gd = ctx.paths.media_dir / "famicom" / "33001"
                _make_png(gd / "screenshot_wor.png", (256, 240), (30, 120, 220, 255))
                _make_png(gd / "box3d_jp.png", (320, 220), (200, 60, 60, 255))
                _make_png(gd / "box3d_us.png", (240, 340), (60, 190, 90, 255))
                atomic_write_json(gd / "metadata.json", {
                    "id": "33001",
                    "platform_id": "famicom",
                    "titles": {"zh": "双区测试", "en": "Region Test", "jp": "Region Test"},
                    "regions_available": ["wor", "jp", "us"],
                    "default_region": "jp",
                    "media_inventory": [
                        {"type": "screenshot", "region": "wor", "filename": "screenshot_wor.png", "downloaded": True},
                        {"type": "box3d", "region": "jp", "filename": "box3d_jp.png", "downloaded": True},
                        {"type": "box3d", "region": "us", "filename": "box3d_us.png", "downloaded": True},
                    ],
                })
                scan_platform(ctx.paths, ctx.db, "famicom")
                work_row = ctx.db.list_works("famicom")[0]
                bind_req = urllib.request.Request(
                    f"{base_url}/api/v2/works/{urllib.parse.quote(work_row['work_key'])}/bind",
                    data=json.dumps({"ss_game_id": "33001"}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                bind_res = json.loads(urllib.request.urlopen(bind_req).read())
                self.assertTrue(bind_res["ok"])

                # 2) 配置 famicom、famicom:jp 与 famicom:us 三份差异，验证按 box 实际地区精确匹配
                fc_def = normalize_miximage_layout(DEFAULT_MIXIMAGE_LAYOUT)
                fc_def["layers"]["box"]["x"] = 20
                fc_jp = normalize_miximage_layout(DEFAULT_MIXIMAGE_LAYOUT)
                fc_jp["layers"]["box"]["x"] = 44
                fc_jp["layers"]["box"]["align_x"] = "center"
                fc_us = normalize_miximage_layout(DEFAULT_MIXIMAGE_LAYOUT)
                fc_us["layers"]["box"]["x"] = 88
                fc_us["layers"]["box"]["align_x"] = "right"
                apply_miximage_config_patch(ctx.paths, {
                    "platform_layout_diffs": {
                        "famicom": fc_def,
                        "famicom:jp": fc_jp,
                        "famicom:us": fc_us,
                    },
                    "saved_presets": {"FC_TEST_PRESET": fc_us},
                })

                rec_jp = resolve_miximage_recipe(ctx.paths, "famicom", "33001", "jp")
                self.assertEqual(rec_jp["matched"]["active_source_tier"], "platform_region")
                self.assertEqual(rec_jp["matched"]["box_region"], "jp")
                self.assertEqual(rec_jp["layout"]["layers"]["box"]["x"], 44)
                self.assertEqual(rec_jp["layout"]["layers"]["box"]["align_x"], "center")

                rec_us = resolve_miximage_recipe(ctx.paths, "famicom", "33001", "us")
                self.assertEqual(rec_us["matched"]["active_source_tier"], "platform_region")
                self.assertEqual(rec_us["matched"]["box_region"], "us")
                self.assertEqual(rec_us["layout"]["layers"]["box"]["x"], 88)
                self.assertEqual(rec_us["layout"]["layers"]["box"]["align_x"], "right")

                # 跨区层混搭：主区 jp 但盒装指定 us，应命中 famicom:us
                rec_mix = resolve_miximage_recipe(ctx.paths, "famicom", "33001", "jp", layer_regions={"box": "us"})
                self.assertEqual(rec_mix["matched"]["box_region"], "us")
                self.assertEqual(rec_mix["layout"]["layers"]["box"]["x"], 88)

                # 3) 验证 saved_presets 读取与删除
                cfg_get = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/miximages/layout").read())
                self.assertIn("FC_TEST_PRESET", cfg_get["config_v2"]["saved_presets"])
                del_req = urllib.request.Request(
                    f"{base_url}/api/v2/miximages/layout",
                    data=json.dumps({"config_patch": {"saved_presets": {"FC_TEST_PRESET": None}}}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                del_res = json.loads(urllib.request.urlopen(del_req).read())
                self.assertNotIn("FC_TEST_PRESET", del_res["config_v2"]["saved_presets"])

                # 4) 验证列表页 works 接口返回 media_regions 且按区域切换 miximage_us.webp 可按需懒渲染
                works_res = json.loads(urllib.request.urlopen(f"{base_url}/api/v2/platforms/famicom/works").read())
                # 列表区域标签只显示已下载媒体地区，wor/ss 不再作为地区展示
                self.assertEqual(works_res["works"][0]["media_regions"], ["jp", "us"])
                webp_bytes = urllib.request.urlopen(f"{base_url}/media/famicom/33001/miximage_us.webp").read()
                im = Image.open(BytesIO(webp_bytes))
                self.assertEqual(im.size, (960, 720))

                # 5) 若默认区 jp 曾保存 miximage_regions={"wheel": "jp"}，切换到非默认区 us 时 Logo 必须跟随切换到 wor/us
                _make_png(gd / "wheel_jp.png", (300, 120), (240, 60, 60, 255))
                _make_png(gd / "wheel_wor.png", (300, 120), (60, 200, 240, 255))
                meta_z = read_json(gd / "metadata.json", {}) or {}
                meta_z["default_region"] = "jp"
                meta_z["miximage_regions"] = {"wheel": "jp"}
                meta_z["media_inventory"].extend([
                    {"type": "wheel", "region": "jp", "filename": "wheel_jp.png", "downloaded": True},
                    {"type": "wheel", "region": "wor", "filename": "wheel_wor.png", "downloaded": True},
                ])
                atomic_write_json(gd / "metadata.json", meta_z)
                rec_def_jp = resolve_miximage_recipe(ctx.paths, "famicom", "33001", "jp")
                self.assertEqual(rec_def_jp["sources"]["wheel"]["filename"], "wheel_jp.png")
                rec_sw_us = resolve_miximage_recipe(ctx.paths, "famicom", "33001", "us")
                self.assertEqual(rec_sw_us["sources"]["wheel"]["filename"], "wheel_wor.png")
                self.assertEqual(rec_sw_us["layer_regions"], {})
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_miximage_platform_override_does_not_leak_rule_profile(self) -> None:
        from server.config import ServerPaths
        from server.fsutil import atomic_write_json
        from server.miximage import (
            DEFAULT_MIXIMAGE_LAYOUT,
            apply_miximage_config_patch,
            normalize_miximage_layout,
            resolve_miximage_recipe,
        )

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            roms_root.mkdir(parents=True)
            paths = ServerPaths(roms_root=roms_root, data_root=data_root)
            paths.ensure_data_dirs()

            # 竖屏双屏截图的 NDS 作品（会命中规则 vertical_tate_dual）
            gd = paths.media_dir / "nds" / "5795"
            _make_png(gd / "screenshot_wor.png", (256, 384), (40, 110, 210, 255))
            _make_png(gd / "box3d_jp.png", (554, 705), (210, 60, 60, 255))
            _make_png(gd / "support_us.png", (571, 600), (60, 180, 90, 255))
            atomic_write_json(gd / "metadata.json", {
                "id": "5795",
                "platform_id": "nds",
                "regions_available": ["wor", "jp", "us"],
                "media_inventory": [
                    {"type": "screenshot", "region": "wor", "filename": "screenshot_wor.png", "downloaded": True},
                    {"type": "box3d", "region": "jp", "filename": "box3d_jp.png", "downloaded": True},
                    {"type": "support", "region": "us", "filename": "support_us.png", "downloaded": True},
                ],
            })

            # 按 base_layout（screenshot.anchor='top-center', support.anchor='bottom-right'）保存 NDS 平台预设
            nds_full = normalize_miximage_layout(DEFAULT_MIXIMAGE_LAYOUT)
            nds_full["layers"]["screenshot"].update({"x": 133, "y": 59, "max_w": 589, "max_h": 556})
            nds_full["layers"]["box"].update({"x": 86, "y": 39})
            nds_full["layers"]["support"].update({"x": 265, "y": 31, "max_w": 370, "align_x": "left", "align_y": "top"})
            apply_miximage_config_patch(paths, {
                "enabled": True,
                "platform_layout_diffs": {"nds": nds_full},
            })

            rec = resolve_miximage_recipe(paths, "nds", "5795", "wor")
            self.assertIsNotNone(rec)
            self.assertEqual(rec["matched"]["active_source_tier"], "platform")
            # 必须严格还原基于 base_layout 保存的 anchor/align/max_w，而不是混入 vertical_tate_dual 的 middle-right/bottom-center
            self.assertEqual(rec["layout"]["layers"]["screenshot"]["anchor"], "top-center")
            self.assertEqual(rec["layout"]["layers"]["screenshot"]["align_x"], "center")
            self.assertEqual(rec["layout"]["layers"]["support"]["anchor"], "bottom-right")
            self.assertEqual(rec["layout"]["layers"]["box"]["max_w"], DEFAULT_MIXIMAGE_LAYOUT["layers"]["box"]["max_w"])

    def test_fill_quick_and_fill_full_scrape_modes(self) -> None:
        from server.app import QUICK_SCRAPE_MEDIA_TYPES, QUICK_SCRAPE_REGIONS, _resolve_scrape_mode_opts
        from server.config import ServerPaths, save_server_config
        from server.db import LibraryDB
        from server.scanner import save_bindings, scan_platform, scrape_all_platforms, scrape_platform_unbound

        # 1) 模式解析校验（含旧 fill 别名兼容）
        opt_legacy = _resolve_scrape_mode_opts("fill", allowed=("quick", "full", "fill_quick", "fill_full"), default="full")
        opt_fq = _resolve_scrape_mode_opts("fill_quick", allowed=("quick", "full", "fill_quick", "fill_full"), default="full")
        opt_ff = _resolve_scrape_mode_opts("fill_full", allowed=("quick", "full", "fill_quick", "fill_full"), default="full")
        self.assertEqual(opt_legacy["mode"], "fill_quick")
        self.assertTrue(opt_fq["include_bound"])
        self.assertEqual(opt_fq["media_types"], list(QUICK_SCRAPE_MEDIA_TYPES))
        self.assertEqual(opt_fq["target_regions"], list(QUICK_SCRAPE_REGIONS))
        self.assertTrue(opt_ff["include_bound"])
        self.assertIsNone(opt_ff["media_types"])
        self.assertIsNone(opt_ff["target_regions"])
        self.assertIsNone(opt_ff["region_priority"])

        # 2) 已绑定作品补全：fill_quick 仅请求快速媒体与区域，fill_full 使用全量配置且覆盖视频/全区
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            roms_root = tmp_path / "ROMs"
            data_root = tmp_path / "RetroGameLib"
            (roms_root / "famicom").mkdir(parents=True)
            (roms_root / "famicom" / "Test Game (Japan).nes").write_bytes(b"NES\x1a" + b"\x00" * 32)
            paths = ServerPaths(roms_root=roms_root, data_root=data_root)
            paths.ensure_data_dirs()
            save_server_config(paths, {"fetch_regions": ["wor", "jp", "us", "eu"]})
            db = LibraryDB(paths.db_file)

            gd = paths.media_dir / "famicom" / "9001"
            _make_png(gd / "screenshot_jp.png", (256, 240), (30, 80, 180, 255))
            atomic_write_json(gd / "metadata.json", {
                "id": "9001",
                "platform_id": "famicom",
                "titles": {"zh": "测试游戏", "en": "Test Game"},
                "regions_available": ["jp"],
                "media_inventory": [{"type": "screenshot", "region": "jp", "filename": "screenshot_jp.png", "downloaded": True}],
            })
            save_bindings(paths, {
                "by_rel_path": {"famicom/Test Game (Japan).nes": {"platform_id": "famicom", "ss_game_id": "9001", "bind_status": "bound"}},
                "by_sha1": {},
                "by_crc32": {},
            })
            scan_platform(paths, db, "famicom", enable_scrape=False)

            calls: List[Dict[str, Any]] = []

            class _SpySS:
                def is_configured(self) -> bool:
                    return True

                def download_missing_regions(self, pid, ss_id, target_regs, **kwargs) -> int:
                    calls.append({
                        "pid": pid,
                        "ss_id": ss_id,
                        "target_regs": list(target_regs),
                        "media_types": kwargs.get("media_types"),
                        "region_priority": kwargs.get("region_priority"),
                        "overwrite": kwargs.get("overwrite", False),
                    })
                    return 0

            spy = _SpySS()
            scrape_platform_unbound(
                paths,
                db,
                "famicom",
                ss_service=spy,
                media_types=opt_fq["media_types"],
                target_regions=opt_fq["target_regions"],
                region_priority=opt_fq["region_priority"],
                include_bound=True,
                refresh_index=False,
            )
            scrape_all_platforms(
                paths,
                db,
                mode="fill_full",
                ss_service=spy,
                media_types=opt_ff["media_types"],
                target_regions=opt_ff["target_regions"],
                region_priority=opt_ff["region_priority"],
            )
            self.assertEqual(len(calls), 2)
            self.assertEqual(calls[0]["media_types"], list(QUICK_SCRAPE_MEDIA_TYPES))
            self.assertEqual(calls[0]["region_priority"], list(QUICK_SCRAPE_REGIONS))
            self.assertIsNone(calls[1]["media_types"])
            self.assertIsNone(calls[1]["region_priority"])
            self.assertIn("eu", calls[1]["target_regs"])
            self.assertIn("wor", calls[1]["target_regs"])

    def test_account_system_devices_playtime_and_saves_are_scoped(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            roms_root = root / "ROMs"
            data_root = root / "RetroGameLib"
            (roms_root / "famicom").mkdir(parents=True)
            rom_bytes = b"ACCOUNT_SYSTEM_ROM"
            (roms_root / "famicom" / "Account Test [账户测试][EN].zip").write_bytes(
                _make_zip_bytes("account_test.nes", rom_bytes)
            )
            httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                scan_platform(ctx.paths, ctx.db, "famicom", enable_scrape=False)
                work = ctx.db.list_works("famicom")[0]
                wk = work["work_key"]
                rel = work["releases"][0]
                rel_path = rel["rel_path"]
                rom_crc = rel["crc32"]

                # 0) 旧单机模式：先产生一个全局存档与 600 秒游玩时间，稍后应整体归首个 owner。
                legacy_zip = _make_zip_bytes("legacy.srm", b"LEGACY_ACCOUNT_SAVE")
                status, legacy_up = _http_json(
                    f"{base_url}/api/v2/saves/upload",
                    "POST",
                    {
                        "platform_id": "famicom",
                        "work_key": wk,
                        "release_key": rel["id"],
                        "rom_rel_path": rel_path,
                        "rom_crc32": rom_crc,
                        "device_id": "old-pc",
                        "base_version": 0,
                        "play_seconds": 600,
                        "archive_base64": base64.b64encode(legacy_zip).decode("ascii"),
                    },
                )
                self.assertEqual(status, 200, legacy_up)
                self.assertEqual(legacy_up["save"]["version"], 1)

                # 1) 首次初始化允许从局域网或反向代理直接完成（不再限制必须本机）。
                owner_payload = {
                    "handle": "owner",
                    "password": "owner-pass-1",
                    "display_name": "馆主",
                }
                status, setup = _http_json(
                    f"{base_url}/api/v2/auth/setup-owner",
                    "POST",
                    owner_payload,
                    headers={"X-Forwarded-For": "203.0.113.9"},
                )
                self.assertEqual(status, 201, setup)
                owner_token = setup["access_token"]
                owner_id = setup["owner"]["id"]
                self.assertEqual(setup["owner"]["role"], "owner")
                self.assertEqual(setup["legacy_claimed"]["saves"], 1)
                self.assertGreaterEqual(setup["legacy_claimed"]["playtime_games"], 1)
                shared_device = setup["device"]
                self.assertIn("secret", shared_device)
                self.assertTrue(shared_device["secret"])

                # 再次初始化被拒绝。
                status, again = _http_json(f"{base_url}/api/v2/auth/setup-owner", "POST", owner_payload)
                self.assertEqual(status, 409, again)

                # 旧存档/旧时长已归属 owner，owner 的新存档 key 与原全局存档不同。
                q = urllib.parse.urlencode({"platform": "famicom", "rom_rel_path": rel_path, "rom_crc32": rom_crc})
                status, resolved = _http_json(f"{base_url}/api/v2/saves/resolve?{q}", token=owner_token)
                self.assertEqual(status, 200, resolved)
                self.assertIsNotNone(resolved["save"])
                self.assertEqual(resolved["save"]["account_id"], owner_id)
                self.assertEqual(resolved["save"]["meta"]["save_key"], resolved["save"]["save_key"])
                status, owner_detail = _http_json(
                    f"{base_url}/api/v2/works/{urllib.parse.quote(wk, safe='')}", token=owner_token
                )
                self.assertEqual(status, 200, owner_detail)
                self.assertEqual(owner_detail["work"]["play_seconds"], 600)
                self.assertTrue(owner_detail["work"]["has_save"])
                self.assertEqual(len(owner_detail["work"]["saves"]), 1)

                # 2) 管理员在服务端创建账户；随后成员可以登录。
                for handle, password in (("alice", "alice-pass-1"), ("bob", "bob-pass-1")):
                    status, created = _http_json(
                        f"{base_url}/api/v2/admin/accounts",
                        "POST",
                        {"handle": handle, "password": password, "display_name": handle.title()},
                        token=owner_token,
                    )
                    self.assertEqual(status, 201, created)
                alice_id = ctx.accounts.get_account_by_handle("alice")["id"]

                def login(handle: str, password: str, device: dict | None = None):
                    payload = {"handle": handle, "password": password}
                    if device:
                        payload["device"] = device
                    return _http_json(f"{base_url}/api/v2/auth/login", "POST", payload)

                shared_login_device = {
                    "id": shared_device["id"],
                    "secret": shared_device["secret"],
                    "name": "客厅 PC",
                    "platform": "windows",
                    "client_version": "test",
                }
                status, alice_login = login("alice", "alice-pass-1", shared_login_device)
                self.assertEqual(status, 200, alice_login)
                self.assertEqual(alice_login["device"]["id"], shared_device["id"])
                alice_token = alice_login["access_token"]

                # 同一设备的第二个档案由另一账户登录，不创建新设备。
                status, bob_login = login("bob", "bob-pass-1", shared_login_device)
                self.assertEqual(status, 200, bob_login)
                bob_token = bob_login["access_token"]
                self.assertEqual(bob_login["device"]["id"], shared_device["id"])

                # alice 的第二个设备。
                status, alice_phone = login(
                    "alice",
                    "alice-pass-1",
                    {"name": "Alice Phone", "platform": "android", "client_version": "test"},
                )
                self.assertEqual(status, 200, alice_phone)
                self.assertTrue(alice_phone["new_device"])
                self.assertNotEqual(alice_phone["device"]["id"], shared_device["id"])
                alice_phone_token = alice_phone["access_token"]

                # 账户模式启用后，未登录请求被拒绝。
                status, unauth = _http_json(f"{base_url}/api/v2/platforms")
                self.assertEqual(status, 401, unauth)

                # 3) 游玩时间：会话台账幂等累加、同账户同游戏租约互斥、按账户隔离。
                status, play_start = _http_json(
                    f"{base_url}/api/v2/plays/start",
                    "POST",
                    {"client_play_id": "play-a-1", "work_key": wk},
                    token=alice_token,
                )
                self.assertEqual(status, 200, play_start)
                status, play_done = _http_json(
                    f"{base_url}/api/v2/plays/finish",
                    "POST",
                    {"client_play_id": "play-a-1", "active_seconds": 60},
                    token=alice_token,
                )
                self.assertEqual(status, 200, play_done)
                self.assertTrue(play_done["updated"])
                # 重试不重复计时。
                status, play_retry = _http_json(
                    f"{base_url}/api/v2/plays/finish",
                    "POST",
                    {"client_play_id": "play-a-1", "active_seconds": 60},
                    token=alice_token,
                )
                self.assertEqual(status, 200, play_retry)
                self.assertFalse(play_retry["updated"])

                status, lease_start = _http_json(
                    f"{base_url}/api/v2/plays/start",
                    "POST",
                    {"client_play_id": "play-a-2", "work_key": wk},
                    token=alice_token,
                )
                self.assertEqual(status, 200, lease_start)
                status, lease_blocked = _http_json(
                    f"{base_url}/api/v2/plays/start",
                    "POST",
                    {"client_play_id": "play-a-other-device", "work_key": wk},
                    token=alice_phone_token,
                )
                self.assertEqual(status, 409, lease_blocked)
                self.assertEqual(lease_blocked["code"], "play_lease_conflict")
                status, lease_done = _http_json(
                    f"{base_url}/api/v2/plays/finish",
                    "POST",
                    {"client_play_id": "play-a-2", "active_seconds": 12},
                    token=alice_token,
                )
                self.assertEqual(status, 200, lease_done)

                status, stats_alice = _http_json(f"{base_url}/api/v2/me/play-stats", token=alice_token)
                self.assertEqual(status, 200, stats_alice)
                self.assertEqual(stats_alice["total_play_seconds"], 72)
                self.assertEqual(stats_alice["stats"][0]["play_seconds"], 72)
                status, stats_bob = _http_json(f"{base_url}/api/v2/me/play-stats", token=bob_token)
                self.assertEqual(status, 200, stats_bob)
                self.assertEqual(stats_bob["total_play_seconds"], 0)

                # 4) 存档按账户隔离；不能用另一个账户的 save_key 下载。
                alice_zip = _make_zip_bytes("alice.srm", b"ALICE_SAVE_V1")
                status, alice_up = _http_json(
                    f"{base_url}/api/v2/saves/upload",
                    "POST",
                    {
                        "platform_id": "famicom",
                        "work_key": wk,
                        "release_key": rel["id"],
                        "rom_rel_path": rel_path,
                        "rom_crc32": rom_crc,
                        "device_id": "spoofed-device",
                        "base_version": 0,
                        "play_seconds": 99999,
                        "archive_base64": base64.b64encode(alice_zip).decode("ascii"),
                    },
                    token=alice_token,
                )
                self.assertEqual(status, 200, alice_up)
                alice_save = alice_up["save"]
                self.assertEqual(alice_save["version"], 1)
                self.assertEqual(alice_save["account_id"], alice_id)
                self.assertEqual(alice_save["last_device_id"], shared_device["id"])
                self.assertNotEqual(alice_save["save_key"], legacy_up["save"]["save_key"])

                status, bob_resolve = _http_json(f"{base_url}/api/v2/saves/resolve?{q}", token=bob_token)
                self.assertEqual(status, 200, bob_resolve)
                self.assertIsNone(bob_resolve["save"])
                status, stolen = _http_json(
                    f"{base_url}/api/v2/saves/{urllib.parse.quote(alice_save['save_key'], safe='')}/download",
                    token=bob_token,
                )
                self.assertEqual(status, 404, stolen)

                bob_zip = _make_zip_bytes("bob.srm", b"BOB_SAVE_V1")
                status, bob_up = _http_json(
                    f"{base_url}/api/v2/saves/upload",
                    "POST",
                    {
                        "platform_id": "famicom",
                        "work_key": wk,
                        "release_key": rel["id"],
                        "rom_rel_path": rel_path,
                        "rom_crc32": rom_crc,
                        "base_version": 0,
                        "archive_base64": base64.b64encode(bob_zip).decode("ascii"),
                    },
                    token=bob_token,
                )
                self.assertEqual(status, 200, bob_up)
                self.assertEqual(bob_up["save"]["version"], 1)
                self.assertNotEqual(bob_up["save"]["save_key"], alice_save["save_key"])
                status, alice_conflict = _http_json(
                    f"{base_url}/api/v2/saves/upload",
                    "POST",
                    {
                        "platform_id": "famicom",
                        "work_key": wk,
                        "release_key": rel["id"],
                        "rom_rel_path": rel_path,
                        "rom_crc32": rom_crc,
                        "base_version": 0,
                        "archive_base64": base64.b64encode(alice_zip).decode("ascii"),
                    },
                    token=alice_token,
                )
                self.assertEqual(status, 409, alice_conflict)
                # 账户模式下客户端不能通过 force=true 绕过版本冲突。
                status, alice_force_conflict = _http_json(
                    f"{base_url}/api/v2/saves/upload",
                    "POST",
                    {
                        "platform_id": "famicom",
                        "work_key": wk,
                        "release_key": rel["id"],
                        "rom_rel_path": rel_path,
                        "rom_crc32": rom_crc,
                        "base_version": 0,
                        "force": True,
                        "archive_base64": base64.b64encode(alice_zip).decode("ascii"),
                    },
                    token=alice_token,
                )
                self.assertEqual(status, 409, alice_force_conflict)

                status, alice_detail = _http_json(
                    f"{base_url}/api/v2/works/{urllib.parse.quote(wk, safe='')}", token=alice_token
                )
                self.assertEqual(status, 200, alice_detail)
                self.assertEqual(alice_detail["work"]["play_seconds"], 72)
                self.assertEqual(alice_detail["work"]["save_count"], 1)
                status, bob_detail = _http_json(
                    f"{base_url}/api/v2/works/{urllib.parse.quote(wk, safe='')}", token=bob_token
                )
                self.assertEqual(status, 200, bob_detail)
                self.assertEqual(bob_detail["work"]["play_seconds"], 0)
                self.assertTrue(bob_detail["work"]["has_save"])
                status, alice_works = _http_json(
                    f"{base_url}/api/v2/platforms/famicom/works", token=alice_token
                )
                self.assertEqual(status, 200, alice_works)
                alice_work_row = next(w for w in alice_works["works"] if w["work_key"] == wk)
                self.assertEqual(alice_work_row["play_seconds"], 72)
                self.assertEqual(alice_work_row["save_count"], 1)
                status, bob_works = _http_json(
                    f"{base_url}/api/v2/platforms/famicom/works", token=bob_token
                )
                self.assertEqual(status, 200, bob_works)
                bob_work_row = next(w for w in bob_works["works"] if w["work_key"] == wk)
                self.assertEqual(bob_work_row["play_seconds"], 0)

                # refresh token 可换取新的访问会话，并保持原刷新会话有效。
                status, refreshed = _http_json(
                    f"{base_url}/api/v2/auth/refresh",
                    "POST",
                    {"refresh_token": alice_login["refresh_token"]},
                )
                self.assertEqual(status, 200, refreshed)
                self.assertTrue(refreshed["access_token"])
                status, refreshed_me = _http_json(f"{base_url}/api/v2/me", token=refreshed["access_token"])
                self.assertEqual(status, 200, refreshed_me)
                alice_token = refreshed["access_token"]

                # 5) 设备登记：同一设备挂多个账户；可按设备/会话撤销。
                status, admin_devices = _http_json(f"{base_url}/api/v2/admin/devices", token=owner_token)
                self.assertEqual(status, 200, admin_devices)
                shared_row = next(d for d in admin_devices["devices"] if d["id"] == shared_device["id"])
                self.assertTrue({"owner", "alice", "bob"}.issubset(set(shared_row["accounts"])))
                self.assertIn(alice_phone["device"]["id"], {d["id"] for d in admin_devices["devices"]})

                status, alice_devices = _http_json(f"{base_url}/api/v2/me/devices", token=alice_token)
                self.assertEqual(status, 200, alice_devices)
                self.assertEqual({d["id"] for d in alice_devices["devices"]}, {shared_device["id"], alice_phone["device"]["id"]})
                self.assertEqual(alice_devices["current_device_id"], shared_device["id"])

                status, renamed = _http_json(
                    f"{base_url}/api/v2/me/devices/{shared_device['id']}",
                    "PATCH",
                    {"name": "客厅主机"},
                    token=alice_token,
                )
                self.assertEqual(status, 200, renamed)
                self.assertEqual(renamed["device"]["name"], "客厅主机")
                status, alice_devices_renamed = _http_json(f"{base_url}/api/v2/me/devices", token=alice_token)
                self.assertIn("客厅主机", {d["name"] for d in alice_devices_renamed["devices"]})
                # 只能修改自己会话关联的设备。
                status, foreign_rename = _http_json(
                    f"{base_url}/api/v2/me/devices/{alice_phone['device']['id']}",
                    "PATCH",
                    {"name": "别人的设备"},
                    token=bob_token,
                )
                self.assertEqual(status, 404, foreign_rename)

                status, revoked_phone = _http_json(
                    f"{base_url}/api/v2/admin/devices/{alice_phone['device']['id']}", "DELETE", token=owner_token
                )
                self.assertEqual(status, 200, revoked_phone)
                status, phone_after = _http_json(f"{base_url}/api/v2/me", token=alice_phone_token)
                self.assertEqual(status, 401, phone_after)
                status, shared_after = _http_json(f"{base_url}/api/v2/me", token=alice_token)
                self.assertEqual(status, 200, shared_after)

                # 成员不能管理账户；管理员可重置成员密码并撤销旧会话。
                status, forbidden = _http_json(f"{base_url}/api/v2/admin/accounts", token=bob_token)
                self.assertEqual(status, 403, forbidden)
                status, reset = _http_json(
                    f"{base_url}/api/v2/admin/accounts/{alice_id}/password",
                    "POST",
                    {"password": "alice-new-pass"},
                    token=owner_token,
                )
                self.assertEqual(status, 200, reset)
                status, _ = login("alice", "alice-pass-1", shared_login_device)
                self.assertEqual(status, 401)
                status, new_login = login("alice", "alice-new-pass", shared_login_device)
                self.assertEqual(status, 200, new_login)
                status, old_session = _http_json(f"{base_url}/api/v2/me", token=alice_token)
                self.assertEqual(status, 401, old_session)
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_account_cookie_login_and_admin_page(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            roms_root = root / "ROMs"
            data_root = root / "RetroGameLib"
            roms_root.mkdir(parents=True)
            httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                with urllib.request.urlopen(f"{base_url}/account") as page:
                    html = page.read().decode("utf-8")
                self.assertIn("ACCOUNT CENTER", html)
                self.assertIn("accountRows", html)
                self.assertIn("/styles.css", html)
                self.assertNotIn("需要在本机初始化", html)

                status, auth_status = _http_json(
                    f"{base_url}/api/v2/auth/status",
                    headers={"X-Forwarded-For": "203.0.113.9"},
                )
                self.assertEqual(status, 200, auth_status)
                self.assertTrue(auth_status["setup_required"])
                self.assertTrue(auth_status["local_setup_allowed"])

                jar = http.cookiejar.CookieJar()
                opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

                def call(path: str, method: str = "GET", body: object | None = None):
                    data = json.dumps(body).encode("utf-8") if body is not None else None
                    req = urllib.request.Request(
                        f"{base_url}{path}",
                        data=data,
                        method=method,
                        headers={"Content-Type": "application/json"} if data is not None else {},
                    )
                    try:
                        with opener.open(req) as resp:
                            return resp.status, json.loads(resp.read() or b"{}")
                    except urllib.error.HTTPError as exc:
                        raw = exc.read()
                        return exc.code, json.loads(raw) if raw else {}

                status, setup = call(
                    "/api/v2/auth/setup-owner",
                    "POST",
                    {"handle": "owner", "password": "owner-pass-1", "display_name": "馆主"},
                )
                self.assertEqual(status, 201, setup)
                self.assertTrue(any(c.name == "rgl_access" for c in jar))
                status, who = call("/api/v2/auth/me")
                self.assertEqual(status, 200, who)
                self.assertEqual(who["account"]["handle"], "owner")
                status, accounts = call("/api/v2/admin/accounts")
                self.assertEqual(status, 200, accounts)
                self.assertEqual(accounts["accounts"][0]["handle"], "owner")

                # Cookie 会话撤销后回到未登录状态。
                status, _ = call("/api/v2/auth/logout", "POST", {})
                self.assertEqual(status, 200)
                status, after_logout = call("/api/v2/auth/me")
                self.assertEqual(status, 401, after_logout)

                # 用 cookie 重新登录后，服务端账户中心的请求可正常访问。
                status, login_res = call(
                    "/api/v2/auth/login",
                    "POST",
                    {"handle": "owner", "password": "owner-pass-1"},
                )
                self.assertEqual(status, 200, login_res)
                status, who_again = call("/api/v2/auth/me")
                self.assertEqual(status, 200, who_again)

                # 密码重置/会话撤销接口不泄露密码哈希。
                status, accounts = call("/api/v2/admin/accounts")
                self.assertNotIn("password_hash", json.dumps(accounts))
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_setup_wizard_preflight_and_auto_redirect_entry(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            roms_root = root / "ROMs"
            alt_roms = root / "AltROMs"
            data_root = root / "RetroGameLib"
            (roms_root / "famicom").mkdir(parents=True)
            (roms_root / "gba").mkdir(parents=True)
            (alt_roms / "psx").mkdir(parents=True)
            httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                # 1) 初始化前可免鉴权读取 preflight，预填当前项目默认路径与平台目录统计
                status, pf = _http_json(f"{base_url}/api/v2/setup/preflight")
                self.assertEqual(status, 200, pf)
                self.assertEqual(pf["paths"]["roms_root"], str(roms_root))
                self.assertEqual(pf["paths"]["data_root"], str(data_root))
                self.assertEqual(pf["paths"]["bios_dir"], str(data_root / "bios"))
                self.assertEqual(pf["paths"]["platform_dir_count"], 2)
                self.assertEqual(pf["paths"]["platform_dirs"], ["famicom", "gba"])

                # 2) 初始化入口页面与前端自动跳转守卫完整性校验
                with urllib.request.urlopen(f"{base_url}/account") as page:
                    acc_html = page.read().decode("utf-8")
                for marker in ("setupStep1", "setupStep2", "setupStep3", "setupRomsRoot", "setupDataRoot", "setupBiosDir"):
                    self.assertIn(marker, acc_html)
                with urllib.request.urlopen(f"{base_url}/app.js") as page:
                    pc_js = page.read().decode("utf-8")
                self.assertIn("ensureAuthOrRedirect", pc_js)
                with urllib.request.urlopen(f"{base_url}/m/mobile.js") as page:
                    mob_js = page.read().decode("utf-8")
                self.assertIn("ensureAuthOrRedirect", mob_js)

                # 3) 不存在的 roms_root 应被 setup-owner 拦截，传入有效路径可同步写入 _server/.env
                status, bad_setup = _http_json(
                    f"{base_url}/api/v2/auth/setup-owner",
                    "POST",
                    {"handle": "owner", "password": "owner-pass-1", "roms_root": str(root / "MissingROMs")},
                )
                self.assertEqual(status, 400, bad_setup)
                self.assertEqual(bad_setup["code"], "invalid_roms_root")

                status, ok_setup = _http_json(
                    f"{base_url}/api/v2/auth/setup-owner",
                    "POST",
                    {"handle": "owner", "password": "owner-pass-1", "roms_root": str(alt_roms)},
                )
                self.assertEqual(status, 201, ok_setup)
                self.assertEqual(ctx.paths.roms_root, alt_roms)
                self.assertIn(str(alt_roms), ctx.paths.env_file.read_text(encoding="utf-8"))

                # 4) 初始化完成后未登录请求 preflight 需拦截为 401，登录后恢复访问
                status, unauth_pf = _http_json(f"{base_url}/api/v2/setup/preflight")
                self.assertEqual(status, 401, unauth_pf)
                status, auth_pf = _http_json(f"{base_url}/api/v2/setup/preflight", token=ok_setup["access_token"])
                self.assertEqual(status, 200, auth_pf)
                self.assertEqual(auth_pf["paths"]["platform_dirs"], ["psx"])
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_gzip_and_image_thumbnail_resize(self) -> None:
        import gzip as _gzip

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            roms_root = root / "ROMs"
            data_root = root / "RetroGameLib"
            (roms_root / "famicom").mkdir(parents=True)
            _make_png(data_root / "media" / "famicom" / "1001" / "box2dfront_wor.png", (1200, 1600), (220, 40, 60, 255))

            httpd, ctx = create_server("127.0.0.1", 0, roms_root=roms_root, data_root=data_root)
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                # 1) health 暴露 capabilities 且支持 gzip 响应压缩
                req = urllib.request.Request(
                    f"{base_url}/api/v2/health",
                    headers={"Accept-Encoding": "gzip"},
                )
                with urllib.request.urlopen(req) as resp:
                    self.assertEqual(resp.headers.get("Content-Encoding"), "gzip")
                    health = json.loads(_gzip.decompress(resp.read()).decode("utf-8"))
                self.assertTrue(health["capabilities"]["image_resize"])
                self.assertTrue(health["capabilities"]["gzip"])

                # 2) 原图与 ?w=360&q=78&fmt=webp 动态缩略图对比
                with urllib.request.urlopen(f"{base_url}/media/famicom/1001/box2dfront_wor.png") as orig_resp:
                    orig_bytes = orig_resp.read()
                with Image.open(io.BytesIO(orig_bytes)) as orig_im:
                    self.assertEqual(orig_im.size, (1200, 1600))

                with urllib.request.urlopen(
                    f"{base_url}/media/famicom/1001/box2dfront_wor.png?w=360&q=78&fmt=webp"
                ) as thumb_resp:
                    self.assertEqual(thumb_resp.headers.get("Content-Type"), "image/webp")
                    thumb_bytes = thumb_resp.read()
                with Image.open(io.BytesIO(thumb_bytes)) as thumb_im:
                    self.assertEqual(thumb_im.size, (360, 480))
                self.assertLess(len(thumb_bytes), len(orig_bytes))
                self.assertTrue(any(ctx.paths.thumb_cache_dir.rglob("*.webp")))
            finally:
                httpd.shutdown()
                httpd.server_close()


if __name__ == "__main__":
    unittest.main()
