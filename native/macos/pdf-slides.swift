import AppKit
import Foundation
import PDFKit

guard CommandLine.arguments.count >= 3 else {
    fputs("Usage: briefroom-pdf <input.pdf> <output-dir>\n", stderr)
    exit(2)
}

let inputUrl = URL(fileURLWithPath: CommandLine.arguments[1])
let outDir = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

guard let doc = PDFDocument(url: inputUrl) else {
    fputs("Could not open PDF document.\n", stderr)
    exit(1)
}

let count = min(doc.pageCount, 40)
var results: [[String: Any]] = []
let targetW: CGFloat = 1280
let targetH: CGFloat = 720

for index in 0..<count {
    guard let page = doc.page(at: index) else { continue }
    let bounds = page.bounds(for: .mediaBox)
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: Int(targetW),
        pixelsHigh: Int(targetH),
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    )!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSColor.white.setFill()
    NSRect(x: 0, y: 0, width: targetW, height: targetH).fill()

    if bounds.width > 0 && bounds.height > 0 {
        let scale = min(targetW / bounds.width, targetH / bounds.height)
        let drawW = bounds.width * scale
        let drawH = bounds.height * scale
        let offsetX = (targetW - drawW) / 2
        let offsetY = (targetH - drawH) / 2
        if let ctx = NSGraphicsContext.current?.cgContext {
            ctx.saveGState()
            ctx.translateBy(x: offsetX, y: offsetY)
            ctx.scaleBy(x: scale, y: scale)
            ctx.translateBy(x: -bounds.minX, y: -bounds.minY)
            page.draw(with: .mediaBox, to: ctx)
            ctx.restoreGState()
        }
    }
    NSGraphicsContext.restoreGraphicsState()

    guard let png = rep.representation(using: .png, properties: [:]) else { continue }
    let name = String(format: "slide-%03d.png", index + 1)
    try png.write(to: outDir.appendingPathComponent(name), options: .atomic)
    let rawText = (page.string ?? "").replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
    let title = rawText.split(separator: ".").first.map { String($0.prefix(80)) } ?? "Slide \(index + 1)"
    results.append([
        "index": index + 1,
        "file": name,
        "title": title.isEmpty ? "Slide \(index + 1)" : title,
        "text": String(rawText.prefix(1200))
    ])
}

let json = try JSONSerialization.data(withJSONObject: results, options: [])
FileHandle.standardOutput.write(json)
