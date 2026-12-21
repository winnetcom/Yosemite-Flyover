import Foundation
import UniformTypeIdentifiers
import WebKit

/// Serves files from `Bundle.main/WebBundle` over the custom `app://` scheme
/// so absolute `/terrain/...` fetches and ES modules work fully offline.
final class BundleSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "app"
    static let host = "yosemite"
    static let startURL = URL(string: "\(scheme)://\(host)/index.html")!

    private var activeTasks = [ObjectIdentifier: URLSessionDataTask]()

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let requestURL = urlSchemeTask.request.url
        guard let requestURL else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }

        let path = Self.normalizedPath(from: requestURL)
        guard let fileURL = Self.fileURL(forWebPath: path) else {
            respondNotFound(to: urlSchemeTask, url: requestURL)
            return
        }

        do {
            let data = try Data(contentsOf: fileURL)
            let mime = Self.mimeType(for: fileURL)
            let isText = mime.hasPrefix("text/") || mime.contains("javascript") || mime.contains("json")
            var headers: [String: String] = [
                "Content-Type": isText ? "\(mime); charset=utf-8" : mime,
                "Content-Length": "\(data.count)",
                "Access-Control-Allow-Origin": "*",
                "Cache-Control": "no-cache",
            ]
            // Help WebKit treat ES modules / fetch as same-origin assets.
            if mime.contains("javascript") {
                headers["Content-Type"] = "\(mime); charset=utf-8"
            }
            let response = HTTPURLResponse(
                url: requestURL,
                statusCode: 200,
                httpVersion: "HTTP/1.1",
                headerFields: headers
            )!
            urlSchemeTask.didReceive(response)
            urlSchemeTask.didReceive(data)
            urlSchemeTask.didFinish()
        } catch {
            urlSchemeTask.didFailWithError(error)
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        let id = ObjectIdentifier(urlSchemeTask)
        activeTasks[id]?.cancel()
        activeTasks[id] = nil
    }

    private func respondNotFound(to task: WKURLSchemeTask, url: URL) {
        let body = Data("Not Found".utf8)
        let response = HTTPURLResponse(
            url: url,
            statusCode: 404,
            httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": "text/plain; charset=utf-8",
                "Content-Length": "\(body.count)",
            ]
        )!
        task.didReceive(response)
        task.didReceive(body)
        task.didFinish()
    }

    /// Map `app://yosemite/terrain/elev.bin` → `/terrain/elev.bin`.
    static func normalizedPath(from url: URL) -> String {
        var path = url.path
        if path.isEmpty || path == "/" {
            return "/index.html"
        }
        if path.hasSuffix("/") {
            path += "index.html"
        }
        return path
    }

    static func fileURL(forWebPath path: String) -> URL? {
        guard let root = Bundle.main.resourceURL?.appendingPathComponent("WebBundle", isDirectory: true) else {
            return nil
        }
        let relative = path.hasPrefix("/") ? String(path.dropFirst()) : path
        let candidate = root.appendingPathComponent(relative)
        let standardized = candidate.standardizedFileURL
        let rootStandard = root.standardizedFileURL.path
        guard standardized.path.hasPrefix(rootStandard) else {
            return nil
        }
        guard FileManager.default.fileExists(atPath: standardized.path) else {
            return nil
        }
        return standardized
    }

    static func mimeType(for fileURL: URL) -> String {
        switch fileURL.pathExtension.lowercased() {
        case "html", "htm":
            return "text/html"
        case "js", "mjs":
            return "application/javascript"
        case "css":
            return "text/css"
        case "json":
            return "application/json"
        case "bin":
            return "application/octet-stream"
        case "jpg", "jpeg":
            return "image/jpeg"
        case "png":
            return "image/png"
        case "svg":
            return "image/svg+xml"
        case "wasm":
            return "application/wasm"
        case "map":
            return "application/json"
        case "woff":
            return "font/woff"
        case "woff2":
            return "font/woff2"
        default:
            if let type = UTType(filenameExtension: fileURL.pathExtension),
               let mime = type.preferredMIMEType
            {
                return mime
            }
            return "application/octet-stream"
        }
    }
}
