package com.dockpilot.app.bridge

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.system.Os
import android.util.Log
import androidx.documentfile.provider.DocumentFile
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import javax.crypto.Cipher
import javax.crypto.CipherOutputStream
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// ---------------------------------------------------------------------------
// DockPilot 本机桥接插件：Keystore 主密钥包装 / SAF 目录树 / 前台服务 / 分享。
// Rust 侧经 register_android_plugin 注册（P1-1），前端走 src/lib/android.ts。
// ---------------------------------------------------------------------------

@InvokeArg
class WrapKeyArgs {
    /** base64 编码的 32 字节主密钥（明文仅进内存，落盘为密文） */
    lateinit var key: String
}

@InvokeArg
class UnwrapKeyArgs {
    /** base64 编码的包装密文（secrets.key 文件内容） */
    lateinit var wrapped: String
}

@InvokeArg
class TreeUriArgs {
    lateinit var treeUri: String
}

@InvokeArg
class CopyTreeArgs {
    /** SAF 树 URI（ACTION_OPEN_DOCUMENT_TREE 返回值） */
    lateinit var treeUri: String
    /** 应用缓存目录内的相对路径（cacheDir 下） */
    lateinit var cacheRelPath: String
}

@InvokeArg
class PushTreeArgs {
    lateinit var treeUri: String
    /** cacheDir 下的相对路径（该目录整体复制到树） */
    lateinit var cacheRelPath: String
}

@InvokeArg
class DeleteTreeArgs {
    lateinit var treeUri: String
    /** 树内相对路径（删除该子树；空 = 清空整个树） */
    var relativePath: String = ""
}

@InvokeArg
class ShareFileArgs {
    /** 应用内部文件绝对路径（cacheDir/filesDir 下） */
    lateinit var path: String
    var mime: String = "application/octet-stream"
    var title: String = ""
}

@InvokeArg
class ShareTextArgs {
    lateinit var text: String
    var title: String = ""
}

@InvokeArg
class StartServiceArgs {
    /** 常驻通知显示的连接名 */
    var connectionName: String = ""
}

@InvokeArg
class UpdateServiceArgs {
    var connectionName: String = ""
}

@TauriPlugin(
    permissions = [
        Permission(strings = ["android.permission.POST_NOTIFICATIONS"], alias = "notifications")
    ]
)
class BridgePlugin(private val activity: Activity) : Plugin(activity) {
    companion object {
        const val TAG = "DockPilotBridge"
        const val KEYSTORE_PROVIDER = "AndroidKeyStore"
        const val KEY_ALIAS = "dockpilot_master_wrap"
        const val WRAP_CIPHER = "AES/GCM/NoPadding"
        const val GCM_IV_BYTES = 12
        const val GCM_TAG_BITS = 128
        const val MONITOR_CHANNEL_ID = "dockpilot_monitor"
        const val ALERT_CHANNEL_ID = "dockpilot_alerts"
        const val MONITOR_NOTIFICATION_ID = 20001
    }

    // -----------------------------------------------------------------
    // Keystore：AES-256-GCM 密钥持有于 AndroidKeyStore（不可导出），
    // 用于包装/解包 secret_store 的随机主密钥（secrets.key 落密文）
    // -----------------------------------------------------------------

