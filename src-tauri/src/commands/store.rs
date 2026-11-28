//! Paying for the «Фрахтование» workplace through the App Store (tasks/035, case 314).
//!
//! Owner, 28.11.2026: the app is free, its paid functions can be paid for through the App
//! Store, and the same account can pay on account.skipi.app instead. The term of access is
//! one and lives on the server; this module only carries a purchase there:
//!
//! 1. the server names the subscription to sell (`GET /api/app/store/config`) — the page
//!    never names a product itself;
//! 2. StoreKit 2 sells or restores it (`gen/apple/Sources/skipi/StoreBridge.swift`) and
//!    hands back the record signed by Apple;
//! 3. the record goes to the server under the app's own session
//!    (`POST /api/app/store/apple/transaction`); the server checks Apple's signature and
//!    answers with the account's access, the same shape as `chartering_access`.
//!
//! The purchase is finished on the phone before the server has seen it: if the hand-over
//! fails (no connection), «Restore purchases» carries the same record again.
//!
//! Anywhere but iOS there is nothing to sell here: `store_offer` answers `{product: null}`
//! without going to the network, and the two purchase commands refuse with `unsupported`.

use serde_json::{json, Value};
use tauri::State;

use crate::commands::plugin_reviews::{run, session_token, Call};
use crate::AppState;

const INFO: i32 = 0;
const PURCHASE: i32 = 1;
const RESTORE: i32 = 2;

/// What the Swift side answered, as the page's words. `0` carries the payload; the rest
/// are refusals the page knows by name.
fn outcome(code: i32, text: String) -> Result<String, String> {
    match code {
        0 if !text.is_empty() => Ok(text),
        1 => Err("cancelled".to_string()),
        2 => Err("pending".to_string()),
        3 => Err("no_product".to_string()),
        4 => Err("nothing_to_restore".to_string()),
        5 => Err("unsupported".to_string()),
        _ => Err("store_failed".to_string()),
    }
}

