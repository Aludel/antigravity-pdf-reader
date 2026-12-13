// Opt-in Antigravity adapter. Never submit a message or change the active application.
import AppKit
import ApplicationServices
import Carbon.HIToolbox

func stop(_ reason: String) -> Never {
    FileHandle.standardError.write(Data(reason.utf8))
    exit(1)
}
func value(_ element: AXUIElement, _ attr: String) -> CFTypeRef? {
    var result: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attr as CFString, &result) == .success else { return nil }
    return result
}
func element(_ root: AXUIElement, _ attr: String) -> AXUIElement? {
    guard let item = value(root, attr), CFGetTypeID(item) == AXUIElementGetTypeID() else { return nil }
    return (item as! AXUIElement)
}
func front() -> pid_t? {
    let app = NSWorkspace.shared.frontmostApplication
    return app?.bundleIdentifier == "com.google.antigravity" ? app?.processIdentifier : nil
}
func chatURL(_ item: AXUIElement, _ id: String) -> Bool {
    guard let url = value(item, kAXURLAttribute) as? URL else { return false }
    return ["localhost", "127.0.0.1"].contains(url.host ?? "") && url.path == "/c/" + id
}
func composer(_ root: AXUIElement, _ id: String) -> AXUIElement? {
    var todo = [(root, false)]
    var matches = [AXUIElement]()
    var remaining = 4000
    while let (item, inside) = todo.popLast() {
        remaining -= 1
        if remaining < 0 { return nil }
        let role = value(item, kAXRoleAttribute) as? String
        let inChat = role == "AXWebArea" ? chatURL(item, id) : inside
        if role == "AXWebArea" && !inChat { continue }
        if inChat && role == kAXTextAreaRole &&
            [kAXDescriptionAttribute, kAXTitleAttribute].contains(where: { value(item, $0) as? String == "Message input" }) {
            matches.append(item)
        }
        if let children = value(item, kAXChildrenAttribute) as? [AXUIElement] {
            todo.append(contentsOf: children.map { ($0, inChat) })
        }
    }
    return matches.count == 1 ? matches.first : nil
}
func belongs(_ input: AXUIElement, _ id: String) -> Bool {
    var current = input
    for _ in 0..<50 {
        guard let parent = element(current, kAXParentAttribute) else { return false }
        if value(parent, kAXRoleAttribute) as? String == "AXWebArea" { return chatURL(parent, id) }
        current = parent
    }
    return false
}

let args = CommandLine.arguments
guard (3...10).contains(args.count), UUID(uuidString: args[1]) != nil else { stop("Invalid target") }
let id = args[1]
guard let pid = front() else { stop("Keep Antigravity in front. 请将 Antigravity 保持在前台。") }
let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
guard AXIsProcessTrustedWithOptions(options) else { stop("Allow Accessibility and retry. 请授权辅助功能后重试。") }
let app = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(app, 1)
guard let window = element(app, kAXFocusedWindowAttribute),
      let input = composer(window, id), front() == pid, belongs(input, id) else {
    stop("Cannot uniquely identify Message input in this chat. 无法确认当前会话输入框。")
}
let images = args.dropFirst(2).map { path -> Data in
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
          data.starts(with: [137,80,78,71,13,10,26,10]) else { stop("Invalid PNG") }
    return data
}
func focused() -> Bool {
    guard front() == pid, let active = element(app, kAXFocusedWindowAttribute), CFEqual(window, active),
          let target = element(app, kAXFocusedUIElementAttribute), CFEqual(input, target),
          belongs(input, id) else { return false }
    if let range = value(input, kAXSelectedTextAttribute) as? String, !range.isEmpty { return false }
    return true
}
guard AXUIElementSetAttributeValue(input, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success else {
    stop("Cannot focus Message input. 无法聚焦输入框。")
}
Thread.sleep(forTimeInterval: 0.15)
let board = NSPasteboard.general
var version = board.changeCount
for image in images {
    guard focused(), board.changeCount == version,
          let down = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(kVK_ANSI_V), keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(kVK_ANSI_V), keyDown: false)
    else { stop("Target or clipboard changed. 请核对已挂载的图片。") }
    board.clearContents()
    guard board.setData(image, forType: .png) else { stop("Cannot write PNG") }
    version = board.changeCount
    guard focused(), board.changeCount == version else { stop("Focus changed. 请检查草稿。") }
    down.flags = .maskCommand
    up.flags = .maskCommand
    down.postToPid(pid)
    up.postToPid(pid)
    Thread.sleep(forTimeInterval: 0.65)
}
