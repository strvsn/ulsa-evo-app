import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchEsp32FirmwareReleases, type Esp32FirmwareReleaseOption } from '../../services/ota/firmwareReleaseCatalog';
import { getFirmwareCatalogErrorMessage } from './otaPanelHelpers';

export function useEsp32ReleaseCatalog(
  enabled: boolean,
  onMessage: (message: { text: string; role: 'alert' } | null) => void,
) {
  const [firmwareReleases, setFirmwareReleases] = useState<Esp32FirmwareReleaseOption[]>([]);
  const [selectedReleaseId, setSelectedReleaseId] = useState<string | null>(null);
  const [firmwareCatalogBusy, setFirmwareCatalogBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);

  const loadFirmwareReleases = useCallback(async () => {
    if (!enabled || pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setFirmwareCatalogBusy(true);
    onMessage(null);
    try {
      const releases = await fetchEsp32FirmwareReleases(request.signal);
      if (request.signal.aborted) return;
      setFirmwareReleases(releases);
      setSelectedReleaseId(current =>
        releases.some(release => release.id === current) ? current : releases[0].id
      );
    } catch (error) {
      if (request.signal.aborted) return;
      setFirmwareReleases([]);
      setSelectedReleaseId(null);
      onMessage({ role: 'alert', text: getFirmwareCatalogErrorMessage(error) });
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setFirmwareCatalogBusy(false);
      }
    }
  }, [enabled, onMessage]);

  useEffect(() => {
    if (enabled) void loadFirmwareReleases();
    else setFirmwareCatalogBusy(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [enabled, loadFirmwareReleases]);

  return { firmwareReleases, selectedReleaseId, setSelectedReleaseId, firmwareCatalogBusy, loadFirmwareReleases };
}
