import Foundation
import Security

enum GatewayError: Error {
    case unauthorized
    case geminiKeyMissing
    case mintRejected
    case unreachable
    case invalidResponse
    case commandRejected(String)
}

enum SendIMessage {
    static let functionName = "send_imessage"
    static let command = "messages.send"

    static func requestKey(callID: String) -> String {
        MacPing.requestKey(callID: callID)
    }
}

enum OpenRequest {
    static let functionName = "open_request"
    static let command = "open.request"

    static func requestKey(callID: String) -> String {
        MacPing.requestKey(callID: callID)
    }
}

enum CreateCalendarEvent {
    static let functionName = "create_calendar_event"
    static let command = "calendar.create"

    static func requestKey(callID: String) -> String {
        MacPing.requestKey(callID: callID)
    }
}

enum MacPing {
    static let functionName = "mac_ping"
    static let command = "test.ping"

    /// Stable gateway key for one Gemini function-call id. Retries reuse it.
    static func requestKey(callID: String) -> String {
        var cleaned = ""
        for scalar in callID.unicodeScalars {
            let ok = (scalar >= "A" && scalar <= "Z")
                || (scalar >= "a" && scalar <= "z")
                || (scalar >= "0" && scalar <= "9")
                || scalar == "." || scalar == "_" || scalar == ":" || scalar == "-"
            cleaned.append(ok ? Character(scalar) : "-")
        }
        let suffix = cleaned.isEmpty ? "call" : cleaned
        let base = "live:" + suffix
        if base.count <= 128 { return base }
        var hash: UInt32 = 2166136261
        for byte in callID.utf8 {
            hash ^= UInt32(byte)
            hash = hash &* 16777619
        }
        let digest = String(hash, radix: 16)
        let keep = 128 - digest.count - 1
        return String(base.prefix(keep)) + "-" + digest
    }
}

struct GatewayJob {
    let id: String
    let status: String
    let result: Any?
    let error: String?
    let executionCount: Int

    var isTerminal: Bool {
        switch status {
        case "completed", "failed", "cancelled", "interrupted":
            return true
        default:
            return false
        }
    }

    var resultLine: String {
        guard let object = result as? [String: Any] else { return "No result field." }
        if object["accepted"] as? Bool == true {
            return "Messages accepted the request. That does not mean the other person received it."
        }
        if object["created"] as? Bool == true {
            let title = object["title"] as? String ?? "the event"
            return "Calendar created \(title)."
        }
        if object["pong"] as? Bool == true { return "Result: pong true." }
        if object["pong"] as? Bool == false { return "Result: pong false." }
        return "Result did not include pong."
    }

    static func parse(envelope: Any) -> GatewayJob? {
        guard let root = envelope as? [String: Any],
              let job = root["job"] as? [String: Any],
              let id = job["id"] as? String,
              let status = job["status"] as? String,
              let executionCount = job["executionCount"] as? Int else { return nil }
        let rawResult = job["result"]
        let result: Any? = (rawResult == nil || rawResult is NSNull) ? nil : rawResult
        let error = job["error"] as? String
        return GatewayJob(id: id, status: status, result: result, error: error, executionCount: executionCount)
    }
}

enum GatewayKeychain {
    private static let service = "labs.cares.QSiriPrototype"
    private static let account = "gateway-bearer"

    static func load() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func save(_ value: String) {
        delete()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        SecItemAdd(query as CFDictionary, nil)
    }

    static func delete() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}

final class GatewayEndpoint {
    let base: URL
    private let bearer: String
    private let session: URLSession
    private let redirectBlocker: RedirectBlocker

    init?(urlString: String, bearer: String) {
        let trimmedURL = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedBearer = bearer.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmedBearer.count >= 16,
              let url = URL(string: trimmedURL),
              let scheme = url.scheme?.lowercased(),
              scheme == "https" || scheme == "http",
              url.host != nil else { return nil }
        self.base = url
        self.bearer = trimmedBearer
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 10
        configuration.waitsForConnectivity = false
        let blocker = RedirectBlocker()
        self.redirectBlocker = blocker
        self.session = URLSession(configuration: configuration, delegate: blocker, delegateQueue: nil)
    }

    deinit {
        session.finishTasksAndInvalidate()
    }

    func mintLiveToken(model: String) async throws -> String {
        let (status, payload) = try await send(method: "POST", path: "/v1/live-token", body: ["model": model])
        guard status == 201,
              let object = payload as? [String: Any],
              let token = object["token"] as? String,
              token.hasPrefix("auth_tokens/") else {
            throw failure(status: status, payload: payload, mint: true)
        }
        return token
    }

    /// Submits one confirmed iMessage. The same request key always returns the original job.
    func runSend(requestKey: String, recipient: String, text: String) async throws -> GatewayJob {
        let job: GatewayJob
        do {
            job = try await submitSend(requestKey: requestKey, recipient: recipient, text: text)
        } catch GatewayError.unreachable {
            job = try await submitSend(requestKey: requestKey, recipient: recipient, text: text)
        }
        return try await poll(job)
    }

    /// Submits one confirmed calendar event. The same request key always returns the original job.
    func runCreate(requestKey: String, title: String, start: String, end: String) async throws -> GatewayJob {
        let job: GatewayJob
        do {
            job = try await submitCreate(requestKey: requestKey, title: title, start: start, end: end)
        } catch GatewayError.unreachable {
            job = try await submitCreate(requestKey: requestKey, title: title, start: start, end: end)
        }
        return try await poll(job)
    }

