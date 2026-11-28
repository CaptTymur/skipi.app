// Paying for the «Фрахтование» workplace through the App Store (tasks/035, case 314).
//
// StoreKit 2 has no Objective-C face, so this one file is Swift. It knows nothing of Skipi
// accounts and never goes to the network on its own: it sells or finds the subscription and
// hands the record signed by Apple back to Rust (`src-tauri/src/commands/store.rs`), which
// carries it to the Skipi server.
//
// One entry point, `skipi_store_call(action, product, ctx, done)`:
//   action 0 — describe the product: `{"price": "...", "name": "..."}`;
//   action 1 — buy it: the signed transaction (JWS);
//   action 2 — restore: the signed transaction of the subscription this Apple ID has.
// `done(ctx, code, text)` is called exactly once. Codes: 0 ok, 1 the user cancelled,
// 2 waiting for approval (Ask to Buy), 3 the store does not know the product, 4 nothing to
// restore, 5 this iOS has no StoreKit 2 (below 15), 9 anything else.

import Foundation
import StoreKit

public typealias SkipiStoreDone = @convention(c) (UnsafeMutableRawPointer?, Int32, UnsafePointer<CChar>?) -> Void

@_cdecl("skipi_store_call")
public func skipiStoreCall(
    _ action: Int32,
    _ product: UnsafePointer<CChar>?,
    _ ctx: UnsafeMutableRawPointer?,
    _ done: SkipiStoreDone
) {
    let id = product.map { String(cString: $0) } ?? ""
    let ctxBits = UInt(bitPattern: ctx)
    let answer: @Sendable (Int32, String) -> Void = { code, text in
        text.withCString { done(UnsafeMutableRawPointer(bitPattern: ctxBits), code, $0) }
    }
    guard #available(iOS 15.0, *) else {
        answer(5, "")
        return
    }
    Task {
        do {
            switch action {
            case 0: try await SkipiStore.describe(id, answer)
            case 1: try await SkipiStore.buy(id, answer)
            case 2: await SkipiStore.restore(id, answer)
            default: answer(9, "")
            }
        } catch {
            answer(9, error.localizedDescription)
        }
    }
}

@available(iOS 15.0, *)
private enum SkipiStore {
    static func find(_ id: String) async throws -> Product? {
        try await Product.products(for: [id]).first
    }

    static func describe(_ id: String, _ answer: (Int32, String) -> Void) async throws {
        guard let product = try await find(id) else {
            answer(3, "")
            return
        }
        let info = ["price": product.displayPrice, "name": product.displayName]
        let data = try JSONSerialization.data(withJSONObject: info)
        answer(0, String(data: data, encoding: .utf8) ?? "")
    }

    static func buy(_ id: String, _ answer: (Int32, String) -> Void) async throws {
        guard let product = try await find(id) else {
            answer(3, "")
            return
        }
        switch try await product.purchase() {
        case .success(let verification):
            guard case .verified(let transaction) = verification else {
                answer(9, "")
                return
            }
            let signed = verification.jwsRepresentation
            await transaction.finish()
            answer(0, signed)
        case .userCancelled:
            answer(1, "")
        case .pending:
            answer(2, "")
        @unknown default:
            answer(9, "")
        }
    }

    static func restore(_ id: String, _ answer: (Int32, String) -> Void) async {
        // Asks the App Store for this Apple ID's purchases (may ask the user to sign in);
        // a refusal there still leaves what the phone already knows.
        try? await AppStore.sync()
        for await verification in Transaction.currentEntitlements {
            if case .verified(let transaction) = verification, transaction.productID == id {
                answer(0, verification.jwsRepresentation)
                return
            }
        }
        answer(4, "")
    }
}
