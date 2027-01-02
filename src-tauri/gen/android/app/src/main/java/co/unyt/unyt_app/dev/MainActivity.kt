package co.unyt.unyt_app.dev

import android.content.res.Configuration
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  private val systemBars = SystemBars()
  private val webViewUpdate = WebViewUpdate(this)
  private var webView: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    systemBars.follow(this)
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    systemBars.tell(webView)
    webViewUpdate.tell(webView)
  }

  // A WebView reads the font scale into its text zoom only when it is created.
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    webView?.settings?.textZoom = (newConfig.fontScale * 100).toInt()
  }
}
