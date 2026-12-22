package co.unyt.unyt_app.dev

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView

class WebViewUpdate(private val activity: Activity) {
  @JavascriptInterface
  fun open() {
    activity.runOnUiThread {
      // Other app stores answer market:// links too.
      val inPlay = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$WEBVIEW"))
        .setPackage("com.android.vending")
      val onWeb = Intent(
        Intent.ACTION_VIEW,
        Uri.parse("https://play.google.com/store/apps/details?id=$WEBVIEW")
      )
      val opened = listOf(inPlay, onWeb).any { intent ->
        try {
          activity.startActivity(intent)
          true
        } catch (e: ActivityNotFoundException) {
          false
        }
      }
      if (!opened) Log.w("WebViewUpdate", "no Google Play and no browser to open $WEBVIEW in")
    }
  }

  fun tell(webView: WebView) {
    webView.addJavascriptInterface(this, "UnytWebViewUpdate")
  }

  private companion object {
    const val WEBVIEW = "com.google.android.webview"
  }
}
