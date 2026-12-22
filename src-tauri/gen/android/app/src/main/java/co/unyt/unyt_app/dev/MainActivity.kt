package co.unyt.unyt_app.dev

import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  private val systemBars = SystemBars()
  private val webViewUpdate = WebViewUpdate(this)

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    systemBars.follow(this)
  }

  override fun onWebViewCreate(webView: WebView) {
    systemBars.tell(webView)
    webViewUpdate.tell(webView)
  }
}