    private fun getOrCreateWrapKey(): SecretKey {
        val ks = java.security.KeyStore.getInstance(KEYSTORE_PROVIDER)
        ks.load(null)
        (ks.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance("AES", KEYSTORE_PROVIDER)
        gen.init(
            android.security.keystore.KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                android.security.keystore.KeyProperties.PURPOSE_ENCRYPT
                    or android.security.keystore.KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(android.security.keystore.KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(android.security.keystore.KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    @Command
    fun ping(invoke: Invoke) {
        // 前端桥接可用性探测（isBridgeAvailable）
        val res = JSObject()
        res.put("pong", true)
        invoke.resolve(res)
    }

    @Command
    fun keystoreTest(invoke: Invoke) {
        // Keystore 可用性自检：生成/读取密钥并做一次加解密往返
        try {
            val key = getOrCreateWrapKey()
            val c = Cipher.getInstance(WRAP_CIPHER)
            c.init(Cipher.ENCRYPT_MODE, key)
            val iv = c.iv
            val ct = c.doFinal(byteArrayOf(1, 2, 3))
            val d = Cipher.getInstance(WRAP_CIPHER)
            d.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
            val pt = d.doFinal(ct)
            val res = JSObject()
            res.put("ok", pt.contentEquals(byteArrayOf(1, 2, 3)))
            invoke.resolve(res)
        } catch (e: Exception) {
            invoke.reject("keystore test failed: ${e.message}")
        }
    }

    @Command
    fun wrapMasterKey(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(WrapKeyArgs::class.java)
            val raw = android.util.Base64.decode(args.key, android.util.Base64.NO_WRAP)
            if (raw.size != 32) {
                invoke.reject("master key must be 32 bytes")
                return
            }
            val key = getOrCreateWrapKey()
            val cipher = Cipher.getInstance(WRAP_CIPHER)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            val iv = cipher.iv
            val ct = cipher.doFinal(raw)
            // 输出格式：base64(iv ‖ ciphertext)
            val out = ByteArray(iv.size + ct.size)
            iv.copyInto(out)
            ct.copyInto(out, iv.size)
            val res = JSObject()
            res.put("wrapped", android.util.Base64.encodeToString(out, android.util.Base64.NO_WRAP))
            invoke.resolve(res)
        } catch (e: Exception) {
            invoke.reject("wrapMasterKey failed: ${e.message}")
        }
    }

    @Command
    fun unwrapMasterKey(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(UnwrapKeyArgs::class.java)
            val blob = android.util.Base64.decode(args.wrapped, android.util.Base64.NO_WRAP)
            if (blob.size <= GCM_IV_BYTES) {
                invoke.reject("wrapped key too short")
                return
            }
            val iv = blob.copyOfRange(0, GCM_IV_BYTES)
            val ct = blob.copyOfRange(GCM_IV_BYTES, blob.size)
            val key = getOrCreateWrapKey()
            val cipher = Cipher.getInstance(WRAP_CIPHER)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
            val pt = cipher.doFinal(ct)
            val res = JSObject()
            res.put("key", android.util.Base64.encodeToString(pt, android.util.Base64.NO_WRAP))
            invoke.resolve(res)
        } catch (e: Exception) {
            invoke.reject("unwrapMasterKey failed: ${e.message}")
        }
    }

    // -----------------------------------------------------------------
    // SAF：目录树 ↔ 应用缓存目录的双向复制与删除
    // （大文件/目录暂存缓存后由 Rust 侧复用现有 fs 逻辑）
    // -----------------------------------------------------------------

    private fun treeDoc(uriStr: String): DocumentFile? {
        val uri = Uri.parse(uriStr)
        return if (uri.scheme == "content") {
            DocumentFile.fromTreeUri(activity, uri)
        } else null
    }

    private fun cacheTarget(rel: String): File {
        val f = File(activity.cacheDir, rel)
        if (!f.canonicalPath.startsWith(activity.cacheDir.canonicalPath + File.separator)) {
            throw IOException("cache path escapes cacheDir: $rel")
        }
        return f
    }

    private fun copyDocToFile(doc: DocumentFile, out: File) {
        activity.contentResolver.openInputStream(doc.uri)?.use { i ->
            out.parentFile?.mkdirs()
            FileOutputStream(out).use { o -> i.copyTo(o) }
        } ?: throw IOException("cannot open ${doc.uri}")
    }

    private fun copyDocTree(doc: DocumentFile, outDir: File, errors: StringBuilder) {
        outDir.mkdirs()
        for (child in doc.listFiles()) {
            if (child.isDirectory) {
                copyDocTree(child, File(outDir, child.name ?: "_"), errors)
            } else {
                try {
                    copyDocToFile(child, File(outDir, child.name ?: "_"))
                } catch (e: Exception) {
                    errors.appendLine("${child.name}: ${e.message}")
                }
            }
        }
    }

    @Command
    fun persistTreeUri(invoke: Invoke) {
        // 目录树 URI 由前端经 plugin-dialog 的 open({directory:true}) 获得后传入；
        // 持久化系统授予的读写权限（跨进程重启仍可访问该目录）
        try {
            val args = invoke.parseArgs(TreeUriArgs::class.java)
            val uri = Uri.parse(args.treeUri)
            activity.contentResolver.takePersistableUriPermission(
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            )
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("persistTreeUri failed: ${e.message}")
        }
    }

    @Command
    fun copyTreeToCache(invoke: Invoke) {
        val errors = StringBuilder()
        try {
            val args = invoke.parseArgs(CopyTreeArgs::class.java)
            val doc = treeDoc(args.treeUri) ?: throw IOException("invalid tree uri")
            val target = cacheTarget(args.cacheRelPath)
            copyDocTree(doc, target, errors)
            val res = JSObject()
            res.put("target", target.absolutePath)
            res.put("errors", errors.toString())
            invoke.resolve(res)
        } catch (e: Exception) {
            invoke.reject("copyTreeToCache failed: ${e.message}${if (errors.isNotEmpty()) "; $errors" else ""}")
        }
    }

    @Command
    fun copyCacheDirToTree(invoke: Invoke) {
        val errors = StringBuilder()
        try {
            val args = invoke.parseArgs(PushTreeArgs::class.java)
            val doc = treeDoc(args.treeUri) ?: throw IOException("invalid tree uri")
            val src = cacheTarget(args.cacheRelPath)
            if (!src.isDirectory) throw IOException("cache dir missing: ${src.absolutePath}")
            copyFileTreeToDoc(src, doc, errors)
            val res = JSObject()
            res.put("errors", errors.toString())
            invoke.resolve(res)
        } catch (e: Exception) {
            invoke.reject("copyCacheDirToTree failed: ${e.message}${if (errors.isNotEmpty()) "; $errors" else ""}")
        }
    }

    private fun copyFileTreeToDoc(srcDir: File, doc: DocumentFile, errors: StringBuilder) {
        for (f in srcDir.listFiles() ?: emptyArray()) {
            if (f.isDirectory) {
                val sub = doc.createDirectory(f.name)
                if (sub == null) {
                    errors.appendLine("mkdir ${f.name} failed")
                } else {
                    copyFileTreeToDoc(f, sub, errors)
                }
            } else {
                try {
                    val mime = activity.contentResolver.getType(
                        androidx.core.content.FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", f)
                    ) ?: "application/octet-stream"
                    val existing = doc.findFile(f.name)
                    if (existing != null) existing.delete()
                    doc.createFile(mime, f.name)
                        ?: throw IOException("createFile ${f.name} failed")
                    val target = doc.findFile(f.name) ?: throw IOException("findFile ${f.name} failed")
                    activity.contentResolver.openOutputStream(target.uri)?.use { o ->
                        f.inputStream().use { i -> i.copyTo(o) }
                    } ?: throw IOException("openOutputStream ${f.name} failed")
                } catch (e: Exception) {
                    errors.appendLine("${f.name}: ${e.message}")
                }
            }
        }
    }

    @Command
    fun deleteTree(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(DeleteTreeArgs::class.java)
            val doc = treeDoc(args.treeUri) ?: throw IOException("invalid tree uri")
            var removed = 0
            if (args.relativePath.isEmpty()) {
                for (child in doc.listFiles()) {
                    if (child.delete()) removed++
                }
            } else {
                var cur: DocumentFile? = doc
                for (seg in args.relativePath.split('/').filter { it.isNotEmpty() }) {
                    cur = cur?.findFile(seg)
                    if (cur == null) break
                }
                if (cur != null && cur !== doc && cur.delete()) removed++
            }
            val res = JSObject()
            res.put("removed", removed)
            invoke.resolve(res)
        } catch (e: Exception) {
            invoke.reject("deleteTree failed: ${e.message}")
        }
    }

    // -----------------------------------------------------------------
    // 前台服务：后台持续监控的常驻通知（P1-6 实现 Service 本体）
    // -----------------------------------------------------------------

    @Command
    fun startMonitoringService(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(StartServiceArgs::class.java)
            val intent = Intent(activity, MonitorService::class.java)
            intent.putExtra("connectionName", args.connectionName)
            androidx.core.content.ContextCompat.startForegroundService(activity, intent)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("startMonitoringService failed: ${e.message}")
        }
    }

    @Command
    fun updateMonitoringService(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(UpdateServiceArgs::class.java)
            val intent = Intent(activity, MonitorService::class.java)
            intent.putExtra("connectionName", args.connectionName)
            intent.putExtra("updateOnly", true)
            activity.startService(intent)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("updateMonitoringService failed: ${e.message}")
        }
    }

