export async function findWebCharacteristic(
  server: BluetoothRemoteGATTServer | null,
  characteristics: Map<string, BluetoothRemoteGATTCharacteristic>,
  serviceUuid: string,
  characteristicUuid: string,
  warnOnFailure = true
): Promise<BluetoothRemoteGATTCharacteristic | null> {
  const key = `${serviceUuid}:${characteristicUuid}`;

  if (characteristics.has(key)) {
    return characteristics.get(key)!;
  }

  if (!server) return null;

  try {
    const service = await server.getPrimaryService(serviceUuid);
    const characteristic = await service.getCharacteristic(characteristicUuid);
    characteristics.set(key, characteristic);
    return characteristic;
  } catch (e) {
    if (warnOnFailure) {
      console.warn(`⚠️ getCharacteristic失敗 [service=${serviceUuid}, char=${characteristicUuid}]:`, (e as Error).message);
    }
    return null;
  }
}
