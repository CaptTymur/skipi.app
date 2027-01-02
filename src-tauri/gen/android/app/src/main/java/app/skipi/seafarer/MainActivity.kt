package app.skipi.seafarer

import android.app.ActivityManager
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Insets
import android.graphics.Matrix
import android.graphics.pdf.PdfRenderer
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.speech.tts.TextToSpeech
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.widget.Toast
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.util.Locale
import kotlin.math.max
import kotlin.math.roundToInt

class MainActivity : TauriActivity() {
  companion object {
    private const val MOTION_MAX_ROWS = 6000
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    paintStatusBarBelow35()
    installImeInsetPadding()
  }

  /**
   * Status bar on Android 14 and older (owner 02.01.2027, answer 152d-android14): it carried the purple of the
   * project template (the theme's default colorPrimaryDark) — nobody chose it. It carries the brand colour of
   * the page, the same as the strips under the bars on Android 15+; its icons are the light ones already.
   */
  private fun paintStatusBarBelow35() {
    if (Build.VERSION.SDK_INT >= 35) return
    try {
      @Suppress("DEPRECATION")
      window.statusBarColor = Color.parseColor("#00384F")
    } catch (e: Exception) {
      // A colour is a nicety, launching is not.
    }
  }

  /**
   * Keyboard inset (defect 308, owner 06.09: "клавиатура закрывала область ввода").
   *
   * Measured, not assumed: with the Android default softInputMode the window runs
   * adjust=pan, the WebView is never resized, and the page sees nothing at all —
   * with the keyboard up the live WebView reported innerHeight=842,
   * visualViewport.height=842.29, offsetTop=0 and fired zero resize events, and
   * navigator.virtualKeyboard.boundingRect stayed {0,0,0,0}. So the composer
   * cannot be lifted from dist/: the window itself has to shrink.
   *
   * Two disjoint paths, one per API range, so they can never double-apply:
   *  - API <= 34: android:windowSoftInputMode="adjustResize" in the manifest
   *    resizes the window and this listener deliberately stays out of the way.
   *  - API >= 35 (Android 15+): edge-to-edge is enforced and adjustResize is
   *    ignored, so the ime() inset has to be turned into padding by hand.
   *
   * The padding is the REAL overlap between the content view and the keyboard,
   * not the raw inset: if the platform did resize the window after all, the
   * overlap is already zero and nothing extra is applied.
   */
  /**
   * System bars (owner 31.12.2026, Android 16 on a Pixel 7 and on a clean virtual phone): the clock and
   * the status icons were white on a white strip, and the gesture pill lay on the tab labels.
   *
   * From API 35 the window is drawn edge-to-edge and the page cannot learn the bar insets itself:
   * env(safe-area-inset-*) in this WebView carries the display cutout only (bottom = 0 with the
   * gesture bar present). So, on the same API range and in the same listener as the keyboard path,
   * the content view steps out from under the bars: the system bars and the cutout become its
   * padding, the strips under them carry the brand colour of the page (--accent-strong) with light
   * icons in every theme, and the WebView below is told there is nothing over it any more —
   * otherwise the page would reserve the top strip a second time.
   */
  private fun installImeInsetPadding() {
    if (Build.VERSION.SDK_INT < 35) return
    try {
      val content = findViewById<View>(android.R.id.content) ?: return
      content.setBackgroundColor(Color.parseColor("#00384F"))
      window.isNavigationBarContrastEnforced = false
      window.insetsController?.setSystemBarsAppearance(
        0, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS)
      content.setOnApplyWindowInsetsListener { view, insets ->
        try {
          val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
          val ime = insets.getInsets(WindowInsets.Type.ime()).bottom
          var pad = bars.bottom
          if (ime > 0) {
            val location = IntArray(2)
            view.getLocationOnScreen(location)
            val screenBottom = windowManager.currentWindowMetrics.bounds.bottom
            pad = max(pad, (location[1] + view.height) - (screenBottom - ime))
          }
          if (view.paddingLeft != bars.left || view.paddingTop != bars.top ||
              view.paddingRight != bars.right || view.paddingBottom != pad) {
            view.setPadding(bars.left, bars.top, bars.right, pad)
          }
          WindowInsets.Builder(insets)
            .setInsets(WindowInsets.Type.systemBars(), Insets.NONE)
            .setInsets(WindowInsets.Type.displayCutout(), Insets.NONE)
            .setDisplayCutout(null)
            .build()
        } catch (e: Exception) {
          // Bars or a keyboard that cannot be measured must never take the app down.
          insets
        }
      }
    } catch (e: Exception) {
      // Same here: the fix is a nicety, launching is not.
    }
  }

