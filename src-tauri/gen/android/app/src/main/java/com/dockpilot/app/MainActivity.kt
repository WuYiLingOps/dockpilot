package com.dockpilot.app

import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  /**
   * Edge-to-edge 下 WebView 延伸到系统栏后面，但三键导航栏不产生
   * safe-area-inset（env() 返回 0），CSS 无法避让 → 弹窗 footer 被底部
   * 导航栏遮住一半。这里监听真实 WindowInsets，把状态栏/导航栏高度经
   * JS 桥写入 html 的 CSS 变量（--safe-top/--safe-bottom），与 env()
   * 取值取大者生效（见 main.tsx 的 __setAndroidSafeAreas）。
   *
   * 监听挂 decor content（android.R.id.content）：wry 的 setContentView
   * 直接把 WebView 设为根视图，insets 分发到 content root 即止，挂
   * WebView 自身可能收不到首次分发。WebView 尚未就绪时 evaluateJavascript
   * 是 no-op，由后续 insets 变化（旋转/折叠/键盘）再次触发补写。
   */
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    val content = findViewById<android.view.View>(android.R.id.content)
    val apply = { top: Int, bottom: Int ->
      webView.post {
        webView.evaluateJavascript(
          "window.__setAndroidSafeAreas && window.__setAndroidSafeAreas($top, $bottom)",
          null,
        )
      }
    }
    val readInsets = {
      val insets = ViewCompat.getRootWindowInsets(content)
      if (insets != null) {
        val bars = insets.getInsets(
          WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
        )
        apply(bars.top, bars.bottom)
      }
    }
    // Insets 分发早于前端 JS 注册（wry setWebView → setContentView → 前端 bundle
    // 加载），Kotlin 首批 evaluateJavascript 落空；且 insets 不再变化时 listener
    // 不会重发。webView.postDelayed 多拍重发覆盖前端加载完成的时点
    // （listener 保留处理后续真实变化：键盘/旋转/折叠）
    ViewCompat.setOnApplyWindowInsetsListener(content) { _, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
      )
      apply(bars.top, bars.bottom)
      insets
    }
    webView.post { readInsets() }
    longArrayOf(300, 800, 1500, 2500).forEach { delay ->
      webView.postDelayed({ readInsets() }, delay)
    }
  }
}
