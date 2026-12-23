package co.unyt.unyt_app.dev

import android.app.Activity
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * WindowInsetsCompat reports the keyboard before Android 11 too, from the insets the
 * manifest's adjustResize gives the window.
 */
class SystemBars {
  private data class Heights(val top: Float, val bottom: Float)

  @Volatile private var heights = Heights(0f, 0f)
  private var webView: WebView? = null

  @JavascriptInterface
  fun insets(): String = heights.let { """{"top":${it.top},"bottom":${it.bottom}}""" }

  fun follow(activity: Activity) {
    activity.findViewById<View>(android.R.id.content).setBackgroundResource(R.color.page_background)
    ViewCompat.setOnApplyWindowInsetsListener(activity.window.decorView) { decor, insets ->
      fit(decor.findViewById(android.R.id.content), insets)
      ViewCompat.onApplyWindowInsets(decor, insets)
    }
  }

  fun tell(webView: WebView) {
    this.webView = webView
    webView.addJavascriptInterface(this, "UnytSystemBars")
  }

  private fun fit(content: View?, insets: WindowInsetsCompat) {
    if (content == null) return
    val bars = insets.getInsets(
      WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
    )
    val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
    content.setPadding(bars.left, 0, bars.right, keyboard)
    // The WebView scrolls the page up to show the field while the keyboard covers it, and keeps
    // that offset once the page ends above the keyboard.
    if (keyboard > 0) webView?.scrollTo(0, 0)

    val density = content.resources.displayMetrics.density
    val now = Heights(bars.top / density, maxOf(bars.bottom - keyboard, 0) / density)
    if (now == heights) return
    heights = now
    webView?.evaluateJavascript("dispatchEvent(new Event('unyt-system-bars'))", null)
  }
}
