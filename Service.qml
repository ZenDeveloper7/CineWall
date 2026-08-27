// Shared singleton: FrameThrower discovery, TMDB 4K downloads, and Omarchy integration.
import QtQuick
import Quickshell
import Quickshell.Io

Item {
  id: root

  property var shell: null
  property var manifest: null
  property bool ready: false
  property bool configured: false
  property bool frameThrowerConfigured: false
  property bool busy: false
  property string activeOperation: ""
  property string errorText: ""
  property string language: "en-US"
  property var display: null
  property var displays: []
  property var searchResults: []
  property var wallpapers: []
  property var lastMovie: null
  property string lastDownloadedAt: ""
  property int downloadCompleted: 0
  property int downloadTotal: 0
  property string downloadMovieTitle: ""
  property string downloadFileName: ""

  property var operationQueue: []
  property var currentRequest: null
  property string currentInput: ""
  property bool currentRequestReceivedResponse: false

  readonly property string pluginDir: manifest && manifest.__sourceDir ? String(manifest.__sourceDir) : ""
  readonly property string workerPath: pluginDir ? pluginDir + "/scripts/cinewall.mjs" : ""
  readonly property bool searching: activeOperation === "search" || activeOperation === "discover"
  readonly property bool downloading: activeOperation === "download" || activeOperation === "download-discovery"
  readonly property real downloadProgress: downloadTotal > 0
    ? Math.max(0, Math.min(1, downloadCompleted / downloadTotal)) : 0

  onWorkerPathChanged: runNext()

  function displayLabel() {
    if (!display) return "Detecting display…"
    return String(display.description || display.name || "Display") + " · " + display.width + "×" + display.height
  }

  function applyPayload(payload) {
    if (!payload || payload.ok !== true) {
      errorText = payload && payload.error ? String(payload.error) : "CineWall request failed"
      return
    }
    errorText = ""
    if (payload.configured !== undefined) configured = payload.configured === true
    if (payload.frameThrowerConfigured !== undefined) frameThrowerConfigured = payload.frameThrowerConfigured === true
    if (payload.language !== undefined) language = String(payload.language || "en-US")
    if (payload.display !== undefined) display = payload.display
    if (Array.isArray(payload.displays)) displays = payload.displays
    if (Array.isArray(payload.wallpapers)) wallpapers = payload.wallpapers
    if (payload.lastMovie !== undefined) lastMovie = payload.lastMovie
    if (payload.lastDownloadedAt !== undefined) lastDownloadedAt = String(payload.lastDownloadedAt || "")
    if ((payload.operation === "search" || payload.operation === "discover") && Array.isArray(payload.results)) searchResults = payload.results
    if (payload.operation === "token-clear") searchResults = []
    ready = true
  }

  function handleWorkerLine(line) {
    var raw = String(line || "").trim()
    if (raw === "") return
    var payload
    try { payload = JSON.parse(raw) }
    catch (error) {
      errorText = "Could not read the CineWall response"
      return
    }
    if (payload && payload.type === "progress" && payload.operation === "download") {
      downloadCompleted = Math.max(0, Number(payload.completed) || 0)
      downloadTotal = Math.max(0, Number(payload.total) || 0)
      downloadMovieTitle = String(payload.movieTitle || "")
      downloadFileName = String(payload.fileName || "")
      return
    }
    currentRequestReceivedResponse = true
    applyPayload(payload)
  }

  function enqueue(operation, args, input) {
    var request = { operation: String(operation), args: args || [], input: String(input || "") }
    var next = operationQueue.slice()
    if (request.operation === "search" || request.operation === "discover" || request.operation === "status" || request.operation === "language") {
      next = next.filter(function(item) {
        if (request.operation === "search" || request.operation === "discover")
          return item.operation !== "search" && item.operation !== "discover"
        return item.operation !== request.operation
      })
    }
    next.push(request)
    operationQueue = next
    runNext()
  }

  function runNext() {
    if (worker.running || currentRequest || operationQueue.length === 0 || workerPath === "") return
    var next = operationQueue.slice()
    currentRequest = next.shift()
    operationQueue = next
    activeOperation = currentRequest.operation
    currentInput = currentRequest.input
    currentRequestReceivedResponse = false
    if (currentRequest.operation === "download" || currentRequest.operation === "download-discovery") {
      downloadCompleted = 0
      downloadTotal = 0
      downloadMovieTitle = ""
      downloadFileName = ""
    }
    busy = true
    worker.command = ["node", workerPath, currentRequest.operation].concat(currentRequest.args.map(function(value) { return String(value) }))
    worker.stdinEnabled = currentInput !== ""
    worker.running = true
  }

  function finishRequest(exitCode) {
    if (!currentRequestReceivedResponse && exitCode !== 0) {
      var detail = String(workerStderr.text || "").trim()
      errorText = detail || "Could not start the CineWall helper"
    } else if (!currentRequestReceivedResponse) {
      errorText = "CineWall returned no response"
    }
    currentRequest = null
    currentInput = ""
    activeOperation = ""
    busy = false
    Qt.callLater(runNext)
  }

  function load() { enqueue("status", [], "") }
  function setToken(token) { enqueue("token-set", [], String(token || "").trim().slice(0, 4096)) }
  function clearToken() { enqueue("token-clear", [], "") }
  function setFrameThrowerToken(token) { enqueue("framethrower-token-set", [], String(token || "").trim().slice(0, 515)) }
  function clearFrameThrowerToken() { enqueue("framethrower-token-clear", [], "") }
  function search(query) { enqueue("search", [String(query || "").trim().slice(0, 200)], "") }
  function discover(query) { enqueue("discover", [String(query || "").trim().slice(0, 200)], "") }
  function setLanguage(value) {
    var clean = String(value || "en-US").trim()
    if (ready && language === clean) return
    enqueue("language", [clean], "")
  }
  function downloadMovie(movieId) { if (!downloading) enqueue("download", [Number(movieId)], "") }
  function downloadDiscovery(title, year, tmdbId) {
    if (!downloading) enqueue("download-discovery", [String(title || "").slice(0, 200), Number(year) || 0, Number(tmdbId) || 0], "")
  }
  function setWallpaper(fileName) { enqueue("set", [String(fileName || "")], "") }
  function deleteWallpaper(fileName) { enqueue("delete", [String(fileName || "")], "") }
  function deleteAllWallpapers() { enqueue("delete-all", [], "") }
  function nextWallpaper() { enqueue("next", [], "") }
  function openFolder() {
    if (!wallpapers.length) return
    var path = String(wallpapers[0].path || "")
    var slash = path.lastIndexOf("/")
    if (slash > 0) Quickshell.execDetached(["xdg-open", path.slice(0, slash)])
  }

  Process {
    id: worker
    stdout: SplitParser { onRead: function(line) { root.handleWorkerLine(line) } }
    stderr: StdioCollector { id: workerStderr; waitForEnd: true }
    onStarted: {
      if (root.currentInput !== "") {
        write(root.currentInput + "\n")
        stdinEnabled = false
      }
    }
    onExited: function(exitCode) { root.finishRequest(exitCode) }
  }

  IpcHandler {
    target: "zen.cinewall"
    function status(): string {
      return JSON.stringify({
        ready: root.ready,
        configured: root.configured,
        frameThrowerConfigured: root.frameThrowerConfigured,
        display: root.display ? root.display.width + "x" + root.display.height : "",
        wallpapers: root.wallpapers.length,
        busy: root.busy,
        operation: root.activeOperation,
        error: root.errorText
      })
    }
    function reload(): string { root.load(); return "ok" }
    function next(): string { root.nextWallpaper(); return "ok" }
  }

  Component.onCompleted: load()
}
