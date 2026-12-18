package com.retrogamelib.vitrine

import android.net.Uri
import android.os.Environment
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Scans standard Android handheld ROM directories (/sdcard/ROMs, /sdcard/Roms, etc.)
 * and local ES-DE / media folders so VITRINE works completely offline on Retroid Pocket Duo.
 */
object LocalRomScanner {

    private data class PlatformMeta(
        val id: String,
        val name: String,
        val short: String,
        val year: Int,
        val manufacturer: String,
        val accent: String,
        val defaultModel: String
    )

    private val PLATFORM_DEFS = listOf(
        PlatformMeta("famicom", "Family Computer", "FC", 1983, "Nintendo", "#E04F44", "vc"),
        PlatformMeta("sfc", "Super Famicom", "SFC", 1990, "Nintendo", "#F59E0B", "box"),
        PlatformMeta("gb", "Game Boy", "GB", 1989, "Nintendo", "#84CC16", "vc"),
        PlatformMeta("gbc", "Game Boy Color", "GBC", 1998, "Nintendo", "#A855F7", "vc"),
        PlatformMeta("gba", "Game Boy Advance", "GBA", 2001, "Nintendo", "#6366F1", "vc"),
        PlatformMeta("nds", "Nintendo DS", "NDS", 2004, "Nintendo", "#38BDF8", "vc"),
        PlatformMeta("3ds", "Nintendo 3DS", "3DS", 2011, "Nintendo", "#EC4899", "vc"),
        PlatformMeta("n64", "Nintendo 64", "N64", 1996, "Nintendo", "#10B981", "cart"),
        PlatformMeta("megadrive", "Mega Drive", "MD", 1988, "SEGA", "#3B82F6", "cart"),
        PlatformMeta("psx", "PlayStation", "PS1", 1994, "Sony", "#38BDF8", "box"),
        PlatformMeta("ps2", "PlayStation 2", "PS2", 2000, "Sony", "#2563EB", "box"),
        PlatformMeta("psp", "PlayStation Portable", "PSP", 2004, "Sony", "#F43F5E", "vc"),
        PlatformMeta("arcade", "Arcade / MAME", "ARC", 1985, "Arcade", "#F97316", "vc")
    )

    private val FOLDER_ALIASES = mapOf(
        "fc" to "famicom", "nes" to "famicom", "famicom" to "famicom",
        "sfc" to "sfc", "snes" to "sfc",
        "gb" to "gb", "gbc" to "gbc", "gba" to "gba",
        "nds" to "nds", "n3ds" to "3ds", "3ds" to "3ds",
        "n64" to "n64",
        "md" to "megadrive", "megadrive" to "megadrive", "genesis" to "megadrive",
        "psx" to "psx", "ps1" to "psx", "ps" to "psx",
        "ps2" to "ps2", "psp" to "psp",
        "arcade" to "arcade", "mame" to "arcade", "fba" to "arcade", "fbneo" to "arcade", "cps1" to "arcade", "cps2" to "arcade"
    )

    private val ROM_EXTENSIONS = setOf(
        "nes", "fds", "sfc", "smc", "gb", "gbc", "gba",
        "nds", "3ds", "cia", "cci", "z64", "n64", "v64",
        "md", "bin", "gen", "chd", "iso", "cso", "pbp", "cue", "zip", "7z"
    )