    /// Submits one open-ended request. The same request key always returns the original job.
    func runOpen(requestKey: String, text: String) async throws -> GatewayJob {
        let job: GatewayJob
        do {
            job = try await submitOpen(requestKey: requestKey, text: text)
        } catch GatewayError.unreachable {
            job = try await submitOpen(requestKey: requestKey, text: text)
        }
        return try await poll(job, seconds: 180)
    }

    /// Submits test.ping. The same request key always returns the original job.
    func runPing(requestKey: String) async throws -> GatewayJob {
        let job: GatewayJob
        do {
            job = try await submitPing(requestKey: requestKey)
        } catch GatewayError.unreachable {
            job = try await submitPing(requestKey: requestKey)
        }
        return try await poll(job)
    }

    private func submitSend(requestKey: String, recipient: String, text: String) async throws -> GatewayJob {
        let (status, payload) = try await send(
            method: "POST",
            path: "/v1/commands",
            body: [
                "key": requestKey,
                "command": SendIMessage.command,
                "args": [
                    "recipient": recipient,
                    "text": text,
                    "confirmed": true,
                ],
            ]
        )
        guard status == 200 || status == 201, let job = GatewayJob.parse(envelope: payload) else {
            throw failure(status: status, payload: payload, mint: false)
        }
        return job
    }

    private func submitCreate(requestKey: String, title: String, start: String, end: String) async throws -> GatewayJob {
        let (status, payload) = try await send(
            method: "POST",
            path: "/v1/commands",
            body: [
                "key": requestKey,
                "command": CreateCalendarEvent.command,
                "args": [
                    "title": title,
                    "start": start,
                    "end": end,
                    "confirmed": true,
                ],
            ]
        )
        guard status == 200 || status == 201, let job = GatewayJob.parse(envelope: payload) else {
            throw failure(status: status, payload: payload, mint: false)
        }
        return job
    }

    private func submitOpen(requestKey: String, text: String) async throws -> GatewayJob {
        let (status, payload) = try await send(
            method: "POST",
            path: "/v1/commands",
            body: [
                "key": requestKey,
                "command": OpenRequest.command,
                "args": ["text": text],
            ]
        )
        guard status == 200 || status == 201, let job = GatewayJob.parse(envelope: payload) else {
            throw failure(status: status, payload: payload, mint: false)
        }
        return job
    }

    private func submitPing(requestKey: String) async throws -> GatewayJob {
        let (status, payload) = try await send(
            method: "POST",
            path: "/v1/commands",
            body: ["key": requestKey, "command": MacPing.command, "args": [String: String]()]
        )
        guard status == 200 || status == 201, let job = GatewayJob.parse(envelope: payload) else {
            throw failure(status: status, payload: payload, mint: false)
        }
        return job
    }

    private func poll(_ initial: GatewayJob, seconds: Int = 30) async throws -> GatewayJob {
        var job = initial
        let deadline = ContinuousClock.now.advanced(by: .seconds(seconds))
        while !job.isTerminal, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(200))
            do {
                job = try await fetchJob(id: job.id)
            } catch GatewayError.unreachable {
                job = try await fetchJob(id: job.id)
            }
        }
        return job
    }

    private func fetchJob(id: String) async throws -> GatewayJob {
        let (status, payload) = try await send(method: "GET", path: "/v1/jobs/\(id)", body: nil)
        guard status == 200, let job = GatewayJob.parse(envelope: payload) else {
            throw failure(status: status, payload: payload, mint: false)
        }
        return job
    }

    private func send(method: String, path: String, body: [String: Any]?) async throws -> (Int, Any) {
        guard let url = endpoint(path) else { throw GatewayError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw GatewayError.unreachable
        }
        guard let http = response as? HTTPURLResponse else { throw GatewayError.invalidResponse }
        if data.isEmpty { return (http.statusCode, [String: Any]()) }
        guard let payload = try? JSONSerialization.jsonObject(with: data) else { throw GatewayError.invalidResponse }
        return (http.statusCode, payload)
    }

    private func endpoint(_ path: String) -> URL? {
        var root = base.absoluteString
        while root.hasSuffix("/") { root.removeLast() }
        return URL(string: root + path)
    }

    private func failure(status: Int, payload: Any, mint: Bool) -> GatewayError {
        if status == 401 { return .unauthorized }
        if mint, status == 503 { return .geminiKeyMissing }
        let message = (payload as? [String: Any])?["error"] as? String ?? ""
        if message.localizedCaseInsensitiveContains("not configured") { return .geminiKeyMissing }
        if !mint, status == 400, !message.isEmpty { return .commandRejected(message) }
        if mint { return .mintRejected }
        return .invalidResponse
    }
}

private final class RedirectBlocker: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

actor WebSocketSender {
    private let task: URLSessionWebSocketTask

    init(task: URLSessionWebSocketTask) {
        self.task = task
    }

    func send(_ object: [String: Any]) async throws {
        let data = try JSONSerialization.data(withJSONObject: object)
        try await task.send(.string(String(decoding: data, as: UTF8.self)))
    }
}
