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

enum CreateNote {
    static let functionName = "create_note"
    static let command = "notes.create"

    static func requestKey(callID: String) -> String {
        MacPing.requestKey(callID: callID)
    }
}

enum CreateReminder {
    static let functionName = "create_reminder"
    static let command = "reminders.create"

    static func requestKey(callID: String) -> String {
        MacPing.requestKey(callID: callID)
    }
}

enum SendMail {
    static let functionName = "send_mail"
    static let command = "mail.send"

    static func requestKey(callID: String) -> String {
        MacPing.requestKey(callID: callID)
    }
}

enum OpenList {
    static let functionName = "list_open_requests"
}

struct ListedOpenRequest {
    let id: String
    let summary: String

    static func parse(envelope: Any) -> [ListedOpenRequest]? {
        guard let root = envelope as? [String: Any],
              let rows = root["requests"] as? [[String: Any]] else { return nil }
        return rows.compactMap { row in
            guard let id = row["id"] as? String,
                  let summary = row["summary"] as? String,
                  !id.isEmpty, !summary.isEmpty else { return nil }
            return ListedOpenRequest(id: id, summary: summary)
        }
    }
}

enum OpenStop {
    static let functionName = "stop_request"
    static let stoppedLine = "The request was stopped."
    static let idleLine = "Nothing is running."
}

enum OpenResume {
    /// A lost check is not a failed job. The same id is read again.
    static let uncheckedLine = "The same request is still open. The Mac could not be checked just now."
    /// Starts the text turn that carries a result from an earlier voice session. The model is told it is not the user.
    static let updatePrefix = "Mac update:"
}

/// Every open-request id the phone still has, oldest first. It survives a new voice session.
enum OpenJobStore {
    private static let key = "qsiri.open.job.ids"
    /// Earlier builds kept one id here. It is read once into the list.
    private static let singleKey = "qsiri.open.job.id"

    static func load() -> [String] {
        let defaults = UserDefaults.standard
        var ids = (defaults.stringArray(forKey: key) ?? [])
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        if let single = defaults.string(forKey: singleKey)?.trimmingCharacters(in: .whitespacesAndNewlines),
           !single.isEmpty {
            if !ids.contains(single) { ids.insert(single, at: 0) }
            defaults.set(ids, forKey: key)
            defaults.removeObject(forKey: singleKey)
        }
        var seen = Set<String>()
        return ids.filter { seen.insert($0).inserted }
    }

    static func add(_ id: String) {
        let value = id.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return }
        var ids = load()
        guard !ids.contains(value) else { return }
        ids.append(value)
        UserDefaults.standard.set(ids, forKey: key)
    }

    static func remove(_ id: String) {
        let ids = load().filter { $0 != id }
        UserDefaults.standard.set(ids, forKey: key)
    }

    static func contains(_ id: String) -> Bool {
        load().contains(id)
    }
}

enum CurrentWeather {
    static let functionName = "current_weather"
    static let command = "weather.current"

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

/// The worker's own status line for a running job, plus a step or percent only when the worker sent one.
struct GatewayProgress: Equatable {
    let line: String
    let step: String?
    let percent: Double?

    /// The gateway stores progress as JSON text: `{"kind":"progress","line":…,"step"?:"2/5","percent"?:40}`.
    static func parse(_ raw: Any?) -> GatewayProgress? {
        guard let text = raw as? String,
              let object = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any],
              object["kind"] as? String == "progress",
              let rawLine = object["line"] as? String else { return nil }
        let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !line.isEmpty, line.count <= 80 else { return nil }
        var step: String?
        if let value = object["step"] as? String {
            let parts = value.split(separator: "/")
            if parts.count == 2, let current = Int(parts[0]), let total = Int(parts[1]),
               current >= 1, current <= total {
                step = value
            }
        }
        var percent: Double?
        if let value = object["percent"] as? NSNumber,
           CFGetTypeID(value) != CFBooleanGetTypeID(),
           value.doubleValue >= 0, value.doubleValue <= 100 {
            percent = value.doubleValue
        }
        return GatewayProgress(line: line, step: step, percent: percent)
    }

    var summary: String {
        var text = line
        if let step {
            let parts = step.split(separator: "/")
            text += ", step \(parts[0]) of \(parts[1])"
        }
        if let percent {
            let rounded = percent.rounded()
            text += abs(percent - rounded) < 0.05 ? ", \(Int(rounded)) percent" : String(format: ", %.1f percent", percent)
        }
        return text
    }