    @Command
    fun stopMonitoringService(invoke: Invoke) {
        try {
            activity.stopService(Intent(activity, MonitorService::class.java))
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("stopMonitoringService failed: ${e.message}")
        }
    }

    // -----------------------------------------------------------------
    // 分享：FileProvider 导出内容到外部应用（替代桌面的 openPath）
    // -----------------------------------------------------------------

    @Command
    fun shareFile(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(ShareFileArgs::class.java)
            val f = File(args.path)
            if (!f.exists()) {
                invoke.reject("file not found: ${args.path}")
                return
            }
            val uri = androidx.core.content.FileProvider.getUriForFile(
                activity, "${activity.packageName}.fileprovider", f
            )
            val send = Intent(Intent.ACTION_SEND)
            send.type = args.mime
            send.putExtra(Intent.EXTRA_STREAM, uri)
            send.putExtra(Intent.EXTRA_TITLE, args.title)
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            activity.startActivity(Intent.createChooser(send, args.title.ifEmpty { "分享文件" }))
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("shareFile failed: ${e.message}")
        }
    }

    @Command
    fun shareText(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(ShareTextArgs::class.java)
            val send = Intent(Intent.ACTION_SEND)
            send.type = "text/plain"
            send.putExtra(Intent.EXTRA_TEXT, args.text)
            send.putExtra(Intent.EXTRA_TITLE, args.title)
            activity.startActivity(Intent.createChooser(send, args.title.ifEmpty { "分享" }))
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("shareText failed: ${e.message}")
        }
    }
}