  // ---- Motion sensors + keep-awake for plugins (host-runtime 1.2: grants `motion` / `keep_awake`) ----
  //
  // The plugin frame has no sensor access; the host reads the sensors here and the page
  // drains the buffered rows about every 100 ms (commands/motion.rs → plugin-remote-boot.js).
  // One row per accelerometer event: "t_ms,ax,ay,az[,wx,wy,wz]" — specific force with g in
  // m/s² and angular rate in rad/s, Android device axes (flat, screen up → az ≈ +9.81).
  // The gyroscope is sampled-and-held: its latest reading rides on each accelerometer row.
  private val motionLock = Any()
  private val motionRows = StringBuilder()
  private var motionRowCount = 0
  private var motionThread: HandlerThread? = null
  private var motionPeriodUs = 0          // 0 = sensors not wanted
  private var motionRegistered = false
  private var motionHasGyro = false
  private var motionLastRowNs = 0L
  @Volatile private var gyroSeen = false
  @Volatile private var gyroX = 0f
  @Volatile private var gyroY = 0f
  @Volatile private var gyroZ = 0f

  private val motionListener = object : SensorEventListener {
    override fun onSensorChanged(event: SensorEvent) {
      when (event.sensor.type) {
        Sensor.TYPE_GYROSCOPE -> {
          gyroX = event.values[0]; gyroY = event.values[1]; gyroZ = event.values[2]; gyroSeen = true
        }
        Sensor.TYPE_ACCELEROMETER -> synchronized(motionLock) {
          // The system may deliver faster than asked (another client of the same sensor; measured
          // on a Pixel 7: ~118 Hz for a 50 Hz request). Readings closer than 0.6 of the asked
          // period are skipped, so the stream stays near the asked rate (here every 2nd → 59 Hz)
          // and never falls below it. Each row carries its own time; the plugin relies on that.
          val sinceLast = event.timestamp - motionLastRowNs
          if (motionLastRowNs != 0L && sinceLast >= 0 && sinceLast < motionPeriodUs * 600L) return
          motionLastRowNs = event.timestamp
          // The page stopped draining (hidden, busy): keep the newest ~1 minute, drop the rest.
          if (motionRowCount >= MOTION_MAX_ROWS) { motionRows.setLength(0); motionRowCount = 0 }
          motionRows.append(event.timestamp / 1.0e6).append(',')
            .append(event.values[0]).append(',').append(event.values[1]).append(',').append(event.values[2])
          if (gyroSeen) motionRows.append(',').append(gyroX).append(',').append(gyroY).append(',').append(gyroZ)
          motionRows.append('\n')
          motionRowCount++
        }
      }
    }
    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
  }