    var payload: [String: Any] {
        var object: [String: Any] = ["line": line]
        if let step { object["step"] = step }
        if let percent { object["percent"] = percent }
        return object
    }
}

struct GatewayJob {
    let id: String
    let command: String?
    let status: String
    let result: Any?
    let error: String?
    let executionCount: Int
    /// Only set while the job is not terminal. A finished job's last progress line is not its result.
    let progress: GatewayProgress?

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
            if command == SendMail.command {
                let who = object["recipient"] as? String ?? "that person"
                let subject = object["subject"] as? String ?? ""
                if subject.isEmpty {
                    return "Mail accepted the request for \(who). That does not mean it was received."
                }
                return "Mail accepted the request for \(who), subject \(subject). That does not mean it was received."
            }
            return "Messages accepted the request. That does not mean the other person received it."
        }
        if object["created"] as? Bool == true {
            let title = object["title"] as? String ?? "the item"
            if command == CreateNote.command {
                return "Notes created \(title)."
            }
            if command == CreateReminder.command {
                if let when = object["when"] as? String, !when.isEmpty {
                    return "Reminders created \(title) for \(when)."
                }
                return "Reminders created \(title)."
            }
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
        let command = job["command"] as? String
        let parsed = GatewayJob(id: id, command: command, status: status, result: result, error: error,
                                executionCount: executionCount, progress: nil)
        guard !parsed.isTerminal else { return parsed }
        return GatewayJob(id: id, command: command, status: status, result: result, error: error,
                          executionCount: executionCount, progress: GatewayProgress.parse(job["progress"]))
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

    /// Submits one confirmed note. The same request key always returns the original job.
    func runNote(requestKey: String, title: String, text: String) async throws -> GatewayJob {
        let job: GatewayJob
        do {
            job = try await submitNote(requestKey: requestKey, title: title, text: text)
        } catch GatewayError.unreachable {
            job = try await submitNote(requestKey: requestKey, title: title, text: text)
        }
        return try await poll(job, seconds: 45)
    }

    /// Submits one confirmed reminder. The same request key always returns the original job.
    func runReminder(requestKey: String, title: String, when: String) async throws -> GatewayJob {
        let job: GatewayJob
        do {
            job = try await submitReminder(requestKey: requestKey, title: title, when: when)
        } catch GatewayError.unreachable {
            job = try await submitReminder(requestKey: requestKey, title: title, when: when)
        }
        return try await poll(job, seconds: 45)
    }

    /// Submits one confirmed email. The same request key always returns the original job.
    func runMail(requestKey: String, recipient: String, subject: String, text: String) async throws -> GatewayJob {
        let job: GatewayJob
        do {
            job = try await submitMail(requestKey: requestKey, recipient: recipient, subject: subject, text: text)
        } catch GatewayError.unreachable {
            job = try await submitMail(requestKey: requestKey, recipient: recipient, subject: subject, text: text)
        }
        return try await poll(job, seconds: 45)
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

    /// Every open request still queued, running, or stopping. This does not submit words.
    func listOpenRequests() async throws -> [ListedOpenRequest] {
        let (status, payload) = try await send(method: "GET", path: "/v1/open-requests", body: nil)
        guard status == 200, let requests = ListedOpenRequest.parse(envelope: payload) else {
            throw failure(status: status, payload: payload, mint: false)
        }
        return requests
    }

    /// Reads one job by the id the phone already has. This does not submit words.
    /// A lost connection is checked again with that same id.
    func readJob(id: String) async throws -> GatewayJob {
        do {
            return try await fetchJob(id: id)
        } catch GatewayError.unreachable {
            return try await fetchJob(id: id)
        }
    }

    /// Submits one open-ended request, or reads `resumeJobID` when the phone already has it.
    /// The resume path does not submit the words. `onAccepted` runs once the job id exists,
    /// before the poll. `onProgress` runs on every poll that still finds the job running
    /// with a worker status line.
    func runOpen(
        requestKey: String,
        text: String,
        resumeJobID: String? = nil,
        onAccepted: ((GatewayJob) async -> Void)? = nil,
        onProgress: ((GatewayProgress) async -> Void)? = nil
    ) async throws -> GatewayJob {
        if let resumeJobID {
            let job = try await readJob(id: resumeJobID)
            if let onAccepted { await onAccepted(job) }
            if job.isTerminal { return job }
            return try await poll(job, seconds: 180, onProgress: onProgress, sameJobOnLoss: true)
        }
        let job = try await submitOpenKeepingCount(requestKey: requestKey, text: text)
        if let onAccepted { await onAccepted(job) }
        if job.isTerminal { return job }
        return try await poll(job, seconds: 180, onProgress: onProgress, sameJobOnLoss: true)
    }

    /// Cancels one open request. The same id stops once on the Mac. A finished job is left alone.
    func stopOpen(id: String) async throws -> GatewayJob {
        let (status, payload) = try await send(
            method: "POST",
            path: "/v1/open-requests/\(id)/cancel",
            body: [:]
        )
        guard status == 200, let job = GatewayJob.parse(envelope: payload) else {
            throw failure(status: status, payload: payload, mint: false)
        }
        if job.isTerminal { return job }
        return try await poll(job, seconds: 10)
    }

    /// Submits weather.current. The same request key always returns the original job.
    func runWeather(requestKey: String, location: String) async throws -> GatewayJob {
        let job: GatewayJob
        do {
            job = try await submitWeather(requestKey: requestKey, location: location)
        } catch GatewayError.unreachable {
            job = try await submitWeather(requestKey: requestKey, location: location)
        }
        return try await poll(job)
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

    private func submitNote(requestKey: String, title: String, text: String) async throws -> GatewayJob {
        let (status, payload) = try await send(
            method: "POST",
            path: "/v1/commands",
            body: [
                "key": requestKey,
                "command": CreateNote.command,
                "args": [
                    "title": title,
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

    private func submitReminder(requestKey: String, title: String, when: String) async throws -> GatewayJob {
        var args: [String: Any] = [
            "title": title,
            "confirmed": true,
        ]
        if !when.isEmpty { args["when"] = when }
        let (status, payload) = try await send(
            method: "POST",
            path: "/v1/commands",
            body: [
                "key": requestKey,
                "command": CreateReminder.command,
                "args": args,
            ]
        )
        guard status == 200 || status == 201, let job = GatewayJob.parse(envelope: payload) else {
            throw failure(status: status, payload: payload, mint: false)
        }
        return job
    }

    private func submitMail(requestKey: String, recipient: String, subject: String, text: String) async throws -> GatewayJob {
        let (status, payload) = try await send(
            method: "POST",
            path: "/v1/commands",
            body: [
                "key": requestKey,
                "command": SendMail.command,
                "args": [
                    "recipient": recipient,
                    "subject": subject,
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

    /// Posts once. If that response is lost, the next check reads the same key and does not post the words again.
    /// A second post happens only when the Mac has no job for the key.
    private func submitOpenKeepingCount(requestKey: String, text: String) async throws -> GatewayJob {
        do {
            return try await submitOpen(requestKey: requestKey, text: text)
        } catch GatewayError.unreachable {
            if let existing = try? await fetchJobByKey(requestKey) {
                return existing
            }
            return try await submitOpen(requestKey: requestKey, text: text)
        }
    }

    private func submitWeather(requestKey: String, location: String) async throws -> GatewayJob {
        let (status, payload) = try await send(
            method: "POST",
            path: "/v1/commands",
            body: [
                "key": requestKey,
                "command": CurrentWeather.command,
                "args": ["location": location],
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

    private func poll(
        _ initial: GatewayJob,
        seconds: Int = 30,
        onProgress: ((GatewayProgress) async -> Void)? = nil,
        sameJobOnLoss: Bool = false
    ) async throws -> GatewayJob {
        var job = initial
        let deadline = ContinuousClock.now.advanced(by: .seconds(seconds))
        while !job.isTerminal, ContinuousClock.now < deadline {
            if let onProgress, let progress = job.progress { await onProgress(progress) }
            try await Task.sleep(for: .milliseconds(200))
            do {
                job = try await fetchJob(id: job.id)
            } catch GatewayError.unreachable {
                if sameJobOnLoss { continue }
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

    private func fetchJobByKey(_ requestKey: String) async throws -> GatewayJob {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "+&=?#")
        let encoded = requestKey.addingPercentEncoding(withAllowedCharacters: allowed) ?? requestKey
        let (status, payload) = try await send(method: "GET", path: "/v1/jobs?requestKey=\(encoded)", body: nil)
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
