/* opencode-tray - full representation (the popup menu).
 *
 * Same items and order as the GNOME extension / Windows tray; only the
 * widget-specific entries differ (no panel position: on Plasma you drag the
 * widget).
 */

import QtQuick
import QtQuick.Layouts
import org.kde.plasma.components as PlasmaComponents3
import org.kde.plasma.extras as PlasmaExtras
import org.kde.kirigami as Kirigami

PlasmaExtras.Representation {
    id: full

    collapseMarginsHint: true
    Layout.minimumWidth: Kirigami.Units.gridUnit * 24
    Layout.minimumHeight: content.implicitHeight + Kirigami.Units.gridUnit * 2

    property string iconSource
    property string statusLine
    property string costLine
    property string timeLine
    property var instanceLabels: []
    property bool balloon
    property bool sound
    property bool flash
    property bool autostart
    property string tier
    property string tierLabel
    property bool tierAvailable
    property string slotUsageLine: "n/d"
    property var slotBuckets: []
    property string expandedBucket: ""

    signal resetRequested()
    signal infoRequested()
    signal tierToggleRequested(bool freeTier)
    signal slotModelRequested(string tier, string slot, string model)
    signal optionChanged(string key, bool value)
    signal openFolderRequested(string which)
    signal exitRequested()

    ColumnLayout {
        id: content
        anchors.fill: parent
        anchors.margins: Kirigami.Units.smallSpacing
        spacing: Kirigami.Units.smallSpacing

        // --- status header: same three lines as the tray menus ---
        RowLayout {
            Layout.fillWidth: true
            spacing: Kirigami.Units.smallSpacing

            Kirigami.Icon {
                source: full.iconSource
                implicitWidth: Kirigami.Units.iconSizes.medium
                implicitHeight: Kirigami.Units.iconSizes.medium
            }

            ColumnLayout {
                Layout.fillWidth: true
                spacing: 0
                PlasmaComponents3.Label {
                    Layout.fillWidth: true
                    text: full.statusLine
                    font.bold: true
                    elide: Text.ElideRight
                }
                PlasmaComponents3.Label {
                    Layout.fillWidth: true
                    text: full.costLine
                    elide: Text.ElideRight
                }
                PlasmaComponents3.Label {
                    Layout.fillWidth: true
                    text: full.timeLine
                    opacity: 0.8
                    elide: Text.ElideRight
                }
            }
        }

        Rectangle {
            Layout.fillWidth: true
            implicitHeight: 1
            color: Kirigami.Theme.disabledTextColor
            opacity: 0.4
        }

        // --- open projects (only live, non-idle instances) ---
        PlasmaComponents3.Label {
            text: "Istanze opencode (" + full.instanceLabels.length + ")"
            font.bold: true
        }
        PlasmaComponents3.Label {
            visible: full.instanceLabels.length === 0
            text: "nessuna istanza opencode attiva"
            opacity: 0.7
        }
        Repeater {
            model: full.instanceLabels
            delegate: PlasmaComponents3.Label {
                required property string modelData
                Layout.fillWidth: true
                text: modelData
                elide: Text.ElideRight
            }
        }

        Rectangle {
            Layout.fillWidth: true
            implicitHeight: 1
            color: Kirigami.Theme.disabledTextColor
            opacity: 0.4
        }

        // --- cost actions ---
        PlasmaComponents3.Button {
            Layout.fillWidth: true
            text: "Azzera conteggio costi"
            onClicked: full.resetRequested()
        }
        PlasmaComponents3.Button {
            Layout.fillWidth: true
            text: "Info costi (modello - token)"
            onClicked: full.infoRequested()
        }

        Rectangle {
            Layout.fillWidth: true
            implicitHeight: 1
            color: Kirigami.Theme.disabledTextColor
            opacity: 0.4
        }

        // --- modelli per slot (uso reale + scelta modello per tier) ---
        PlasmaComponents3.Label {
            Layout.fillWidth: true
            text: "Modelli per slot: " + full.slotUsageLine
            font.bold: true
            elide: Text.ElideRight
        }
        Repeater {
            model: full.slotBuckets
            delegate: ColumnLayout {
                required property var modelData
                Layout.fillWidth: true
                spacing: 2
                PlasmaComponents3.Button {
                    Layout.fillWidth: true
                    text: modelData.label + " " + modelData.share
                    onClicked: full.expandedBucket =
                        (full.expandedBucket === modelData.key ? "" : modelData.key)
                }
                Repeater {
                    model: full.expandedBucket === modelData.key ? modelData.activeLines : []
                    delegate: PlasmaComponents3.Label {
                        required property string modelData
                        Layout.fillWidth: true
                        text: modelData
                        opacity: 0.8
                        elide: Text.ElideRight
                    }
                }
                Repeater {
                    model: full.expandedBucket === modelData.key ? modelData.choices : []
                    delegate: PlasmaComponents3.Button {
                        required property var modelData
                        Layout.fillWidth: true
                        text: modelData.label
                        onClicked: full.slotModelRequested(
                            modelData.tier, modelData.slot, modelData.model)
                    }
                }
            }
        }

        Rectangle {
            Layout.fillWidth: true
            implicitHeight: 1
            color: Kirigami.Theme.disabledTextColor
            opacity: 0.4
        }

        // --- options (same switches as the other trays) ---
        // Routing tier: checked = free OpenCode tier, unchecked = OpenRouter.
        PlasmaComponents3.Switch {
            Layout.fillWidth: true
            text: "Tier modelli: " + full.tierLabel
            checked: full.tier === "opencode"
            enabled: full.tierAvailable
            onToggled: full.tierToggleRequested(checked)
        }
        PlasmaComponents3.Switch {
            text: "Popup di notifica"
            checked: full.balloon
            onToggled: full.optionChanged("balloon", checked)
        }
        PlasmaComponents3.Switch {
            text: "Suono di avviso"
            checked: full.sound
            onToggled: full.optionChanged("sound", checked)
        }
        PlasmaComponents3.Switch {
            text: "Icona lampeggiante in attesa"
            checked: full.flash
            onToggled: full.optionChanged("flash", checked)
        }
        PlasmaComponents3.Switch {
            text: "Avvia con la sessione"
            checked: full.autostart
            onToggled: full.optionChanged("startWithSession", checked)
        }

        Rectangle {
            Layout.fillWidth: true
            implicitHeight: 1
            color: Kirigami.Theme.disabledTextColor
            opacity: 0.4
        }

        // --- folders and exit ---
        PlasmaComponents3.Button {
            Layout.fillWidth: true
            text: "Apri configurazione opencode"
            onClicked: full.openFolderRequested("opencode")
        }
        PlasmaComponents3.Button {
            Layout.fillWidth: true
            text: "Apri cartella estensione"
            onClicked: full.openFolderRequested("extension")
        }
        PlasmaComponents3.Button {
            Layout.fillWidth: true
            text: "Apri configurazione tray"
            onClicked: full.openFolderRequested("tray")
        }
        PlasmaComponents3.Button {
            Layout.fillWidth: true
            text: "Esci"
            onClicked: full.exitRequested()
        }
    }
}
