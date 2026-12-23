package co.unyt.unyt_app.dev

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.webkit.WebViewCompat

class WebViewUpdate(private val activity: Activity) {
  private val provider by lazy { WebViewCompat.getCurrentWebViewPackage(activity) }

  @JavascriptInterface
  fun label(): String =
    provider?.applicationInfo?.loadLabel(activity.packageManager)?.toString() ?: "Android System WebView"

  @JavascriptInterface
  fun app(): String = activity.applicationInfo.loadLabel(activity.packageManager).toString()

  @JavascriptInterface
  fun open() {
    val id = provider?.packageName ?: "com.google.android.webview"
    activity.runOnUiThread {
      // Other app stores answer market:// links too.
      val inPlay = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$id"))
        .setPackage("com.android.vending")
      val onWeb = Intent(
        Intent.ACTION_VIEW,
        Uri.parse("https://play.google.com/store/apps/details?id=$id")
      )
      val opened = listOf(inPlay, onWeb).any { intent ->
        try {
          activity.startActivity(intent)
          true
        } catch (e: ActivityNotFoundException) {
          false
        }
      }
      if (!opened) Log.w("WebViewUpdate", "no Google Play and no browser to open $id in")
    }
  }

  fun tell(webView: WebView) {
    webView.addJavascriptInterface(this, "UnytWebViewUpdate")
  }
}