  private fun registerMotion(): Boolean {
    if (motionRegistered) return true
    val manager = getSystemService(SENSOR_SERVICE) as? SensorManager ?: return false
    val accel = manager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) ?: return false
    val gyro = manager.getDefaultSensor(Sensor.TYPE_GYROSCOPE)
    val thread = HandlerThread("skipi-motion").also { it.start() }
    val handler = Handler(thread.looper)
    if (!manager.registerListener(motionListener, accel, motionPeriodUs, handler)) {
      thread.quitSafely()
      return false
    }
    motionHasGyro = gyro != null && manager.registerListener(motionListener, gyro, motionPeriodUs, handler)
    motionThread = thread
    motionRegistered = true
    return true
  }

  private fun unregisterMotion() {
    if (!motionRegistered) return
    try { (getSystemService(SENSOR_SERVICE) as? SensorManager)?.unregisterListener(motionListener) } catch (e: Exception) {}
    motionThread?.quitSafely()
    motionThread = null
    motionRegistered = false
    gyroSeen = false
    motionLastRowNs = 0L
  }

  /** Returns "OK <rateHz> <gyro 0|1>" or "ERROR:<reason>". */
  fun startSkipiMotion(rateHz: Int): String {
    return try {
      val rate = rateHz.coerceIn(1, 100)
      unregisterMotion()
      synchronized(motionLock) { motionRows.setLength(0); motionRowCount = 0 }
      motionPeriodUs = 1_000_000 / rate
      if (!registerMotion()) {
        motionPeriodUs = 0
        return "ERROR:no-sensors"
      }
      "OK $rate ${if (motionHasGyro) 1 else 0}"
    } catch (e: Exception) {
      motionPeriodUs = 0
      "ERROR:" + (e.localizedMessage ?: e.toString())
    }
  }

  /** Buffered rows since the previous call, one per line; empty when there is nothing new. */
  fun drainSkipiMotion(): String {
    synchronized(motionLock) {
      if (motionRowCount == 0) return ""
      val out = motionRows.toString()
      motionRows.setLength(0)
      motionRowCount = 0
      return out
    }
  }

  fun stopSkipiMotion() {
    motionPeriodUs = 0
    unregisterMotion()
    synchronized(motionLock) { motionRows.setLength(0); motionRowCount = 0 }
  }

  fun setSkipiKeepAwake(on: Boolean) {
    runOnUiThread {
      try {
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      } catch (e: Exception) {}
    }
  }

  // ---- Speech output for plugins (host-runtime 1.3, grant `speech`) ----
  // The Android WebView has no speech synthesis, so the system text-to-speech engine speaks.
  // The engine starts asynchronously: a phrase asked before it is ready is spoken once it is.
  private var tts: TextToSpeech? = null
  private var ttsReady = false
  private var ttsPending: (() -> Unit)? = null

  /** Returns "OK" when the phrase was handed to the engine (or queued for it), else "ERROR:<reason>". */
  fun speakSkipi(text: String, lang: String, rate: Float, pitch: Float): String {
    return try {
      val say = {
        val engine = tts
        if (engine != null) {
          try {
            if (lang.isNotBlank()) {
              val locale = Locale.forLanguageTag(lang)
              if (engine.isLanguageAvailable(locale) >= TextToSpeech.LANG_AVAILABLE) engine.language = locale
            }
            engine.setSpeechRate(rate.coerceIn(0.5f, 2f))
            engine.setPitch(pitch.coerceIn(0.5f, 2f))
            engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, "skipi-plugin")
          } catch (e: Exception) {}
        }
      }
      if (tts != null && ttsReady) {
        say()
      } else {
        ttsPending = say
        if (tts == null) {
          tts = TextToSpeech(applicationContext) { status ->
            if (status == TextToSpeech.SUCCESS) {
              ttsReady = true
              ttsPending?.invoke()
            } else {
              try { tts?.shutdown() } catch (e: Exception) {}
              tts = null
            }
            ttsPending = null
          }
        }
      }
      "OK"
    } catch (e: Exception) {
      "ERROR:" + (e.localizedMessage ?: e.toString())
    }
  }

  fun stopSkipiSpeech() {
    ttsPending = null
    try { tts?.stop() } catch (e: Exception) {}
  }

  override fun onDestroy() {
    try { tts?.shutdown() } catch (e: Exception) {}
    tts = null
    ttsReady = false
    super.onDestroy()
  }

  // Sensors run only while the app is in front: a plugin left open must not keep them on
  // in the background. The plugin sees the pause as a gap in the sample times.
  override fun onPause() {
    unregisterMotion()
    super.onPause()
  }

  override fun onResume() {
    super.onResume()
    if (motionPeriodUs > 0) try { registerMotion() } catch (e: Exception) {}
  }

  // ---- Case 606: a launch the system refuses must not end the process ----
  //
  // Google Play, 28 days to 08.12.2026: «Add document → Take a photo» killed the app on
  // Samsung phones with Android 17 — the camera launch inside the generated
  // RustWebChromeClient threw SecurityException and nothing caught it. That file is written
  // at build time, so the catch sits here: every launch-for-result of the activity passes
  // through this method. The waiting caller is answered «cancelled», otherwise the WebView
  // file chooser would stay busy and no later «Add document» would open.
  @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
  override fun startActivityForResult(intent: Intent, requestCode: Int, options: Bundle?) {
    try {
      super.startActivityForResult(intent, requestCode, options)
    } catch (e: SecurityException) {
      skipiLaunchRefused(intent, requestCode)
    } catch (e: ActivityNotFoundException) {
      skipiLaunchRefused(intent, requestCode)
    }
  }

  private fun skipiLaunchRefused(intent: Intent, requestCode: Int) {
    val camera = intent.action == MediaStore.ACTION_IMAGE_CAPTURE || intent.action == MediaStore.ACTION_VIDEO_CAPTURE
    Handler(Looper.getMainLooper()).post {
      try { activityResultRegistry.dispatchResult(requestCode, RESULT_CANCELED, null) } catch (e: Exception) {}
      if (camera) try {
        Toast.makeText(this, "The camera could not be opened. Add the photo from the gallery or choose a file.", Toast.LENGTH_LONG).show()
      } catch (e: Exception) {}
    }
  }

  // ---- Case 606: why the previous run ended, as Android itself recorded it ----
  //
  // The app only knew «the last session did not close cleanly», and a reopen within two
  // minutes was counted as a crash — a swipe from recents and a phone that reclaimed memory
  // looked the same as a real one. From API 30 the system keeps the reason of each exit of
  // the process; it is read here, at the next start, and travels with the existing
  // `unclean_shutdown` report (feedback.rs). The reason only: no trace, no process state.
  // Lines of `key=value`; `os` and `device` are always there, the `exit_*` lines when known.
  fun skipiPreviousExit(): String {
    val out = StringBuilder()
    fun put(key: String, value: String?) {
      val clean = (value ?: "").replace('\n', ' ').replace('\r', ' ').trim().take(160)
      if (clean.isNotEmpty()) out.append(key).append('=').append(clean).append('\n')
    }
    put("os", "Android " + Build.VERSION.RELEASE + " (SDK " + Build.VERSION.SDK_INT + ")")
    put("device", Build.MANUFACTURER + " " + Build.MODEL)
    if (Build.VERSION.SDK_INT >= 30) try {
      val manager = getSystemService(ACTIVITY_SERVICE) as? ActivityManager
      val last = manager?.getHistoricalProcessExitReasons(packageName, 0, 5)?.firstOrNull { it.processName == packageName }
      if (last != null) {
        put("exit_reason", when (last.reason) {
          1 -> "exit_self"
          2 -> "signaled"
          3 -> "low_memory"
          4 -> "crash"
          5 -> "crash_native"
          6 -> "anr"
          7 -> "initialization_failure"
          8 -> "permission_change"
          9 -> "excessive_resource_usage"
          10 -> "user_requested"
          11 -> "user_stopped"
          12 -> "dependency_died"
          13 -> "other"
          14 -> "freezer"
          15 -> "package_state_change"
          16 -> "package_updated"
          else -> "reason_" + last.reason
        })
        put("exit_status", last.status.toString())
        put("exit_importance", last.importance.toString())
        put("exit_at_ms", last.timestamp.toString())
        put("exit_description", last.description)
      }
    } catch (e: Exception) {
      // Not knowing the reason must never stop the app from starting.
    }
    return out.toString()
  }

  fun openSkipiFile(path: String, mime: String): String? {
    val file = File(path)
    if (!file.exists()) return "File not found: $path"

    return try {
      val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, mime.ifBlank { "*/*" })
        clipData = ClipData.newUri(contentResolver, file.name, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      startActivity(Intent.createChooser(intent, "Open file"))
      null
    } catch (e: ActivityNotFoundException) {
      "No app installed to open this file. Install a PDF viewer and try again."
    } catch (e: Exception) {
      e.localizedMessage ?: e.toString()
    }
  }

  fun openSkipiUrl(url: String): String? {
    return try {
      val uri = android.net.Uri.parse(url)
      val intent = Intent(Intent.ACTION_VIEW, uri).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      startActivity(Intent.createChooser(intent, "Open link"))
      null
    } catch (e: ActivityNotFoundException) {
      "No app installed to open this link."
    } catch (e: Exception) {
      e.localizedMessage ?: e.toString()
    }
  }

  private fun guessMime(path: String): String {
    val lower = path.lowercase()
    return when {
      lower.endsWith(".doc") -> "application/msword"
      lower.endsWith(".docx") -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      lower.endsWith(".pdf") -> "application/pdf"
      lower.endsWith(".zip") -> "application/zip"
      lower.endsWith(".png") -> "image/png"
      lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
      lower.endsWith(".txt") -> "text/plain"
      else -> "*/*"
    }
  }

  fun shareSkipiDispatch(
    subject: String,
    body: String,
    recipientsText: String,
    pathsText: String,
    mode: String
  ): String? {
    val emailMode = mode == "email"
    val recipients = recipientsText
      .split('\n')
      .map { it.trim() }
      .filter { it.isNotEmpty() }
      .toTypedArray()
    val files = pathsText
      .split('\n')
      .map { it.trim() }
      .filter { it.isNotEmpty() }
      .map { File(it) }

    return try {
      val uris = files.map { file ->
        if (!file.exists()) return "File not found: ${file.absolutePath}"
        FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
      }

      val intent = if (uris.size > 1) {
        Intent(Intent.ACTION_SEND_MULTIPLE).apply {
          putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris))
        }
      } else {
        Intent(Intent.ACTION_SEND).apply {
          if (uris.size == 1) putExtra(Intent.EXTRA_STREAM, uris[0])
        }
      }

      intent.apply {
        type = when {
          uris.isEmpty() -> "text/plain"
          uris.size == 1 -> guessMime(files[0].absolutePath)
          else -> "*/*"
        }
        if (emailMode && recipients.isNotEmpty()) putExtra(Intent.EXTRA_EMAIL, recipients)
        putExtra(Intent.EXTRA_SUBJECT, subject)
        putExtra(Intent.EXTRA_TEXT, body)
        putExtra(Intent.EXTRA_TITLE, subject)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        if (uris.isNotEmpty()) {
          clipData = ClipData.newUri(contentResolver, "Skipi attachment", uris[0]).apply {
            for (idx in 1 until uris.size) {
              addItem(ClipData.Item(uris[idx]))
            }
          }
        }
      }

      startActivity(Intent.createChooser(intent, if (emailMode) "Email from Skipi" else "Share from Skipi"))
      null
    } catch (e: ActivityNotFoundException) {
      "No app installed to share this dispatch."
    } catch (e: Exception) {
      e.localizedMessage ?: e.toString()
    }
  }

  fun renderSkipiPdfPage(path: String, maxWidth: Int): String {
    val file = File(path)
    if (!file.exists()) return "ERROR:File not found: $path"

    var descriptor: ParcelFileDescriptor? = null
    var renderer: PdfRenderer? = null
    var page: PdfRenderer.Page? = null
    var bitmap: Bitmap? = null

    return try {
      descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
      renderer = PdfRenderer(descriptor)
      if (renderer.pageCount < 1) return "ERROR:PDF has no pages"

      page = renderer.openPage(0)
      val targetWidth = max(320, maxWidth)
      val scale = targetWidth.toFloat() / page.width.toFloat()
      val targetHeight = max(1, (page.height * scale).roundToInt())

      bitmap = Bitmap.createBitmap(targetWidth, targetHeight, Bitmap.Config.ARGB_8888)
      bitmap.eraseColor(Color.WHITE)

      val matrix = Matrix().apply {
        postScale(scale, scale)
      }
      page.render(bitmap, null, matrix, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)

      val outDir = File(cacheDir, "skipi-preview")
      outDir.mkdirs()
      val outFile = File(outDir, "pdf-preview-${file.nameWithoutExtension}.png")
      FileOutputStream(outFile).use { stream ->
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream)
      }
      outFile.absolutePath
    } catch (e: Exception) {
      "ERROR:" + (e.localizedMessage ?: e.toString())
    } finally {
      bitmap?.recycle()
      page?.close()
      renderer?.close()
      descriptor?.close()
    }
  }
}
