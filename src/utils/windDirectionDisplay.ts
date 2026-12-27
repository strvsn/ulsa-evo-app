/** 表示専用。単位換算・アニメーション前の受信風速で無風を判定する。 */
export const isZeroWindSpeed = (speedMps: number | null | undefined): boolean =>
  typeof speedMps === 'number' && Number.isFinite(speedMps) && speedMps <= 0;