/// The product named by the server's answer to `/api/app/store/config`; `None` while the
/// purchases through the store are switched off there.
fn product_of(config: &Value) -> Option<String> {
    config
        .get("appstore")
        .and_then(|a| a.get("product"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(str::to_string)
}

/// `{product, price, name}` for the page out of the product and StoreKit's description of
/// it; a description without a price sells nothing.
fn offer_of(product: &str, info: &str) -> Value {
    let info: Value = serde_json::from_str(info).unwrap_or(Value::Null);
    let text = |key: &str| {
        info.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string()
    };
    let price = text("price");
    if price.is_empty() {
        return json!({ "product": null });
    }
    json!({ "product": product, "price": price, "name": text("name") })
}

#[cfg(target_os = "ios")]
mod native {
    use std::ffi::{c_char, c_void, CStr, CString};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc;

    type Answer = (i32, String);
    type Done = extern "C" fn(*mut c_void, i32, *const c_char);
    /// `skipi_store_call` of `StoreBridge.swift`: calls `done(ctx, code, text)` exactly once,
    /// on any thread; `text` is only valid during the call.
    type StoreCall = unsafe extern "C" fn(i32, *const c_char, *mut c_void, Done);

    /// The address of the Swift entry point. This crate is also linked as a dynamic library
    /// on its own, where a direct reference to a symbol of the app target would not resolve,
    /// so the app hands the address over at start (`gen/apple/Sources/skipi/main.mm`).
    static STORE: AtomicUsize = AtomicUsize::new(0);

    #[no_mangle]
    pub extern "C" fn skipi_store_register(call: StoreCall) {
        STORE.store(call as usize, Ordering::SeqCst);
    }

    extern "C" fn done(ctx: *mut c_void, code: i32, text: *const c_char) {
        // SAFETY: `ctx` is the box made in `call`, handed back exactly once.
        let tx = unsafe { Box::from_raw(ctx as *mut mpsc::Sender<Answer>) };
        let text = if text.is_null() {
            String::new()
        } else {
            // SAFETY: a NUL-terminated string that lives for the duration of this call.
            unsafe { CStr::from_ptr(text) }.to_string_lossy().into_owned()
        };
        let _ = tx.send((code, text));
    }

    /// Blocks until the store answers (the purchase sheet is the user's to close).
    pub fn call(action: i32, product: &str) -> Answer {
        let address = STORE.load(Ordering::SeqCst);
        if address == 0 {
            return (5, String::new());
        }
        let Ok(product) = CString::new(product) else {
            return (3, String::new());
        };
        // SAFETY: the only value ever stored is a `StoreCall` (see `skipi_store_register`).
        let store: StoreCall = unsafe { std::mem::transmute::<usize, StoreCall>(address) };
        let (tx, rx) = mpsc::channel::<Answer>();
        let ctx = Box::into_raw(Box::new(tx)) as *mut c_void;
        // SAFETY: `product` outlives the call (Swift copies it before returning).
        unsafe { store(action, product.as_ptr(), ctx, done) };
        rx.recv().unwrap_or((9, String::new()))
    }
}

#[cfg(not(target_os = "ios"))]
mod native {
    pub fn call(_action: i32, _product: &str) -> (i32, String) {
        (5, String::new())
    }
}

async fn ask_store(action: i32, product: String) -> Result<String, String> {
    let (code, text) = tauri::async_runtime::spawn_blocking(move || native::call(action, &product))
        .await
        .map_err(|_| "store_failed".to_string())?;
    outcome(code, text)
}

async fn product_on_sale() -> Result<String, String> {
    let config = run("/api/app/store/config".to_string(), Call::Get, None).await?;
    product_of(&config).ok_or_else(|| "no_product".to_string())
}

/// Sells or restores, then hands Apple's signed record to the server.
async fn carry(state: State<'_, AppState>, action: i32) -> Result<Value, String> {
    if !cfg!(target_os = "ios") {
        return Err("unsupported".to_string());
    }
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    let product = product_on_sale().await?;
    let signed = ask_store(action, product).await?;
    run(
        "/api/app/store/apple/transaction".to_string(),
        Call::Post(json!({ "signedTransaction": signed })),
        Some(token),
    )
    .await
}

/// `{product, price, name}` — what this phone can sell right now; `{product: null}` when
/// there is nothing to sell (not an iPhone, switched off on the server, no connection, the
/// store does not know the product).
#[tauri::command]
pub async fn store_offer() -> Result<Value, String> {
    if !cfg!(target_os = "ios") {
        return Ok(json!({ "product": null }));
    }
    let Ok(product) = product_on_sale().await else {
        return Ok(json!({ "product": null }));
    };
    match ask_store(INFO, product.clone()).await {
        Ok(info) => Ok(offer_of(&product, &info)),
        Err(_) => Ok(json!({ "product": null })),
    }
}

/// Buys the subscription; answers with the account's access (`{state, until}`).
#[tauri::command]
pub async fn store_purchase(state: State<'_, AppState>) -> Result<Value, String> {
    carry(state, PURCHASE).await
}

/// «Restore purchases»: carries the subscription this Apple ID already has.
#[tauri::command]
pub async fn store_restore(state: State<'_, AppState>) -> Result<Value, String> {
    carry(state, RESTORE).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_stores_answer_becomes_the_pages_word() {
        assert_eq!(outcome(0, "eyJ.signed.record".into()), Ok("eyJ.signed.record".to_string()));
        assert_eq!(outcome(0, String::new()), Err("store_failed".to_string()));
        assert_eq!(outcome(1, String::new()), Err("cancelled".to_string()));
        assert_eq!(outcome(2, String::new()), Err("pending".to_string()));
        assert_eq!(outcome(3, String::new()), Err("no_product".to_string()));
        assert_eq!(outcome(4, String::new()), Err("nothing_to_restore".to_string()));
        assert_eq!(outcome(5, String::new()), Err("unsupported".to_string()));
        assert_eq!(outcome(9, "anything".into()), Err("store_failed".to_string()));
    }

    #[test]
    fn the_product_is_the_one_the_server_names() {
        let on = json!({ "appstore": { "product": " app.skipi.seafarer.chartering.monthly " } });
        assert_eq!(product_of(&on).as_deref(), Some("app.skipi.seafarer.chartering.monthly"));
        assert_eq!(product_of(&json!({ "appstore": { "product": null } })), None);
        assert_eq!(product_of(&json!({ "appstore": { "product": "" } })), None);
        assert_eq!(product_of(&json!({})), None);
    }

    #[test]
    fn an_offer_needs_a_price() {
        let offer = offer_of("p.monthly", r#"{"price":"$29.99","name":"Skipi Chartering"}"#);
        assert_eq!(offer, json!({ "product": "p.monthly", "price": "$29.99", "name": "Skipi Chartering" }));
        assert_eq!(offer_of("p.monthly", r#"{"name":"Skipi Chartering"}"#), json!({ "product": null }));
        assert_eq!(offer_of("p.monthly", "not json"), json!({ "product": null }));
    }

    #[test]
    fn off_the_iphone_the_store_sells_nothing() {
        if cfg!(target_os = "ios") {
            return;
        }
        assert_eq!(native::call(PURCHASE, "p.monthly").0, 5);
        let offer = tauri::async_runtime::block_on(store_offer()).unwrap();
        assert_eq!(offer, json!({ "product": null }));
    }
}
