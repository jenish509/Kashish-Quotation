package com.kashish.quotation

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.Settings
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.JsResult
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.FileProvider
import com.kashish.quotation.ui.theme.ShopKhataLedgerTheme
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : ComponentActivity() {
  companion object {
    private const val PREFS_NAME = "kashish_quotation_prefs"
    private const val KEY_SERVER_URL = "server_url_v2"
    private const val DEFAULT_SERVER_URL = "https://kashish-quotation.onrender.com/"
    private const val BUNDLED_APP_URL = "https://appassets.androidplatform.net/assets/index.html"
    private const val A5_WIDTH_PT = 420
    private const val A5_HEIGHT_PT = 595
  }

  private var webViewRef: WebView? = null
  private val updateCheckInProgress = AtomicBoolean(false)
  private val apkDownloadInProgress = AtomicBoolean(false)
  @Volatile private var lastUpdateCheckMs = 0L
  @Volatile private var webUpdateReady = false
  @Volatile private var pendingWebVersion = ""
  @Volatile private var availableApkUpdate: JSONObject? = null
  @Volatile private var apkDownloading = false
  @Volatile private var apkDownloadProgress = 0
  @Volatile private var apkErrorMessage = ""
  @Volatile private var pendingInstallApkFile: File? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    clearStaleWebOtaIfNeeded()
    enableEdgeToEdge()

    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          val wv = webViewRef
          if (wv != null) {
            wv.evaluateJavascript("window.__handleHardwareBack ? window.__handleHardwareBack() : false") { result ->
              if (result != "true") {
                if (wv.canGoBack()) {
                  wv.goBack()
                } else {
                  isEnabled = false
                  onBackPressedDispatcher.onBackPressed()
                }
              }
            }
          } else {
            isEnabled = false
            onBackPressedDispatcher.onBackPressed()
          }
        }
      }
    )

    setContent {
      ShopKhataLedgerTheme {
        QuotationWebScreen()
      }
    }
    checkForUpdatesInBackground(force = true)
  }

  override fun onResume() {
    super.onResume()
    val pendingApk = pendingInstallApkFile
    if (pendingApk != null && pendingApk.exists()) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls()) {
        pendingInstallApkFile = null
        launchApkInstaller(pendingApk)
      }
    }
    if (System.currentTimeMillis() - lastUpdateCheckMs > 300_000L) {
      checkForUpdatesInBackground(force = false)
    }
  }

  private fun clearStaleWebOtaIfNeeded() {
    try {
      val otaDir = File(filesDir, "web_ota")
      if (!otaDir.exists()) return
      val verFile = File(otaDir, "bundled_apk_version.txt")
      val recorded = if (verFile.exists()) verFile.readText(Charsets.UTF_8).trim() else ""
      if (recorded != BuildConfig.VERSION_CODE.toString()) {
        otaDir.deleteRecursively()
      }
    } catch (_: Exception) {
    }
  }

  private fun getActiveWebVersion(): String {
    return try {
      val otaDir = File(filesDir, "web_ota")
      val apkVerFile = File(otaDir, "bundled_apk_version.txt")
      val webVerFile = File(otaDir, "web_version.txt")
      val idxFile = File(otaDir, "index.html")
      if (
        otaDir.exists() &&
        idxFile.exists() &&
        apkVerFile.exists() &&
        apkVerFile.readText(Charsets.UTF_8).trim() == BuildConfig.VERSION_CODE.toString() &&
        webVerFile.exists()
      ) {
        webVerFile.readText(Charsets.UTF_8).trim().ifEmpty { BuildConfig.WEB_BUNDLE_HASH }
      } else {
        BuildConfig.WEB_BUNDLE_HASH
      }
    } catch (_: Exception) {
      BuildConfig.WEB_BUNDLE_HASH
    }
  }

  private fun buildUpdateStatusJson(): JSONObject {
    val obj = JSONObject()
    obj.put("versionCode", BuildConfig.VERSION_CODE)
    obj.put("versionName", BuildConfig.VERSION_NAME)
    obj.put("webVersion", getActiveWebVersion())
    obj.put("webUpdateReady", webUpdateReady)
    obj.put("pendingWebVersion", pendingWebVersion)
    obj.put("apkDownloading", apkDownloading)
    obj.put("apkDownloadProgress", apkDownloadProgress)
    obj.put("apkError", apkErrorMessage)
    val apkMeta = availableApkUpdate
    if (apkMeta != null) {
      obj.put("apkUpdate", apkMeta)
    } else {
      obj.put("apkUpdate", JSONObject.NULL)
    }
    return obj
  }

  private fun notifyWebUpdateStatus() {
    val payload = buildUpdateStatusJson().toString()
    runOnUiThread {
      val wv = webViewRef ?: return@runOnUiThread
      val js = "window.__onAndroidUpdateStatus && window.__onAndroidUpdateStatus(${JSONObject.quote(payload)});"
      wv.evaluateJavascript(js, null)
    }
  }

  private fun fetchUrlString(urlStr: String, timeoutMs: Int = 25000): String {
    val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
      requestMethod = "GET"
      connectTimeout = timeoutMs
      readTimeout = timeoutMs
      setRequestProperty("Cache-Control", "no-store")
    }
    try {
      val code = conn.responseCode
      if (code !in 200..299) {
        throw IOException("HTTP $code")
      }
      return conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
    } finally {
      conn.disconnect()
    }
  }

  private fun checkForUpdatesInBackground(force: Boolean) {
    if (!force && System.currentTimeMillis() - lastUpdateCheckMs < 60_000L) return
    if (!updateCheckInProgress.compareAndSet(false, true)) return
    lastUpdateCheckMs = System.currentTimeMillis()
    Thread {
      try {
        var activeBaseUrl = getSavedServerUrl().trimEnd('/')
        val raw = try {
          fetchUrlString("$activeBaseUrl/api/app-version", if (activeBaseUrl != DEFAULT_SERVER_URL.trimEnd('/')) 3500 else 25000)
        } catch (firstErr: Exception) {
          val cloudUrl = DEFAULT_SERVER_URL.trimEnd('/')
          if (activeBaseUrl != cloudUrl) {
            activeBaseUrl = cloudUrl
            fetchUrlString("$cloudUrl/api/app-version", 25000)
          } else {
            throw firstErr
          }
        }
        val meta = JSONObject(raw)

        // 1. Check APK version update
        val serverCode = meta.optInt("versionCode", 0)
        val apkAvail = meta.optBoolean("apkAvailable", false)
        if (serverCode > BuildConfig.VERSION_CODE && apkAvail) {
          val rawApkUrl = meta.optString("apkUrl", "/download/app.apk")
          val resolvedApkUrl = if (rawApkUrl.startsWith("http://", true) || rawApkUrl.startsWith("https://", true)) {
            rawApkUrl
          } else {
            "$activeBaseUrl/${rawApkUrl.trimStart('/')}"
          }
          val apkObj = JSONObject().apply {
            put("versionCode", serverCode)
            put("versionName", meta.optString("versionName", ""))
            put("apkName", meta.optString("apkName", "Kashish-Quotation.apk"))
            put("apkUrl", resolvedApkUrl)
            put("releaseNotes", meta.optString("releaseNotes", ""))
            put("apkSizeBytes", meta.optLong("apkSizeBytes", 0L))
          }
          availableApkUpdate = apkObj
        } else {
          availableApkUpdate = null
        }

        // 2. Check Web OTA update (only if not already downloaded for the same webVersion)
        val serverWebVer = meta.optString("webVersion", "").trim()
        val currentWebVer = getActiveWebVersion()
        if (
          serverWebVer.isNotEmpty() &&
          serverWebVer != currentWebVer &&
          serverWebVer != pendingWebVersion
        ) {
          val filesArr = meta.optJSONArray("webFiles") ?: JSONArray()
          if (filesArr.length() > 0) {
            val tmpDir = File(filesDir, "web_ota_tmp")
            if (tmpDir.exists()) tmpDir.deleteRecursively()
            tmpDir.mkdirs()

            var allOk = true
            for (i in 0 until filesArr.length()) {
              val rel = filesArr.optString(i, "").trimStart('/')
              if (rel.isEmpty() || rel.contains("..")) continue
              val fileContent = fetchUrlString("$activeBaseUrl/$rel", 20000)
              if (rel == "index.html" && !fileContent.contains("<html", ignoreCase = true)) {
                allOk = false
                break
              }
              if (rel == "app.js" && !fileContent.contains("QuotationCalc")) {
                allOk = false
                break
              }
              val outFile = File(tmpDir, rel)
              outFile.parentFile?.mkdirs()
              outFile.writeText(fileContent, Charsets.UTF_8)
            }

            if (allOk && File(tmpDir, "index.html").exists() && File(tmpDir, "app.js").exists()) {
              File(tmpDir, "web_version.txt").writeText(serverWebVer, Charsets.UTF_8)
              File(tmpDir, "bundled_apk_version.txt").writeText(BuildConfig.VERSION_CODE.toString(), Charsets.UTF_8)
              val targetDir = File(filesDir, "web_ota")
              if (targetDir.exists()) targetDir.deleteRecursively()
              if (tmpDir.renameTo(targetDir)) {
                webUpdateReady = true
                pendingWebVersion = serverWebVer
              }
            } else {
              tmpDir.deleteRecursively()
            }
          }
        }
        notifyWebUpdateStatus()
      } catch (_: Exception) {
        // Ignore offline/cold-start errors quietly
      } finally {
        updateCheckInProgress.set(false)
      }
    }.start()
  }

  private fun startApkDownloadAndInstall(rawApkUrl: String) {
    if (!apkDownloadInProgress.compareAndSet(false, true)) return
    apkDownloading = true
    apkDownloadProgress = 0
    apkErrorMessage = ""
    notifyWebUpdateStatus()

    Thread {
      try {
        val baseUrl = getSavedServerUrl().trimEnd('/')
        val fullUrl = if (rawApkUrl.startsWith("http://", true) || rawApkUrl.startsWith("https://", true)) {
          rawApkUrl
        } else {
          "$baseUrl/${rawApkUrl.trimStart('/')}"
        }
        val apksDir = File(filesDir, "apks").apply { mkdirs() }
        val tmpApk = File(apksDir, "update-tmp.apk")
        val finalApk = File(apksDir, "app-update.apk")

        val conn = (URL(fullUrl).openConnection() as HttpURLConnection).apply {
          requestMethod = "GET"
          connectTimeout = 25000
          readTimeout = 60000
          instanceFollowRedirects = true
        }
        try {
          val code = conn.responseCode
          if (code !in 200..299) {
            throw IOException("Server returned HTTP $code")
          }
          val totalBytes = conn.contentLengthLong
          var downloaded = 0L
          var lastReportedPct = -1
          conn.inputStream.use { input ->
            FileOutputStream(tmpApk).use { output ->
              val buf = ByteArray(16 * 1024)
              while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                output.write(buf, 0, read)
                downloaded += read
                if (totalBytes > 0) {
                  val pct = ((downloaded * 100L) / totalBytes).toInt().coerceIn(0, 100)
                  if (pct != lastReportedPct && (pct % 5 == 0 || pct == 100)) {
                    lastReportedPct = pct
                    apkDownloadProgress = pct
                    notifyWebUpdateStatus()
                  }
                }
              }
            }
          }
        } finally {
          conn.disconnect()
        }

        // Validate APK ZIP header ('PK\u0003\u0004') and minimum size
        val header = ByteArray(4)
        FileInputStream(tmpApk).use { fis ->
          if (fis.read(header) < 4 || header[0] != 0x50.toByte() || header[1] != 0x4B.toByte()) {
            throw IOException("Downloaded file is not a valid APK package")
          }
        }
        if (tmpApk.length() < 100_000L) {
          throw IOException("Downloaded APK is incomplete")
        }
        if (finalApk.exists()) finalApk.delete()
        if (!tmpApk.renameTo(finalApk)) {
          tmpApk.copyTo(finalApk, overwrite = true)
          tmpApk.delete()
        }

        apkDownloading = false
        apkDownloadProgress = 100
        apkErrorMessage = ""
        notifyWebUpdateStatus()

        runOnUiThread {
          tryInstallApkFile(finalApk)
        }
      } catch (e: Exception) {
        apkDownloading = false
        apkErrorMessage = e.message ?: "Download failed"
        notifyWebUpdateStatus()
      } finally {
        apkDownloadInProgress.set(false)
      }
    }.start()
  }

  private fun tryInstallApkFile(apkFile: File) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
      pendingInstallApkFile = apkFile
      AlertDialog.Builder(this)
        .setTitle("Allow App Updates")
        .setMessage("To install updates inside Kashish Night Wear, tap Settings, turn on 'Allow from this source', and press Back.")
        .setPositiveButton("Open Settings") { _, _ ->
          try {
            val intent = Intent(
              Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
              Uri.parse("package:$packageName")
            )
            startActivity(intent)
          } catch (_: Exception) {
            Toast.makeText(this, "Enable 'Install unknown apps' in Android Settings", Toast.LENGTH_LONG).show()
          }
        }
        .setNegativeButton("Cancel") { _, _ ->
          pendingInstallApkFile = null
        }
        .show()
      return
    }
    launchApkInstaller(apkFile)
  }

  private fun launchApkInstaller(apkFile: File) {
    try {
      val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", apkFile)
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, "application/vnd.android.package-archive")
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      startActivity(intent)
    } catch (e: Exception) {
      Toast.makeText(this, "Could not launch installer: ${e.message ?: "error"}", Toast.LENGTH_LONG).show()
    }
  }

  private fun getSavedServerUrl(): String {
    val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val raw = prefs.getString(KEY_SERVER_URL, DEFAULT_SERVER_URL)?.trim()
    if (raw.isNullOrBlank()) return DEFAULT_SERVER_URL
    if (raw.contains("127.0.0.1") || raw.contains("localhost", ignoreCase = true)) {
      return DEFAULT_SERVER_URL
    }
    return raw
  }

  private fun hasActiveInternetInterface(): Boolean {
    return try {
      val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return true
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        val net = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(net) ?: return false
        caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
      } else {
        @Suppress("DEPRECATION")
        val info = cm.activeNetworkInfo
        info != null && info.isConnected
      }
    } catch (_: Exception) {
      true
    }
  }

  private fun normalizeServerUrl(input: String): String {
    var trimmed = input.trim()
    if (trimmed.isEmpty()) return DEFAULT_SERVER_URL
    if (!trimmed.startsWith("http://", ignoreCase = true) && !trimmed.startsWith("https://", ignoreCase = true)) {
      trimmed = "http://$trimmed"
    }
    if (!trimmed.endsWith("/")) {
      trimmed = "$trimmed/"
    }
    return trimmed
  }

  private fun isPackageInstalled(pkg: String): Boolean {
    return try {
      packageManager.getPackageInfo(pkg, 0)
      true
    } catch (_: Exception) {
      false
    }
  }

  private fun generateA5PdfFile(data: JSONObject): File {
    val quoteNo = data.optString("quoteNo", "1").replace(Regex("[^a-zA-Z0-9_-]"), "_")
    val quoteDate = data.optString("quoteDate", "")
    val customerDetails = data.optString("customerDetails", "").ifBlank { "—" }
    val note = data.optString("note", "").trim()
    val totalQty = data.optString("totalQty", "0")
    val grandTotal = data.optString("grandTotal", "₹0.00")
    val items = data.optJSONArray("items") ?: JSONArray()

    val outDir = File(cacheDir, "quotations").apply { mkdirs() }
    val outFile = File(outDir, "Kashish-Quotation-$quoteNo.pdf")

    val pdf = PdfDocument()

    val padX = 14f
    val topStart = 18f
    val bottomLimit = A5_HEIGHT_PT - 18f
    val contentW = A5_WIDTH_PT - padX * 2

    val colSrW = 30f
    val colQtyW = 42f
    val colPriceW = 48f
    val colTotalW = 66f
    val colNameW = contentW - colSrW - colQtyW - colPriceW - colTotalW

    val xSr = padX
    val xName = xSr + colSrW
    val xQty = xName + colNameW
    val xPrice = xQty + colQtyW
    val xTotal = xPrice + colPriceW
    val xEnd = padX + contentW

    val badgeBgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFFFFBEB.toInt() }
    val badgeBorderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xFFFDE68A.toInt()
      style = Paint.Style.STROKE
      strokeWidth = 0.8f
    }
    val badgeTextPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xFF92400E.toInt()
      textSize = 6.2f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    val shopPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xFF1E3A8A.toInt()
      textSize = 12f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    val labelPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xFF475569.toInt()
      textSize = 7.5f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    val metaBoxBg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFF8FAFC.toInt() }
    val metaValPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xFF1E3A8A.toInt()
      textSize = 10f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    val metaDatePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xFF0F172A.toInt()
      textSize = 9.2f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.NORMAL)
    }
    val customerTextPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xFF0F172A.toInt()
      textSize = 10.5f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    val dividerPaint = Paint().apply {
      color = 0xFFE2E8F0.toInt()
      strokeWidth = 0.8f
    }
    val headerBgPaint = Paint().apply { color = 0xFFF1F5F9.toInt() }
    val footerBgPaint = Paint().apply { color = 0xFFEFF6FF.toInt() }
    val borderPaint = Paint().apply {
      color = 0xFF94A3B8.toInt()
      style = Paint.Style.STROKE
      strokeWidth = 0.7f
    }
    val footerBorderPaint = Paint().apply {
      color = 0xFF1E3A8A.toInt()
      style = Paint.Style.STROKE
      strokeWidth = 1.0f
    }
    val thTextPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xFF334155.toInt()
      textSize = 9.5f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    val cellTextPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xFF0F172A.toInt()
      textSize = 10.2f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.NORMAL)
    }
    val cellBoldPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xFF0F172A.toInt()
      textSize = 10.2f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    val footerTextPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xFF1E3A8A.toInt()
      textSize = 10.5f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    val notePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xFF334155.toInt()
      textSize = 8f
    }
    val discPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xFF92400E.toInt()
      textSize = 6.3f
    }

    fun drawRightText(canvas: Canvas, text: String, rightX: Float, baselineY: Float, paint: Paint) {
      val w = paint.measureText(text)
      canvas.drawText(text, rightX - w - 4f, baselineY, paint)
    }

    fun drawTableHeader(canvas: Canvas, startY: Float): Float {
      val rowH = 16f
      canvas.drawRect(xSr, startY, xEnd, startY + rowH, headerBgPaint)
      canvas.drawRect(xSr, startY, xEnd, startY + rowH, borderPaint)
      for (vx in listOf(xName, xQty, xPrice, xTotal)) {
        canvas.drawLine(vx, startY, vx, startY + rowH, borderPaint)
      }
      val base = startY + 11.5f
      canvas.drawText("Sr.", xSr + 6f, base, thTextPaint)
      canvas.drawText("Item Name", xName + 4f, base, thTextPaint)
      drawRightText(canvas, "Qty", xPrice, base, thTextPaint)
      drawRightText(canvas, "Price (₹)", xTotal, base, thTextPaint)
      drawRightText(canvas, "Total (₹)", xEnd, base, thTextPaint)
      return startY + rowH
    }

    val pageInfoTextPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xFF1E3A8A.toInt()
      textSize = 7.6f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }

    data class PreparedPdfRow(
      val sr: String,
      val nameLayout: StaticLayout,
      val qty: String,
      val price: String,
      val total: String,
      val rowH: Float
    )

    val custLayout = StaticLayout.Builder
      .obtain(customerDetails, 0, customerDetails.length, customerTextPaint, contentW.toInt())
      .setAlignment(Layout.Alignment.ALIGN_NORMAL)
      .setLineSpacing(0f, 1.1f)
      .build()

    // Pre-calculate page groupings so every page shows accurate "Page X of N" below Date
    val firstPageStartY = topStart + 35f + 12f + custLayout.height + 5f + 16f
    val otherPageStartY = topStart + 35f + 16f
    val pageGroups = mutableListOf<MutableList<PreparedPdfRow>>()
    var currentGroup = mutableListOf<PreparedPdfRow>()
    var simY = firstPageStartY

    for (i in 0 until items.length()) {
      val item = items.optJSONObject(i) ?: continue
      val sr = item.optString("sr", (i + 1).toString())
      val name = item.optString("name", "Item")
      val qty = item.optString("qty", "0")
      val price = item.optString("price", "0")
      val total = item.optString("total", "₹0.00")

      val nameLayout = StaticLayout.Builder
        .obtain(name, 0, name.length, cellTextPaint, (colNameW - 8f).toInt().coerceAtLeast(40))
        .setAlignment(Layout.Alignment.ALIGN_NORMAL)
        .setLineSpacing(0f, 1.05f)
        .build()

      val rowH = (nameLayout.height + 4f).coerceAtLeast(15f)
      val needFooterReserve = if (i == items.length() - 1) 46f else 0f

      if ((currentGroup.size >= 28) || (simY + rowH + needFooterReserve > bottomLimit && currentGroup.isNotEmpty())) {
        pageGroups.add(currentGroup)
        currentGroup = mutableListOf()
        simY = otherPageStartY
      }
      currentGroup.add(PreparedPdfRow(sr, nameLayout, qty, price, total, rowH))
      simY += rowH
    }
    if (currentGroup.isNotEmpty() || pageGroups.isEmpty()) {
      pageGroups.add(currentGroup)
    }

    val needsExtraFooterPage = simY + 42f > bottomLimit && currentGroup.isNotEmpty()
    val totalPages = pageGroups.size + (if (needsExtraFooterPage) 1 else 0)

    fun startNewPage(pageNumber: Int, includeCustomer: Boolean): Pair<PdfDocument.Page, Float> {
      val pageInfo = PdfDocument.PageInfo.Builder(A5_WIDTH_PT, A5_HEIGHT_PT, pageNumber).create()
      val page = pdf.startPage(pageInfo)
      val canvas = page.canvas
      var y = topStart

      val badgeRect = RectF(padX, y, padX + 190f, y + 11f)
      canvas.drawRoundRect(badgeRect, 5.5f, 5.5f, badgeBgPaint)
      canvas.drawRoundRect(badgeRect, 5.5f, 5.5f, badgeBorderPaint)
      canvas.drawText("QUOTATION / ESTIMATE ONLY · NOT AN OFFICIAL BILL", padX + 6f, y + 7.7f, badgeTextPaint)

      canvas.drawText("Quotation No.", xEnd - 115f, y + 7f, labelPaint)
      canvas.drawText("Date", xEnd - 54f, y + 7f, labelPaint)

      val noRect = RectF(xEnd - 115f, y + 10f, xEnd - 68f, y + 26f)
      canvas.drawRoundRect(noRect, 3.5f, 3.5f, metaBoxBg)
      canvas.drawRoundRect(noRect, 3.5f, 3.5f, borderPaint)
      canvas.drawText(quoteNo, xEnd - 109f, y + 21.5f, metaValPaint)
      canvas.drawText(quoteDate, xEnd - 54f, y + 20f, metaDatePaint)
      canvas.drawText("Page $pageNumber of $totalPages", xEnd - 54f, y + 29.5f, pageInfoTextPaint)

      canvas.drawText("Kashish Night Wear", padX, y + 24f, shopPaint)
      y += 35f
      canvas.drawLine(padX, y, xEnd, y, dividerPaint)
      y += 9f

      if (includeCustomer) {
        canvas.drawText("Customer Name & Address", padX, y, labelPaint)
        y += 3f
        canvas.save()
        canvas.translate(padX, y)
        custLayout.draw(canvas)
        canvas.restore()
        y += custLayout.height + 5f
      }

      y = drawTableHeader(canvas, y)
      return page to y
    }

    var currentPage: PdfDocument.Page? = null
    var y = topStart
    var canvas: Canvas

    pageGroups.forEachIndexed { idx, group ->
      val pageNum = idx + 1
      val started = startNewPage(pageNum, includeCustomer = (pageNum == 1))
      currentPage = started.first
      y = started.second
      canvas = currentPage!!.canvas

      if (group.isEmpty() && items.length() == 0) {
        val emptyH = 18f
        canvas.drawRect(xSr, y, xEnd, y + emptyH, borderPaint)
        canvas.drawText("No items entered", xName + 4f, y + 12f, labelPaint)
        y += emptyH
      } else {
        for (row in group) {
          canvas.drawRect(xSr, y, xEnd, y + row.rowH, borderPaint)
          for (vx in listOf(xName, xQty, xPrice, xTotal)) {
            canvas.drawLine(vx, y, vx, y + row.rowH, borderPaint)
          }
          val baseY = y + 11.2f
          val srW = cellBoldPaint.measureText(row.sr)
          canvas.drawText(row.sr, xSr + (colSrW - srW) / 2f, baseY, cellBoldPaint)

          canvas.save()
          canvas.translate(xName + 4f, y + 2f)
          row.nameLayout.draw(canvas)
          canvas.restore()

          drawRightText(canvas, row.qty, xPrice, baseY, cellTextPaint)
          drawRightText(canvas, row.price, xTotal, baseY, cellTextPaint)
          drawRightText(canvas, row.total, xEnd, baseY, cellBoldPaint)
          y += row.rowH
        }
      }

      val isLastGroup = idx == pageGroups.size - 1
      if (!isLastGroup || needsExtraFooterPage) {
        pdf.finishPage(currentPage!!)
      }
    }

    if (needsExtraFooterPage) {
      val started = startNewPage(totalPages, includeCustomer = false)
      currentPage = started.first
      y = started.second
    }
    canvas = currentPage!!.canvas

    val footH = 17f
    canvas.drawRect(xSr, y, xEnd, y + footH, footerBgPaint)
    canvas.drawRect(xSr, y, xEnd, y + footH, footerBorderPaint)
    for (vx in listOf(xQty, xPrice, xTotal)) {
      canvas.drawLine(vx, y, vx, y + footH, borderPaint)
    }
    canvas.drawText("Grand Total", xSr + 5f, y + 12f, footerTextPaint)
    drawRightText(canvas, totalQty, xPrice, y + 12f, footerTextPaint)
    drawRightText(canvas, grandTotal, xEnd, y + 12f, footerTextPaint)
    y += footH + 6f

    if (note.isNotEmpty()) {
      canvas.drawText("Note: $note", padX, y + 7f, notePaint)
      y += 11f
    }

    val discRect = RectF(padX, y, xEnd, y + 14f)
    canvas.drawRoundRect(discRect, 3f, 3f, badgeBgPaint)
    canvas.drawRoundRect(discRect, 3f, 3f, badgeBorderPaint)
    canvas.drawText(
      "Disclaimer: Quotation / Rough Estimate only and NOT an official tax invoice or legal bill.",
      padX + 5f,
      y + 9.5f,
      discPaint
    )

    pdf.finishPage(currentPage)

    FileOutputStream(outFile).use { fos ->
      pdf.writeTo(fos)
    }
    pdf.close()
    return outFile
  }

  inner class AndroidAppBridge {
    @JavascriptInterface
    fun getVersionName(): String = BuildConfig.VERSION_NAME

    @JavascriptInterface
    fun getAppVersionInfo(): String = buildUpdateStatusJson().toString()

    @JavascriptInterface
    fun checkForUpdates() {
      checkForUpdatesInBackground(force = true)
    }

    @JavascriptInterface
    fun reloadLatestApp() {
      webUpdateReady = false
      runOnUiThread {
        val wv = webViewRef ?: return@runOnUiThread
        wv.clearCache(true)
        wv.reload()
      }
    }

    @JavascriptInterface
    fun startApkUpdate(apkUrl: String) {
      startApkDownloadAndInstall(apkUrl)
    }

    @JavascriptInterface
    fun isNetworkAvailable(): Boolean = hasActiveInternetInterface()

    @JavascriptInterface
    fun getCloudFallbackUrl(): String = DEFAULT_SERVER_URL.trimEnd('/')

    @JavascriptInterface
    fun getServerUrl(): String = getSavedServerUrl()

    @JavascriptInterface
    fun setServerUrl(url: String) {
      val normalized = normalizeServerUrl(url)
      getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putString(KEY_SERVER_URL, normalized)
        .apply()
      runOnUiThread {
        Toast.makeText(this@MainActivity, "Server saved: $normalized", Toast.LENGTH_SHORT).show()
      }
    }

    @JavascriptInterface
    fun printQuotation(jobTitle: String) {
      runOnUiThread {
        val wv = webViewRef ?: return@runOnUiThread
        val printManager = getSystemService(Context.PRINT_SERVICE) as? PrintManager
        if (printManager == null) {
          Toast.makeText(this@MainActivity, "Print service unavailable on this device", Toast.LENGTH_SHORT).show()
          return@runOnUiThread
        }
        val cleanName = jobTitle.trim().ifEmpty { "Kashish Quotation" }
        val adapter = wv.createPrintDocumentAdapter(cleanName)
        val attrs = PrintAttributes.Builder()
          .setMediaSize(PrintAttributes.MediaSize.ISO_A5)
          .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
          .build()
        printManager.print(cleanName, adapter, attrs)
      }
    }

    @JavascriptInterface
    fun shareQuotationPdf(jsonStr: String) {
      try {
        val data = JSONObject(jsonStr)
        val pdfFile = generateA5PdfFile(data)
        val quoteNo = data.optString("quoteNo", "1")
        val rawDigits = data.optString("customerPhone", "").replace(Regex("\\D"), "")
        val waDigits = if (rawDigits.length == 10) "91$rawDigits" else rawDigits
        val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", pdfFile)

        runOnUiThread {
          val baseIntent = Intent(Intent.ACTION_SEND).apply {
            type = "application/pdf"
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(
              Intent.EXTRA_TEXT,
              "Quotation #$quoteNo - Kashish Night Wear (Estimate only, not an official bill)"
            )
            if (waDigits.isNotEmpty()) {
              putExtra("jid", "$waDigits@s.whatsapp.net")
            }
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          }

          val hasWa = isPackageInstalled("com.whatsapp")
          val hasWaBiz = isPackageInstalled("com.whatsapp.w4b")

          try {
            if (hasWa && !hasWaBiz) {
              baseIntent.setPackage("com.whatsapp")
              startActivity(baseIntent)
            } else if (!hasWa && hasWaBiz) {
              baseIntent.setPackage("com.whatsapp.w4b")
              startActivity(baseIntent)
            } else {
              startActivity(Intent.createChooser(baseIntent, "Share Quotation #$quoteNo PDF"))
            }
          } catch (_: Exception) {
            baseIntent.setPackage(null)
            startActivity(Intent.createChooser(baseIntent, "Share Quotation #$quoteNo PDF"))
          }
        }
      } catch (e: Exception) {
        runOnUiThread {
          Toast.makeText(
            this@MainActivity,
            "Failed to share PDF: ${e.message ?: "error"}",
            Toast.LENGTH_LONG
          ).show()
        }
      }
    }
  }

  @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
  @Composable
  private fun QuotationWebScreen() {
    Box(
      modifier = Modifier
        .fillMaxSize()
        .background(Color(0xFF1E3A8A))
        .safeDrawingPadding()
    ) {
      AndroidView(
        modifier = Modifier.fillMaxSize(),
        factory = { context ->
          WebView(context).apply {
            webViewRef = this
            setBackgroundColor(0xFFF1F5F9.toInt())
            layoutParams = ViewGroup.LayoutParams(
              ViewGroup.LayoutParams.MATCH_PARENT,
              ViewGroup.LayoutParams.MATCH_PARENT
            )
            CookieManager.getInstance().setAcceptCookie(true)
            CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)

            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            @Suppress("DEPRECATION")
            settings.databaseEnabled = true
            settings.allowFileAccess = false
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            settings.useWideViewPort = true

            addJavascriptInterface(AndroidAppBridge(), "AndroidApp")

            webViewClient = object : WebViewClient() {
              override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
              ): WebResourceResponse? {
                val url = request.url
                if (url.host == "appassets.androidplatform.net") {
                  val rawPath = url.path ?: "/assets/index.html"
                  val relPath = rawPath.removePrefix("/assets/").ifEmpty { "index.html" }
                  return serveBundledAsset(relPath)
                }
                return super.shouldInterceptRequest(view, request)
              }

              override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                notifyWebUpdateStatus()
              }

              override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
              ): Boolean {
                val uri = request.url
                val scheme = uri.scheme?.lowercase() ?: ""
                val host = uri.host?.lowercase() ?: ""

                if (host == "appassets.androidplatform.net") {
                  return false
                }

                if (
                  scheme == "tel" ||
                  scheme == "mailto" ||
                  scheme == "whatsapp" ||
                  host == "wa.me" ||
                  host == "api.whatsapp.com"
                ) {
                  try {
                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                  } catch (_: Exception) {
                  }
                  return true
                }

                return false
              }
            }

            webChromeClient = object : WebChromeClient() {
              override fun onJsAlert(
                view: WebView?,
                url: String?,
                message: String?,
                result: JsResult?
              ): Boolean {
                AlertDialog.Builder(this@MainActivity)
                  .setMessage(message ?: "")
                  .setPositiveButton(android.R.string.ok) { _, _ -> result?.confirm() }
                  .setOnCancelListener { result?.cancel() }
                  .show()
                return true
              }

              override fun onJsConfirm(
                view: WebView?,
                url: String?,
                message: String?,
                result: JsResult?
              ): Boolean {
                AlertDialog.Builder(this@MainActivity)
                  .setMessage(message ?: "")
                  .setPositiveButton(android.R.string.ok) { _, _ -> result?.confirm() }
                  .setNegativeButton(android.R.string.cancel) { _, _ -> result?.cancel() }
                  .setOnCancelListener { result?.cancel() }
                  .show()
                return true
              }
            }

            loadUrl(BUNDLED_APP_URL)
          }
        }
      )
    }
  }

  private fun serveBundledAsset(relPath: String): WebResourceResponse? {
    val clean = relPath.trimStart('/').takeUnless { it.contains("..") } ?: return null
    val mime = when {
      clean.endsWith(".html") -> "text/html"
      clean.endsWith(".css") -> "text/css"
      clean.endsWith(".js") -> "application/javascript"
      clean.endsWith(".json") -> "application/json"
      clean.endsWith(".svg") -> "image/svg+xml"
      clean.endsWith(".png") -> "image/png"
      else -> "application/octet-stream"
    }
    try {
      val otaDir = File(filesDir, "web_ota")
      val apkVerFile = File(otaDir, "bundled_apk_version.txt")
      val otaFile = File(otaDir, clean)
      if (
        otaDir.exists() &&
        apkVerFile.exists() &&
        apkVerFile.readText(Charsets.UTF_8).trim() == BuildConfig.VERSION_CODE.toString() &&
        otaFile.exists() &&
        otaFile.isFile
      ) {
        return WebResourceResponse(
          mime,
          "utf-8",
          200,
          "OK",
          mapOf("Cache-Control" to "no-store"),
          FileInputStream(otaFile)
        )
      }
    } catch (_: Exception) {
    }
    return try {
      val stream = assets.open("web/$clean")
      WebResourceResponse(mime, "utf-8", stream)
    } catch (_: IOException) {
      null
    }
  }
}
