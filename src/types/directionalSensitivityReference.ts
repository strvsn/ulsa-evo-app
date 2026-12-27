/** Static, model-derived reference data. Never an instrument's shipping result. */
export interface DirectionalSensitivityPoint {
  angle: number;
  mean: number;
  min: number;
  max: number;
  count: number;
}

export interface DirectionalSensitivityReference {
  schemaVersion: number;
  id: string;
  unitCount: number;
  method: string;
  normalization: string;
  sourcePeriod: { from: string; to: string };
  lutSha256: string;
  windTunnel: {
    outputPercent: number;
    estimatedWindMps: number;
    observedReferenceMeanMps: number;
    observedReferenceMinMps: number;
    observedReferenceMaxMps: number;
    basis: string;
  };
  points: DirectionalSensitivityPoint[];
}
