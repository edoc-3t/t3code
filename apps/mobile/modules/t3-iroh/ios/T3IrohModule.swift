import ExpoModulesCore

#if EDOC_IROH
@_silgen_name("edoc_iroh_request")
private func requestIroh(_ input: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>?

@_silgen_name("edoc_iroh_free")
private func freeIroh(_ response: UnsafeMutablePointer<CChar>)
#endif

public final class T3IrohModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3Iroh")

    AsyncFunction("isAvailable") { () -> Bool in
      #if EDOC_IROH
      return true
      #else
      return false
      #endif
    }

    AsyncFunction("request") { (input: String) -> String in
      #if EDOC_IROH
      if let response = input.withCString(requestIroh) {
        defer { freeIroh(response) }
        return String(cString: response)
      }
      #endif
      return #"{"error":"unavailable"}"#
    }
  }
}
