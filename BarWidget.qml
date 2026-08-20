// Movie-title and visual-reference search with display-aware 4K wallpaper downloads.
import QtQuick
import QtQuick.Controls as QQC
import Quickshell
import qs.Commons
import qs.Ui

BarWidget {
  id: root
  moduleName: "zen.cinewall"

  readonly property var wallpaperService: bar && bar.shell ? bar.shell.serviceFor(moduleName) : null
  readonly property bool opened: popupOpen
  property bool popupOpen: false
  property string deleteTargetFileName: ""
  property bool deleteAllRequested: false
  property bool deleteConfirmOpen: false
  property bool discoveryMode: false

  function open() { popupOpen = true }
  function close() { popupOpen = false }
  function closeForPopoutSwitch() { close() }
  function toggle() { popupOpen ? close() : open() }
  function requestDelete(fileName) {
    deleteTargetFileName = String(fileName || "")
    deleteAllRequested = false
    deleteConfirmOpen = true
  }
  function requestDeleteAll() {
    deleteTargetFileName = ""
    deleteAllRequested = true
    deleteConfirmOpen = true
  }
  function cancelDelete() { deleteConfirmOpen = false }
  function confirmDelete() {
    deleteConfirmOpen = false
    if (!wallpaperService) return
    if (deleteAllRequested) wallpaperService.deleteAllWallpapers()
    else wallpaperService.deleteWallpaper(deleteTargetFileName)
  }
  function syncSettings() {
    if (wallpaperService) wallpaperService.setLanguage(setting("language", "en-US"))
  }
  function posterUrl(path) {
    var value = String(path || "")
    return value ? "https://image.tmdb.org/t/p/w154" + value : ""
  }
  function resultImage(result) {
    var localPreview = String(result && result.previewPath || "")
    if (localPreview) return Util.fileUrl(localPreview)
    var preview = String(result && result.previewUrl || "")
    return posterUrl(result && result.posterPath) || preview
  }
  function runSearch() {
    if (!root.wallpaperService) return
    if (root.discoveryMode) root.wallpaperService.discover(searchField.text)
    else root.wallpaperService.search(searchField.text)
  }

  implicitWidth: widgetButton.implicitWidth
  implicitHeight: widgetButton.implicitHeight

  onSettingsChanged: syncSettings()
  onWallpaperServiceChanged: syncSettings()
  Component.onCompleted: Qt.callLater(syncSettings)

  WidgetButton {
    id: widgetButton
    anchors.fill: parent
    bar: root.bar
    text: "󰸉"
    foreground: root.bar ? root.bar.barForeground : Color.foreground
    active: root.wallpaperService ? root.wallpaperService.downloading : false
    tooltipText: root.wallpaperService && root.wallpaperService.display
      ? "CineWall · " + root.wallpaperService.display.width + "×" + root.wallpaperService.display.height
      : "CineWall"
    onPressed: function(button) {
      if (button === Qt.MiddleButton) {
        if (root.wallpaperService) root.wallpaperService.nextWallpaper()
      } else {
        root.toggle()
      }
    }
  }

  Timer {
    id: searchTimer
    interval: 400
    repeat: false
    onTriggered: root.runSearch()
  }

  KeyboardPanel {
    id: popup
    anchorItem: widgetButton
    bar: root.bar
    owner: root
    open: root.popupOpen
    centerOnBar: true
    focusTarget: root.wallpaperService && root.wallpaperService.configured ? searchField : tokenField
    contentWidth: popup.fittedContentWidth(Style.space(500))
    contentHeight: popup.cappedContentHeight(Style.space(650))

    Item {
      anchors.fill: parent

      Column {
        id: header
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        spacing: Style.space(3)

        Row {
          width: parent.width
          spacing: Style.space(8)

          Column {
            width: parent.width - nextButton.width - folderButton.width - deleteAllButton.width - parent.spacing * 3

            Text {
              textFormat: Text.PlainText
              text: "CineWall"
              color: root.bar ? root.bar.foreground : Color.foreground
              font.family: Style.font.family
              font.pixelSize: Style.font.subtitle
              font.bold: true
            }

            Text {
              textFormat: Text.PlainText
              width: parent.width
              text: root.wallpaperService ? root.wallpaperService.displayLabel() : "Detecting display…"
              color: Qt.darker(root.bar ? root.bar.foreground : Color.foreground, 1.35)
              font.family: Style.font.family
              font.pixelSize: Style.font.caption
              elide: Text.ElideRight
            }
          }

          Button {
            id: nextButton
            iconText: "󰒭"
            tooltipText: "Next Omarchy background"
            foreground: root.bar ? root.bar.foreground : Color.foreground
            enabled: root.wallpaperService && !root.wallpaperService.busy
            opacity: enabled ? 1 : 0.45
            onClicked: root.wallpaperService.nextWallpaper()
          }

          Button {
            id: folderButton
            iconText: "󰉋"
            tooltipText: "Open wallpaper folder"
            foreground: root.bar ? root.bar.foreground : Color.foreground
            enabled: root.wallpaperService && root.wallpaperService.wallpapers.length > 0
            opacity: enabled ? 1 : 0.45
            onClicked: root.wallpaperService.openFolder()
          }

          Button {
            id: deleteAllButton
            iconText: "󰆴"
            tooltipText: "Delete all CineWall wallpapers"
            foreground: Color.urgent
            enabled: root.wallpaperService && root.wallpaperService.wallpapers.length > 0 && !root.wallpaperService.busy
            opacity: enabled ? 1 : 0.45
            onClicked: root.requestDeleteAll()
          }
        }

        Text {
          textFormat: Text.PlainText
          width: parent.width
          visible: root.wallpaperService && root.wallpaperService.errorText !== ""
          text: root.wallpaperService ? root.wallpaperService.errorText : ""
          color: Color.urgent
          font.family: Style.font.family
          font.pixelSize: Style.font.bodySmall
          wrapMode: Text.Wrap
        }
      }

      Item {
        anchors.top: header.bottom
        anchors.topMargin: Style.space(12)
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: attribution.top
        anchors.bottomMargin: Style.space(8)

        QQC.ScrollView {
          id: scrollView
          anchors.fill: parent
          clip: true
          visible: root.wallpaperService && root.wallpaperService.ready

          Column {
            id: contentColumn
            width: scrollView.availableWidth
            spacing: Style.space(12)

            Column {
              width: parent.width
              spacing: Style.space(8)
              visible: root.wallpaperService && !root.wallpaperService.configured

              Text {
                textFormat: Text.PlainText
                text: "Connect TMDB"
                color: root.bar ? root.bar.foreground : Color.foreground
                font.family: Style.font.family
                font.pixelSize: Style.font.body
                font.bold: true
              }

              Text {
                textFormat: Text.PlainText
                width: parent.width
                text: "Paste a TMDB API Read Access Token. It stays in your desktop keyring."
                color: Qt.darker(root.bar ? root.bar.foreground : Color.foreground, 1.25)
                font.family: Style.font.family
                font.pixelSize: Style.font.bodySmall
                wrapMode: Text.Wrap
              }

              TextField {
                id: tokenField
                width: parent.width
                password: true
                placeholderText: "TMDB API Read Access Token"
                foreground: root.bar ? root.bar.foreground : Color.foreground
                onAccepted: saveTokenButton.clicked()
                onVisibleChanged: if (visible && popup.open) Qt.callLater(forceActiveFocus)
              }

              Row {
                spacing: Style.space(6)

                Button {
                  id: saveTokenButton
                  text: root.wallpaperService && root.wallpaperService.busy ? "Checking…" : "Save token"
                  foreground: root.bar ? root.bar.foreground : Color.foreground
                  bordered: true
                  enabled: tokenField.text.trim().length >= 20 && root.wallpaperService && !root.wallpaperService.busy
                  opacity: enabled ? 1 : 0.45
                  onClicked: {
                    root.wallpaperService.setToken(tokenField.text)
                    tokenField.text = ""
                  }
                }

                Button {
                  text: "Get a token ↗"
                  foreground: root.bar ? root.bar.foreground : Color.foreground
                  onClicked: Quickshell.execDetached(["xdg-open", "https://www.themoviedb.org/settings/api"])
                }
              }
            }

            Column {
              id: browser
              width: parent.width
              spacing: Style.space(10)
              visible: root.wallpaperService && root.wallpaperService.configured

              Text {
                textFormat: Text.PlainText
                width: parent.width
                text: root.discoveryMode
                  ? "FrameThrower finds films by mood, scene, lighting, or composition. TMDB then supplies display-matched 4K backdrops."
                  : "Only original backdrops at least 3840 px wide and close to your display aspect ratio are downloaded."
                color: Qt.darker(root.bar ? root.bar.foreground : Color.foreground, 1.25)
                font.family: Style.font.family
                font.pixelSize: Style.font.bodySmall
                wrapMode: Text.Wrap
              }

              Row {
                width: parent.width
                spacing: Style.space(6)

                Button {
                  text: "Movie title"
                  foreground: root.bar ? root.bar.foreground : Color.foreground
                  bordered: !root.discoveryMode
                  onClicked: {
                    root.discoveryMode = false
                    root.wallpaperService.searchResults = []
                    searchTimer.restart()
                  }
                }

                Button {
                  text: "Mood / scene"
                  foreground: root.bar ? root.bar.foreground : Color.foreground
                  bordered: root.discoveryMode
                  onClicked: {
                    root.discoveryMode = true
                    root.wallpaperService.searchResults = []
                    searchTimer.restart()
                  }
                }
              }

              Column {
                width: parent.width
                spacing: Style.space(8)
                visible: root.discoveryMode && root.wallpaperService && !root.wallpaperService.frameThrowerConfigured

                Text {
                  textFormat: Text.PlainText
                  text: "Connect FrameThrower"
                  color: root.bar ? root.bar.foreground : Color.foreground
                  font.family: Style.font.family
                  font.pixelSize: Style.font.body
                  font.bold: true
                }

                Text {
                  textFormat: Text.PlainText
                  width: parent.width
                  text: "FrameThrower discovery is optional and credit-metered. Your personal ft_ token stays in the desktop keyring."
                  color: Qt.darker(root.bar ? root.bar.foreground : Color.foreground, 1.25)
                  font.family: Style.font.family
                  font.pixelSize: Style.font.bodySmall
                  wrapMode: Text.Wrap
                }

                TextField {
                  id: frameThrowerTokenField
                  width: parent.width
                  password: true
                  placeholderText: "FrameThrower API token (ft_…)"
                  foreground: root.bar ? root.bar.foreground : Color.foreground
                  onAccepted: saveFrameThrowerTokenButton.clicked()
                }

                Row {
                  spacing: Style.space(6)

                  Button {
                    id: saveFrameThrowerTokenButton
                    text: root.wallpaperService && root.wallpaperService.busy ? "Checking…" : "Save token"
                    foreground: root.bar ? root.bar.foreground : Color.foreground
                    bordered: true
                    enabled: frameThrowerTokenField.text.trim().length >= 15 && root.wallpaperService && !root.wallpaperService.busy
                    opacity: enabled ? 1 : 0.45
                    onClicked: {
                      root.wallpaperService.setFrameThrowerToken(frameThrowerTokenField.text)
                      frameThrowerTokenField.text = ""
                    }
                  }

                  Button {
                    text: "Create token ↗"
                    foreground: root.bar ? root.bar.foreground : Color.foreground
                    onClicked: Quickshell.execDetached(["xdg-open", "https://framethrower.ai/settings?tab=api"])
                  }
                }
              }

              TextField {
                id: searchField
                width: parent.width
                visible: !root.discoveryMode || (root.wallpaperService && root.wallpaperService.frameThrowerConfigured)
                placeholderText: root.discoveryMode ? "Describe a mood or scene…" : "Search for a movie…"
                foreground: root.bar ? root.bar.foreground : Color.foreground
                enabled: root.wallpaperService && !root.wallpaperService.downloading
                onTextChanged: searchTimer.restart()
                onVisibleChanged: if (visible && popup.open) Qt.callLater(forceActiveFocus)
              }

              Column {
                visible: root.wallpaperService && root.wallpaperService.downloading
                width: parent.width
                spacing: Style.space(5)

                Text {
                  textFormat: Text.PlainText
                  width: parent.width
                  text: root.wallpaperService && root.wallpaperService.downloadTotal > 0
                    ? "Downloading " + root.wallpaperService.downloadMovieTitle + " · "
                      + root.wallpaperService.downloadCompleted + " of " + root.wallpaperService.downloadTotal
                    : "Finding display-matched 4K backdrops…"
                  color: Color.accent
                  font.family: Style.font.family
                  font.pixelSize: Style.font.bodySmall
                  wrapMode: Text.Wrap
                }

                Rectangle {
                  width: parent.width
                  height: Style.space(8)
                  radius: height / 2
                  color: Style.normalFillFor(root.bar ? root.bar.foreground : Color.foreground, Color.accent)
                  visible: root.wallpaperService && root.wallpaperService.downloadTotal > 0
                  clip: true

                  Rectangle {
                    width: parent.width * (root.wallpaperService ? root.wallpaperService.downloadProgress : 0)
                    height: parent.height
                    radius: parent.radius
                    color: Color.accent

                    Behavior on width {
                      NumberAnimation { duration: 180; easing.type: Easing.OutCubic }
                    }
                  }
                }

                Text {
                  textFormat: Text.PlainText
                  width: parent.width
                  visible: root.wallpaperService && root.wallpaperService.downloadTotal > 0
                  text: Math.round((root.wallpaperService ? root.wallpaperService.downloadProgress : 0) * 100) + "%"
                  horizontalAlignment: Text.AlignRight
                  color: Qt.darker(root.bar ? root.bar.foreground : Color.foreground, 1.35)
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                }
              }

              Column {
                width: parent.width
                spacing: Style.space(5)
                visible: searchField.text.trim().length >= 2

                Text {
                  textFormat: Text.PlainText
                  text: root.wallpaperService && root.wallpaperService.searching ? "Searching…" : "SEARCH RESULTS"
                  color: Qt.darker(root.bar ? root.bar.foreground : Color.foreground, 1.2)
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                  font.bold: true
                }

                Repeater {
                  model: root.wallpaperService ? root.wallpaperService.searchResults.slice(0, 8) : []

                  BorderSurface {
                    id: resultRow
                    required property var modelData
                    width: browser.width
                    height: Style.space(68)
                    color: "transparent"
                    radius: Style.cornerRadius
                    borderSpec: Border.controlSpec("normal", root.bar ? root.bar.foreground : Color.foreground, Color.accent)

                    Row {
                      anchors.fill: parent
                      anchors.margins: Style.space(5)
                      spacing: Style.space(8)

                      Image {
                        width: Style.space(38)
                        height: parent.height
                        source: root.resultImage(resultRow.modelData)
                        fillMode: Image.PreserveAspectCrop
                        asynchronous: true
                      }

                      Column {
                        width: parent.width - Style.space(38) - downloadButton.width - parent.spacing * 2
                        anchors.verticalCenter: parent.verticalCenter

                        Text {
                          textFormat: Text.PlainText
                          width: parent.width
                          text: resultRow.modelData.title
                          color: root.bar ? root.bar.foreground : Color.foreground
                          font.family: Style.font.family
                          font.pixelSize: Style.font.bodySmall
                          font.bold: true
                          elide: Text.ElideRight
                        }

                        Text {
                          textFormat: Text.PlainText
                          width: parent.width
                          text: resultRow.modelData.provider === "framethrower"
                            ? (resultRow.modelData.releaseDate || "Year unknown")
                              + (resultRow.modelData.director ? " · " + resultRow.modelData.director : "")
                            : (resultRow.modelData.releaseDate ? resultRow.modelData.releaseDate.slice(0, 4) : "Year unknown")
                          color: Qt.darker(root.bar ? root.bar.foreground : Color.foreground, 1.4)
                          font.family: Style.font.family
                          font.pixelSize: Style.font.caption
                          elide: Text.ElideRight
                        }
                      }

                      Button {
                        id: downloadButton
                        anchors.verticalCenter: parent.verticalCenter
                        text: "Download & set 4K"
                        foreground: root.bar ? root.bar.foreground : Color.foreground
                        bordered: true
                        enabled: root.wallpaperService && !root.wallpaperService.busy
                        opacity: enabled ? 1 : 0.45
                        onClicked: {
                          if (resultRow.modelData.provider === "framethrower")
                            root.wallpaperService.downloadDiscovery(resultRow.modelData.title, resultRow.modelData.year, resultRow.modelData.tmdbId)
                          else root.wallpaperService.downloadMovie(resultRow.modelData.id)
                        }
                      }
                    }
                  }
                }

                Text {
                  textFormat: Text.PlainText
                  visible: root.wallpaperService && !root.wallpaperService.searching && root.wallpaperService.searchResults.length === 0
                  text: root.discoveryMode ? "No matching films found" : "No movies found"
                  color: Qt.darker(root.bar ? root.bar.foreground : Color.foreground, 1.4)
                  font.family: Style.font.family
                  font.pixelSize: Style.font.bodySmall
                }
              }

              Text {
                textFormat: Text.PlainText
                visible: root.wallpaperService && root.wallpaperService.lastMovie
                width: parent.width
                text: root.wallpaperService && root.wallpaperService.lastMovie
                  ? root.wallpaperService.lastMovie.downloaded + " of " + root.wallpaperService.lastMovie.available
                    + " matching 4K wallpapers ready for " + root.wallpaperService.lastMovie.title : ""
                color: root.bar ? root.bar.foreground : Color.foreground
                font.family: Style.font.family
                font.pixelSize: Style.font.bodySmall
                wrapMode: Text.Wrap
              }

              Text {
                textFormat: Text.PlainText
                visible: root.wallpaperService && root.wallpaperService.wallpapers.length > 0
                text: "DOWNLOADED WALLPAPERS"
                color: Qt.darker(root.bar ? root.bar.foreground : Color.foreground, 1.2)
                font.family: Style.font.family
                font.pixelSize: Style.font.caption
                font.bold: true
              }

              Repeater {
                model: root.wallpaperService ? root.wallpaperService.wallpapers.slice().reverse().slice(0, 12) : []

                BorderSurface {
                  id: wallpaperRow
                  required property var modelData
                  width: browser.width
                  height: Style.space(78)
                  color: "transparent"
                  radius: Style.cornerRadius
                  borderSpec: Border.controlSpec("normal", root.bar ? root.bar.foreground : Color.foreground, Color.accent)

                  Row {
                    anchors.fill: parent
                    anchors.margins: Style.space(5)
                    spacing: Style.space(8)

                    Image {
                      width: Style.space(110)
                      height: parent.height
                      source: Util.fileUrl(wallpaperRow.modelData.path)
                      fillMode: Image.PreserveAspectCrop
                      asynchronous: true
                      cache: false
                    }

                    Column {
                      width: parent.width - Style.space(110) - setButton.width - deleteButton.width - parent.spacing * 3
                      anchors.verticalCenter: parent.verticalCenter

                      Text {
                        textFormat: Text.PlainText
                        width: parent.width
                        text: wallpaperRow.modelData.movieTitle
                        color: root.bar ? root.bar.foreground : Color.foreground
                        font.family: Style.font.family
                        font.pixelSize: Style.font.bodySmall
                        font.bold: true
                        elide: Text.ElideRight
                      }

                      Text {
                        textFormat: Text.PlainText
                        text: wallpaperRow.modelData.width + "×" + wallpaperRow.modelData.height
                        color: Qt.darker(root.bar ? root.bar.foreground : Color.foreground, 1.4)
                        font.family: Style.font.family
                        font.pixelSize: Style.font.caption
                      }
                    }

                    Button {
                      id: setButton
                      anchors.verticalCenter: parent.verticalCenter
                      text: "Set"
                      foreground: root.bar ? root.bar.foreground : Color.foreground
                      onClicked: root.wallpaperService.setWallpaper(wallpaperRow.modelData.fileName)
                    }

                    Button {
                      id: deleteButton
                      anchors.verticalCenter: parent.verticalCenter
                      iconText: "󰆴"
                      tooltipText: "Delete this wallpaper"
                      foreground: Color.urgent
                      enabled: root.wallpaperService && !root.wallpaperService.busy
                      opacity: enabled ? 1 : 0.45
                      onClicked: root.requestDelete(wallpaperRow.modelData.fileName)
                    }
                  }
                }
              }
            }
          }
        }

        Text {
          textFormat: Text.PlainText
          anchors.centerIn: parent
          visible: !root.wallpaperService || !root.wallpaperService.ready
          text: "Loading CineWall…"
          color: root.bar ? root.bar.foreground : Color.foreground
          font.family: Style.font.family
          font.pixelSize: Style.font.body
        }
      }

      Column {
        id: attribution
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        spacing: Style.space(2)

        Image {
          anchors.horizontalCenter: parent.horizontalCenter
          width: Style.space(42)
          height: Style.space(18)
          source: Qt.resolvedUrl("assets/tmdb-short-blue.svg")
          fillMode: Image.PreserveAspectFit
        }

        Text {
          textFormat: Text.PlainText
          width: parent.width
          text: "This product uses the TMDB API but is not endorsed or certified by TMDB."
          color: Qt.darker(root.bar ? root.bar.foreground : Color.foreground, 1.5)
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
          horizontalAlignment: Text.AlignHCenter
        }

        Text {
          textFormat: Text.PlainText
          width: parent.width
          visible: root.discoveryMode
          text: "Reference discovery by FrameThrower · images downloaded from TMDB"
          color: Qt.darker(root.bar ? root.bar.foreground : Color.foreground, 1.5)
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
          horizontalAlignment: Text.AlignHCenter
        }
      }

      ConfirmDialog {
        id: deleteConfirm
        anchors.fill: parent
        opened: root.deleteConfirmOpen
        z: 10
        message: root.deleteAllRequested
          ? "Delete all downloaded CineWall wallpapers? This cannot be undone."
          : "Delete this downloaded CineWall wallpaper? This cannot be undone."
        confirmText: "Delete"
        background: root.bar ? root.bar.background : Color.background
        foreground: root.bar ? root.bar.foreground : Color.foreground
        onCanceled: root.cancelDelete()
        onConfirmed: root.confirmDelete()
      }
    }
  }
}
