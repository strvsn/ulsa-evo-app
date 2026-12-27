import { createContext } from 'react';
import type { FirmwareUpdateNotices } from '../../services/updateNotices';

export const FirmwareStatusContext = createContext<FirmwareUpdateNotices | null>(null);
