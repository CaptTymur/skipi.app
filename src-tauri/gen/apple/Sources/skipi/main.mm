#include "bindings/bindings.h"
#include <stdint.h>

// tasks/035: the App Store entry point lives in StoreBridge.swift (this target); the Rust side
// (src-tauri/src/commands/store.rs) is handed its address here, before the app starts.
extern "C" {
typedef void (*SkipiStoreDone)(void *, int32_t, const char *);
void skipi_store_call(int32_t action, const char *product, void *ctx, SkipiStoreDone done);
void skipi_store_register(void (*call)(int32_t, const char *, void *, SkipiStoreDone));
}

int main(int argc, char * argv[]) {
	skipi_store_register(skipi_store_call);
	ffi::start_app();
	return 0;
}
