// Camada de compatibilidade para Android System WebView (Capacitor), seguindo padrão do Panelinha.
import 'core-js/actual/string/replace-all';
import '@capacitor/core';

if (!Object.hasOwn) {
  Object.defineProperty(Object, 'hasOwn', {
    configurable: true,
    writable: true,
    value(obj, prop) {
      if (obj == null) throw new TypeError('Cannot convert undefined or null to object');
      return Object.prototype.hasOwnProperty.call(Object(obj), prop);
    }
  });
}

if (typeof Element !== 'undefined' && !Element.prototype.getAnimations) {
  Object.defineProperty(Element.prototype, 'getAnimations', {
    configurable: true,
    writable: true,
    value() {
      if (document.getAnimations) {
        return document.getAnimations().filter((a) => a.effect && a.effect.target === this);
      }
      return [];
    }
  });
}
