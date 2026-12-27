// Narrow extension of the installed iOS plugin. Keep the upstream callback contract
// for unmodified platforms. Fail on upstream drift before changing any file.
import { readFileSync, writeFileSync } from 'node:fs';
const root = new URL('../node_modules/@capacitor-community/bluetooth-le/', import.meta.url);
const version = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')).version;
if (version !== '8.1.3') throw new Error('Review BLE disconnect bridge for version ' + version);
const changes = [
  ['ios/Sources/BluetoothLe/DeviceManager.swift',
    'self.resolve(keyOnDisconnected, "Disconnected.")',
    'self.resolve(keyOnDisconnected, error.map { String(($0 as NSError).code) } ?? "")'],
  ['ios/Sources/BluetoothLe/Plugin.swift',
    'setOnDisconnected(device, {(_, _) in\n                let key = "disconnected|\\(device.getId())"\n                self.notifyListeners(key, data: nil)',
    'setOnDisconnected(device, {(_, code) in\n                let key = "disconnected|\\(device.getId())"\n                self.notifyListeners(key, data: ["nativeCode": code])'],
  ['dist/esm/bleClient.js',
    'BluetoothLe.addListener(key, () => {\n                    onDisconnect(deviceId);',
    'BluetoothLe.addListener(key, (event) => {\n                    onDisconnect(deviceId, event?.nativeCode);'],
].map(([path, before, after]) => {
  const url = new URL(path, root);
  const source = readFileSync(url, 'utf8');
  const text = source.replaceAll('\r\n', '\n');
  if (text.includes(after)) return null;
  if (text.split(before).length !== 2) throw new Error('BLE bridge source mismatch in ' + path);
  const next = text.replace(before, after);
  return { url, next: source.includes('\r\n') ? next.replaceAll('\n', '\r\n') : next };
});
for (const change of changes) if (change) writeFileSync(change.url, change.next);
