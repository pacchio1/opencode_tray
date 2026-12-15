/* opencode-tray - compact representation (the panel icon). */

import QtQuick
import org.kde.kirigami as Kirigami

Item {
    id: compact

    property string iconSource: ""
    property var plasmoidItem: null

    Kirigami.Icon {
        anchors.fill: parent
        source: compact.iconSource
        active: compact.plasmoidItem ? compact.plasmoidItem.expanded : false
    }

    MouseArea {
        anchors.fill: parent
        onClicked: {
            if (compact.plasmoidItem) compact.plasmoidItem.expanded = !compact.plasmoidItem.expanded;
        }
    }
}
