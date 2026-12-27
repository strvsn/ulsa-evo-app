/** Saved manufacturing results, never a live measurement or a signed certificate. */
export interface ShippingReportTest {
  reference: number | null;
  measured: number | null;
  tolerance: number | null;
  factoryResult: number;
}

export interface ShippingReportPoint extends ShippingReportTest {
  /** 0=zero flow; 1..4=stored range test number. */
  testNumber: number;
  /** Explicitly carried by the instrument, not inferred from array order. */
  direction: 0 | 45 | null;
}

export interface ShippingReport {
  schemaVersion: number;
  policyId: number;
  generation: number;
  crc32: number;
  serialNumber: string | null;
  cpuId: string;
  registeredAt: string | null;
  productCode: number;
  modelCode: number;
  destinationCode: number;
  hardwareRevision: number;
  firmware: string;
  validityFlags: number;
  recordFlags: number;
  recordStatus: number;
  requiredMask: number;
  passedMask: number;
  mismatchMask: number;
  factoryResults: number;
  equipmentId: number | null;
  inspectorId: number | null;
  initialTests: ShippingReportTest[];
  environment: { temperature: number | null; humidity: number | null; pressure: number | null };
  points: ShippingReportPoint[];
}

export type ShippingReportViewStatus = 'idle' | 'maintenance' | 'disconnected' | 'loading' | 'ready' | 'stale'
  | 'unsupported' | 'incomplete' | 'inconsistent' | 'communication';

export interface ShippingReportViewState {
  status: ShippingReportViewStatus;
  report: ShippingReport | null;
  message: string | null;
}
