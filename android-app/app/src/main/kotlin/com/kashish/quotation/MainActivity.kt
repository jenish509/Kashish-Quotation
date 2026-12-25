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
import android.net.Uri
import android.os.Bundle
import android.print.PrintAttributes
import android.print.PrintManager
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
import java.io.FileOutputStream
import java.io.IOException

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

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()

    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          val wv = webViewRef
          if (wv != null && wv.canGoBack()) {
            wv.goBack()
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
  }

  private fun getSavedServerUrl(): String {
    val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val raw = prefs.getString(KEY_SERVER_URL, DEFAULT_SERVER_URL)?.trim()
    return if (!raw.isNullOrBlank()) raw else DEFAULT_SERVER_URL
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
    return try {
      val stream = assets.open("web/$clean")
      WebResourceResponse(mime, "utf-8", stream)
    } catch (_: IOException) {
      null
    }
  }
}
