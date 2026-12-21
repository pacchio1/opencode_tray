/* opencode-tray - full representation (the popup menu).
 *
 * Same items and order as the GNOME extension / Windows tray; only the
 * widget-specific entries differ (no panel position: on Plasma you drag the
 * widget).
 */

import QtQuick
import QtQuick.Controls as QQC2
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
    property string timeLine
    property var instanceLabels: []
    property bool balloon
    property bool sound
    property bool flash
    property bool autostart
    property string tier
    property string tierLabel
    property bool tierAvailable
    property var tierOptions: []
    property string slotUsageLine: "n/d"
    property var slotBuckets: []
    property string expandedBucket: ""

    signal tierSetRequested(string tier)
    signal slotModelRequested(string tier, string slot, string model)
    signal optionChanged(string key, bool value)
    signal exitRequested()

    ColumnLayout {
        id: content
        anchors.fill: parent
        anchors.margins: Kirigami.Units.smallSpacing
        spacing: Kirigami.Units.smallSpacing

        // --- header: the time line (state is in the icon) ---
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
                    text: full.timeLine
                    opacity: 0.8
                    elide: Text.ElideRight
                }
            }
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

        // --- options (same switches as the other trays) ---
        // Routing tier: single choice (radio), the active one is checked.
        PlasmaComponents3.Label {
            Layout.fillWidth: true
            text: "Tier modelli: " + full.tierLabel
            font.bold: true
        }
        Repeater {
            model: full.tierOptions
            delegate: QQC2.RadioButton {
                required property var modelData
                Layout.fillWidth: true
                text: modelData.label
                checked: full.tier === modelData.tier
                enabled: full.tierAvailable
                onClicked: full.tierSetRequested(modelData.tier)
            }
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

        // --- exit ---
        PlasmaComponents3.Button {
            Layout.fillWidth: true
            text: "Esci"
            onClicked: full.exitRequested()
        }
    }
}
