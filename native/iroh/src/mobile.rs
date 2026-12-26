#[cfg(target_os = "android")]
mod android {
    use jni::{
        JNIEnv,
        objects::{GlobalRef, JObject, JString},
        sys::jstring,
    };
    use std::{ptr, sync::OnceLock};

    // The DNS resolver needs the application (never an Activity) for the entire native lifetime.
    static APP: OnceLock<GlobalRef> = OnceLock::new();

    #[unsafe(no_mangle)]
    pub extern "system" fn Java_expo_modules_t3iroh_IrohNative_request(
        mut env: JNIEnv<'_>,
        _this: JObject<'_>,
        input: JString<'_>,
        app: JObject<'_>,
    ) -> jstring {
        let run = || -> jni::errors::Result<jstring> {
            if APP.get().is_none() {
                let vm = env.get_java_vm()?;
                let context = env.new_global_ref(app)?;
                APP.get_or_init(|| {
                    // SAFETY: the JVM is live and APP retains the global reference.
                    unsafe {
                        iroh::dns::install_android_jni_context(
                            vm.get_java_vm_pointer().cast(),
                            context.as_obj().as_raw().cast(),
                        );
                    }
                    context
                });
            }
            let request: String = env.get_string(&input)?.into();
            Ok(env.new_string(super::super::request(&request))?.into_raw())
        };
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(run))
            .ok()
            .and_then(Result::ok)
            .unwrap_or(ptr::null_mut())
    }
}

#[cfg(target_os = "ios")]
mod ios {
    use std::{
        ffi::{CStr, CString, c_char},
        ptr,
    };

    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn edoc_iroh_request(input: *const c_char) -> *mut c_char {
        if input.is_null() {
            return ptr::null_mut();
        }
        std::panic::catch_unwind(|| {
            // SAFETY: Swift provides a null-terminated UTF-8 buffer valid for this call.
            let request = unsafe { CStr::from_ptr(input) }.to_str().ok()?;
            Some(
                CString::new(super::super::request(request))
                    .ok()?
                    .into_raw(),
            )
        })
        .ok()
        .flatten()
        .unwrap_or(ptr::null_mut())
    }

    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn edoc_iroh_free(response: *mut c_char) {
        if !response.is_null() {
            // SAFETY: Swift releases the pointer returned by edoc_iroh_request exactly once.
            drop(unsafe { CString::from_raw(response) });
        }
    }
}