    fun scan(): String {
        val extRoot = Environment.getExternalStorageDirectory()
        val candidateRoots = listOf("ROMs", "Roms", "roms", "Games", "RetroArch/roms")
            .map { File(extRoot, it) }
            .filter { it.isDirectory }

        val esdeMediaRoot = File(extRoot, "ES-DE/downloaded_media")
        val vitrineRoot = File(extRoot, "VITRINE")

        val gamesArr = JSONArray()
        val platCounts = mutableMapOf<String, Int>()
        val seenIds = mutableSetOf<String>()

        for (root in candidateRoots) {
            val subDirs = root.listFiles()?.filter { it.isDirectory } ?: continue
            for (sysDir in subDirs) {
                val rawName = sysDir.name.lowercase()
                val platId = FOLDER_ALIASES[rawName] ?: continue
                val meta = PLATFORM_DEFS.firstOrNull { it.id == platId } ?: continue

                val files = sysDir.listFiles()?.filter {
                    it.isFile && ROM_EXTENSIONS.contains(it.extension.lowercase())
                }?.sortedBy { it.name.lowercase() } ?: continue

                for (rom in files) {
                    val baseName = rom.nameWithoutExtension
                    val cleanTitle = baseName
                        .replace(Regex("\\s*\\[[^\\]]*]"), "")
                        .replace(Regex("\\s*\\([^)]*\\)"), "")
                        .trim()
                        .ifEmpty { baseName }

                    val gid = "and-${platId}-${cleanTitle.lowercase().replace(Regex("[^a-z0-9\\u4e00-\\u9fa5]+"), "-").trim('-')}".take(64)
                    if (!seenIds.add(gid)) continue

                    platCounts[platId] = (platCounts[platId] ?: 0) + 1

                    val mediaObj = JSONObject()
                    findMediaUrl(rawName, platId, baseName, sysDir, esdeMediaRoot, vitrineRoot, "covers")?.let {
                        mediaObj.put("cover", it)
                    }
                    findMediaUrl(rawName, platId, baseName, sysDir, esdeMediaRoot, vitrineRoot, "fanart")?.let {
                        mediaObj.put("fanart", it)
                    }
                    findMediaUrl(rawName, platId, baseName, sysDir, esdeMediaRoot, vitrineRoot, "screenshots")?.let {
                        mediaObj.put("screenshot", it)
                    }
                    findManualUrl(rawName, platId, baseName, sysDir, esdeMediaRoot, vitrineRoot)?.let {
                        mediaObj.put("manual", it)
                    }

                    val releaseObj = JSONObject().apply {
                        put("id", "$gid-rel-0")
                        put("label", rom.name)
                        put("region", detectRegion(baseName))
                        put("filename", rom.name)
                        put("relPath", "${sysDir.name}/${rom.name}")
                        put("absPath", rom.absolutePath)
                        put("libraryId", "android-local")
                        put("libraryKind", "local")
                        put("libraryName", "本机存储 (${root.name})")
                        put("sizeBytes", rom.length())
                        put("isLocal", true)
                    }

                    val gameObj = JSONObject().apply {
                        put("id", gid)
                        put("platformId", meta.id)
                        put("platformName", meta.name)
                        put("platformShort", meta.short)
                        put("accent", meta.accent)
                        put("title", cleanTitle)
                        put("titleEn", cleanTitle)
                        put("developer", meta.manufacturer)
                        put("publisher", meta.manufacturer)
                        put("releaseDate", meta.year.toString())
                        put("genre", "本机游戏")
                        put("players", "1-2 人")
                        put("synopsis", "从本机存储扫描 (${rom.absolutePath})")
                        put("media", mediaObj)
                        put("releases", JSONArray().put(releaseObj))
                        put("hasLocal", true)
                        put("hasNas", false)
                        put("syncState", "local_only")
                        put("scraped", mediaObj.length() > 0)
                        put("sizeBytes", rom.length())
                    }
                    gamesArr.put(gameObj)
                }
            }
        }

        val platsArr = JSONArray()
        for (meta in PLATFORM_DEFS) {
            val cnt = platCounts[meta.id] ?: 0
            if (cnt > 0) {
                platsArr.put(JSONObject().apply {
                    put("id", meta.id)
                    put("name", meta.name)
                    put("short", meta.short)
                    put("year", meta.year)
                    put("manufacturer", meta.manufacturer)
                    put("accent", meta.accent)
                    put("defaultModel", meta.defaultModel)
                    put("count", cnt)
                    put("localCount", cnt)
                    put("nasCount", 0)
                })
            }
        }

        return JSONObject().apply {
            put("games", gamesArr)
            put("platforms", platsArr)
            put("romRoots", JSONArray(candidateRoots.map { it.absolutePath }))
        }.toString()
    }

    private fun findMediaUrl(
        rawSys: String,
        platId: String,
        baseName: String,
        sysDir: File,
        esdeRoot: File,
        vitrineRoot: File,
        kind: String
    ): String? {
        val exts = listOf("png", "jpg", "jpeg", "webp")
        val subDirs = listOf(
            File(sysDir, "media/$kind"),
            File(sysDir, "images"),
            File(esdeRoot, "$rawSys/$kind"),
            File(esdeRoot, "$platId/$kind"),
            File(vitrineRoot, "media/$platId/$kind")
        )
        for (dir in subDirs) {
            if (!dir.isDirectory) continue
            for (ext in exts) {
                val f = File(dir, "$baseName.$ext")
                if (f.isFile) {
                    return "https://${VitrineAssetHandler.VIRTUAL_HOST}/android-file?path=${Uri.encode(f.absolutePath)}"
                }
            }
        }
        return null
    }

    private fun findManualUrl(
        rawSys: String,
        platId: String,
        baseName: String,
        sysDir: File,
        esdeRoot: File,
        vitrineRoot: File
    ): String? {
        val dirs = listOf(
            File(sysDir, "media/manuals"),
            File(esdeRoot, "$rawSys/manuals"),
            File(vitrineRoot, "media/$platId/manuals")
        )
        for (dir in dirs) {
            val f = File(dir, "$baseName.pdf")
            if (f.isFile) {
                return "https://${VitrineAssetHandler.VIRTUAL_HOST}/android-file?path=${Uri.encode(f.absolutePath)}"
            }
        }
        return null
    }

    private fun detectRegion(name: String): String {
        val u = name.uppercase()
        return when {
            u.contains("[CHS]") || u.contains("[CN]") || u.contains("中文") -> "CHS"
            u.contains("[JP]") || u.contains("(JAPAN)") -> "JP"
            u.contains("[US]") || u.contains("(USA)") -> "US"
            u.contains("[EU]") || u.contains("(EUROPE)") -> "EU"
            else -> "WOR"
        }
    }
}
