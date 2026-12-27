import Capacitor
import CoreNFC
import CryptoKit
import Foundation

@objc(ULSANfcPlugin)
final class ULSANfcPlugin: CAPPlugin, CAPBridgedPlugin, NFCNDEFReaderSessionDelegate, NFCTagReaderSessionDelegate {
    let identifier = "ULSANfcPlugin"
    let jsName = "UlsaNfc"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "inspect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "write", returnType: CAPPluginReturnPromise),
    ]

    private enum Operation {
        case read
        case inspect
        case write(message: NFCNDEFMessage, expectedSnapshotToken: String)
    }

    private enum Settlement {
        case success([String: Any])
        case failure(message: String, code: String)
    }

    private var ndefSession: NFCNDEFReaderSession?
    private var tagSession: NFCTagReaderSession?
    private var pendingCall: CAPPluginCall?
    private var operation: Operation?
    private var settlement: Settlement?
    private var writeStarted = false

    @objc func read(_ call: CAPPluginCall) {
        begin(call, operation: .read)
    }

    @objc func inspect(_ call: CAPPluginCall) {
        begin(call, operation: .inspect)
    }

    @objc func write(_ call: CAPPluginCall) {
        guard let value = call.getString("url"),
              value.range(of: #"^https://ulsa-evo\.strvsn\.net/app/open#nfc=v2-(?!000000000000$|ffffffffffff$)[0-9a-f]{12}$"#, options: .regularExpression) != nil,
              let payload = NFCNDEFPayload.wellKnownTypeURIPayload(string: value) else {
            call.reject("NFCタグに書き込むURLが不正です", "INVALID_URL")
            return
        }
        guard let expectedSnapshotToken = call.getString("expectedSnapshotToken"),
              expectedSnapshotToken.range(of: #"^[0-9a-f]{64}$"#, options: .regularExpression) != nil else {
            call.reject("先にNFCタグの内容を確認してください", "NFC_INSPECTION_REQUIRED")
            return
        }
        begin(call, operation: .write(
            message: NFCNDEFMessage(records: [payload]),
            expectedSnapshotToken: expectedSnapshotToken
        ))
    }

    private func begin(_ call: CAPPluginCall, operation: Operation) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { call.reject("NFCを開始できません", "NFC_UNAVAILABLE"); return }
            guard NFCNDEFReaderSession.readingAvailable, !ProcessInfo.processInfo.isiOSAppOnMac else {
                call.reject("この端末はNFCタグの読取りに対応していません", "NFC_UNAVAILABLE")
                return
            }
            // Keep the session reserved until CoreNFC confirms invalidation.
            // Otherwise an old invalidation callback can cancel a newer call.
            guard self.pendingCall == nil, self.ndefSession == nil, self.tagSession == nil else {
                call.reject("NFC操作が進行中です", "NFC_BUSY")
                return
            }
            self.pendingCall = call
            self.operation = operation
            self.settlement = nil
            switch operation {
            case .read:
                let session = NFCNDEFReaderSession(delegate: self, queue: DispatchQueue.main,
                                                   invalidateAfterFirstRead: false)
                session.alertMessage = "ULSA EVOのNFCタグにiPhoneを近づけてください"
                self.ndefSession = session
                session.begin()
            case .inspect, .write:
                // NDEFReaderSession does not expose the stable MiFare UID needed to
                // bind inspection and write to the same physical tag.
                guard let session = NFCTagReaderSession(pollingOption: [.iso14443, .iso15693],
                                                        delegate: self, queue: DispatchQueue.main) else {
                    self.pendingCall = nil
                    self.operation = nil
                    call.reject("NFCタグ操作を開始できません", "NFC_UNAVAILABLE")
                    return
                }
                session.alertMessage = "ULSA EVOのNFCタグにiPhoneを近づけてください"
                if case .write = operation {
                    session.alertMessage = "確認した同じNFCタグにiPhoneを近づけてください"
                }
                self.tagSession = session
                session.begin()
            }
        }
    }

    func readerSession(_ session: NFCNDEFReaderSession, didDetectNDEFs messages: [NFCNDEFMessage]) {
        guard self.ndefSession === session, pendingCall != nil, settlement == nil else { return }
        if case .read = operation { finishRead(messages) }
    }

    func readerSession(_ session: NFCNDEFReaderSession, didDetect tags: [NFCNDEFTag]) {
        guard self.ndefSession === session, pendingCall != nil, settlement == nil else { return }
        guard tags.count == 1, let tag = tags.first else {
            session.alertMessage = "タグを1枚だけ近づけてください"
            session.restartPolling()
            return
        }
        session.connect(to: tag) { [weak self] error in
            self?.withActiveSession(session) { plugin in
                if let error { plugin.fail(error.localizedDescription, code: "NFC_CONNECT_FAILED"); return }
                switch plugin.operation {
                case .read:
                    plugin.readTag(tag, in: session)
                case .inspect, .write, nil:
                    break
                }
            }
        }
    }

    private func readTag(_ tag: NFCNDEFTag, in session: NFCNDEFReaderSession) {
        tag.readNDEF { [weak self] message, error in
            self?.withActiveSession(session) { plugin in
                if let error { plugin.fail(error.localizedDescription, code: "NFC_READ_FAILED"); return }
                plugin.finishRead(message.map { [$0] } ?? [])
            }
        }
    }

    func tagReaderSession(_ session: NFCTagReaderSession, didDetect tags: [NFCTag]) {
        guard self.tagSession === session, pendingCall != nil, settlement == nil else { return }
        guard tags.count == 1, let tag = tags.first else {
            session.alertMessage = "タグを1枚だけ近づけてください"
            session.restartPolling()
            return
        }
        let ndefTag: NFCNDEFTag
        let tagIdentifier: Data?
        switch tag {
        case .miFare(let miFareTag):
            ndefTag = miFareTag
            tagIdentifier = miFareTag.identifier.isEmpty ? nil : miFareTag.identifier
        case .iso15693(let isoTag):
            ndefTag = isoTag
            tagIdentifier = nil
        case .iso7816(let isoTag):
            ndefTag = isoTag
            tagIdentifier = nil
        case .feliCa(let feliCaTag):
            ndefTag = feliCaTag
            tagIdentifier = nil
        @unknown default:
            fail("この種類のNFCタグは対応していません", code: "NFC_UNSUPPORTED_TAG")
            return
        }
        session.connect(to: tag) { [weak self] error in
            self?.withActiveTagSession(session) { plugin in
                if let error { plugin.fail(error.localizedDescription, code: "NFC_CONNECT_FAILED"); return }
                switch plugin.operation {
                case .inspect:
                    plugin.inspectTag(ndefTag, in: session, tagIdentifier: tagIdentifier)
                case .write(let message, let expectedSnapshotToken):
                    plugin.writeTag(ndefTag, in: session, tagIdentifier: tagIdentifier,
                                    message: message, expectedSnapshotToken: expectedSnapshotToken)
                case .read, nil:
                    break
                }
            }
        }
    }

    func tagReaderSessionDidBecomeActive(_ session: NFCTagReaderSession) {}

    private func inspectTag(_ tag: NFCNDEFTag, in session: NFCTagReaderSession, tagIdentifier: Data?) {
        tag.queryNDEFStatus { [weak self] status, capacity, error in
            self?.withActiveTagSession(session) { plugin in
                if let error { plugin.fail(error.localizedDescription, code: "NFC_STATUS_FAILED"); return }
                if status == .notSupported {
                    plugin.resolve(plugin.inspectionResult(message: nil, status: status, capacity: capacity,
                                                           tagIdentifier: tagIdentifier))
                    return
                }
                tag.readNDEF { [weak self] message, error in
                    self?.withActiveTagSession(session) { plugin in
                        if let error { plugin.fail(error.localizedDescription, code: "NFC_READ_FAILED"); return }
                        plugin.resolve(plugin.inspectionResult(message: message, status: status, capacity: capacity,
                                                               tagIdentifier: tagIdentifier))
                    }
                }
            }
        }
    }

    private func writeTag(
        _ tag: NFCNDEFTag,
        in session: NFCTagReaderSession,
        tagIdentifier: Data?,
        message: NFCNDEFMessage,
        expectedSnapshotToken: String
    ) {
        guard let tagIdentifier else {
            fail("この種類のタグは個体確認付き書込みに対応していません", code: "NFC_TAG_ID_UNAVAILABLE")
            return
        }
        tag.queryNDEFStatus { [weak self] status, capacity, error in
            self?.withActiveTagSession(session) { plugin in
                if let error { plugin.fail(error.localizedDescription, code: "NFC_STATUS_FAILED"); return }
                guard status == .readWrite else {
                    plugin.fail("このタグは書き換えできません", code: "NFC_READ_ONLY")
                    return
                }
                guard capacity >= message.length else {
                    plugin.fail("タグの容量が不足しています", code: "NFC_CAPACITY")
                    return
                }
                tag.readNDEF { [weak self] currentMessage, error in
                    self?.withActiveTagSession(session) { plugin in
                        if let error { plugin.fail(error.localizedDescription, code: "NFC_READ_FAILED"); return }
                        guard plugin.snapshotToken(message: currentMessage, status: status, capacity: capacity,
                                                   tagIdentifier: tagIdentifier)
                                == expectedSnapshotToken else {
                            plugin.fail("確認時とNFCタグの個体または内容が異なります。もう一度確認してください", code: "NFC_TAG_CHANGED")
                            return
                        }
                        plugin.writeVerifiedMessage(message, to: tag, in: session)
                    }
                }
            }
        }
    }

    private func writeVerifiedMessage(_ message: NFCNDEFMessage, to tag: NFCNDEFTag, in session: NFCTagReaderSession) {
        writeStarted = true
        tag.writeNDEF(message) { [weak self] error in
            self?.withActiveTagSession(session) { plugin in
                if let error { plugin.fail(error.localizedDescription, code: "NFC_WRITE_FAILED"); return }
                // A completed write is not success until the same connected tag reads back as intended.
                tag.readNDEF { [weak self] readBack, error in
                    self?.withActiveTagSession(session) { plugin in
                        if let error { plugin.fail(error.localizedDescription, code: "NFC_VERIFY_FAILED"); return }
                        let intended = message.records.first?.wellKnownTypeURIPayload()?.absoluteString
                        let actual = readBack?.records.count == 1
                            ? readBack?.records[0].wellKnownTypeURIPayload()?.absoluteString
                            : nil
                        guard let intended, actual == intended else {
                            plugin.fail("タグの書込み内容を確認できませんでした", code: "NFC_VERIFY_FAILED")
                            return
                        }
                        plugin.resolve(["url": intended, "verified": true])
                    }
                }
            }
        }
    }

    private func inspectionResult(message: NFCNDEFMessage?, status: NFCNDEFStatus, capacity: Int,
                                  tagIdentifier: Data?) -> [String: Any] {
        let records = message?.records ?? []
        let currentUrl = records.count == 1 ? records[0].wellKnownTypeURIPayload()?.absoluteString : nil
        var result: [String: Any] = [
            "currentUrl": currentUrl as Any? ?? NSNull(),
            "recordCount": records.count,
            "writable": status == .readWrite,
            "capacityBytes": capacity,
            "writeSupported": tagIdentifier != nil,
        ]
        if let tagIdentifier {
            result["snapshotToken"] = snapshotToken(message: message, status: status, capacity: capacity,
                                                     tagIdentifier: tagIdentifier)
        }
        return result
    }

    // Covers the physical tag UID and every raw NDEF record, including non-URL records.
    private func snapshotToken(message: NFCNDEFMessage?, status: NFCNDEFStatus, capacity: Int,
                               tagIdentifier: Data) -> String {
        var bytes = Data("ULSA-EVO-NFC-SNAPSHOT-v2-MIFARE".utf8)
        appendLength(tagIdentifier.count, to: &bytes)
        bytes.append(tagIdentifier)
        appendLength(Int(status.rawValue), to: &bytes)
        appendLength(capacity, to: &bytes)
        let records = message?.records ?? []
        appendLength(records.count, to: &bytes)
        for record in records {
            appendLength(Int(record.typeNameFormat.rawValue), to: &bytes)
            for field in [record.type, record.identifier, record.payload] {
                appendLength(field.count, to: &bytes)
                bytes.append(field)
            }
        }
        return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    private func appendLength(_ value: Int, to data: inout Data) {
        let length = UInt32(value)
        data.append(UInt8(truncatingIfNeeded: length >> 24))
        data.append(UInt8(truncatingIfNeeded: length >> 16))
        data.append(UInt8(truncatingIfNeeded: length >> 8))
        data.append(UInt8(truncatingIfNeeded: length))
    }

    func readerSession(_ session: NFCNDEFReaderSession, didInvalidateWithError error: Error) {
        guard self.ndefSession === session else { return }
        ndefSession = nil
        completeSession(error: error)
    }

    func tagReaderSession(_ session: NFCTagReaderSession, didInvalidateWithError error: Error) {
        guard self.tagSession === session else { return }
        tagSession = nil
        completeSession(error: error)
    }

    private func completeSession(error: Error) {
        let call = pendingCall
        let completedOperation = settlement
        defer { writeStarted = false }
        pendingCall = nil
        operation = nil
        self.settlement = nil
        guard let call else { return }
        switch completedOperation {
        case .success(let result):
            call.resolve(result)
        case .failure(let message, let code):
            call.reject(message, code)
        case nil:
            let code = (error as? NFCReaderError)?.code
            if writeStarted {
                call.reject("書き込み結果を確認できません。タグの内容を確認してください。", "NFC_WRITE_UNCONFIRMED")
            } else if code == .readerSessionInvalidationErrorUserCanceled {
                call.reject("キャンセルしました", "NFC_USER_CANCELLED")
            } else if code == .readerSessionInvalidationErrorSessionTimeout {
                call.reject("時間内にタグを読み取れませんでした。もう一度お試しください。", "NFC_TIMEOUT")
            } else {
                call.reject("NFC操作が中断されました。もう一度お試しください。", "NFC_INTERRUPTED")
            }
        }
    }

    private func withActiveSession(_ session: NFCNDEFReaderSession, _ action: @escaping (ULSANfcPlugin) -> Void) {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.ndefSession === session, self.pendingCall != nil, self.settlement == nil else { return }
            action(self)
        }
    }

    private func withActiveTagSession(_ session: NFCTagReaderSession, _ action: @escaping (ULSANfcPlugin) -> Void) {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.tagSession === session, self.pendingCall != nil, self.settlement == nil else { return }
            action(self)
        }
    }

    private func finishRead(_ messages: [NFCNDEFMessage]) {
        guard messages.count == 1, messages[0].records.count == 1,
              let url = messages[0].records[0].wellKnownTypeURIPayload()?.absoluteString else {
            fail("URLが1件だけ記録されたNFCタグを使用してください", code: "NFC_INVALID_TAG")
            return
        }
        resolve(["url": url])
    }

    private func resolve(_ result: [String: Any]) {
        guard pendingCall != nil, settlement == nil else { return }
        settlement = .success(result)
        ndefSession?.invalidate()
        tagSession?.invalidate()
    }

    private func fail(_ message: String, code: String) {
        guard pendingCall != nil, settlement == nil else { return }
        settlement = .failure(message: message, code: code)
        ndefSession?.invalidate(errorMessage: message)
        tagSession?.invalidate(errorMessage: message)
    }
}
