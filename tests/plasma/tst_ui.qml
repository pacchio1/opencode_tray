// The popup and compact representations must instantiate in a plain QML
// engine: this catches QML runtime errors (bad bindings, missing imports)
// that qmllint cannot see. main.qml itself needs plasmashell (PlasmoidItem)
// and is covered by the live KDE session instead.
import QtQuick
import QtTest

TestCase {
    name: "Representations"

    function test_full_representation_loads() {
        const component = Qt.createComponent(Qt.resolvedUrl(
            "../artifacts/plasmoid/contents/ui/FullRepresentation.qml"));
        compare(component.status, Component.Ready, component.errorString());
        const item = component.createObject(this);
        verify(item !== null, component.errorString());
        item.destroy();
        component.destroy();
    }

    function test_compact_representation_loads() {
        const component = Qt.createComponent(Qt.resolvedUrl(
            "../artifacts/plasmoid/contents/ui/CompactRepresentation.qml"));
        compare(component.status, Component.Ready, component.errorString());
        const item = component.createObject(this);
        verify(item !== null, component.errorString());
        item.destroy();
        component.destroy();
    }
}
