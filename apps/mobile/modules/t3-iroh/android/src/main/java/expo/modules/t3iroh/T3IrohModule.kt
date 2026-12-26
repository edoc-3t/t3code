package expo.modules.t3iroh

import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

internal object IrohNative {
  val available: Boolean by lazy {
    try {
      System.loadLibrary("edoc_iroh")
      true
    } catch (_: UnsatisfiedLinkError) {
      false // Local development builds can omit the Rust library.
    }
  }

  external fun request(input: String, context: Context): String
}

class T3IrohModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3Iroh")
    AsyncFunction("isAvailable") { IrohNative.available }
    AsyncFunction("request") { input: String ->
      val context = appContext.reactContext?.applicationContext
      if (context == null || !IrohNative.available) {
        """{"error":"unavailable"}"""
      } else {
        try {
          IrohNative.request(input, context)
        } catch (_: UnsatisfiedLinkError) {
          """{"error":"unavailable"}"""
        }
      }
    }
  }
}
