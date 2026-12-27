import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { convertWindSpeed, formatLiveSpeed, type WindSpeedUnit } from '../../utils/windSpeedConverter';
import {
  drawWindRoseCanvas,
  drawWindRoseReadout,
  drawWindRoseStaticLayer,
  type WindRoseCapturedFrameSnapshot,
  type WindRosePeakHoldSnapshot,
} from './windRoseCanvasRenderer';
import { createWindRoseGeometry, normalizeDegrees } from './windRoseGaugeMath';
import { WIND_ROSE_VISIBLE_ACTIVITY, WindRoseMotionModel, type WindRoseMotionFrame } from './windRoseMotionModel';
import { WindRoseRenderCadence } from './windRoseRenderCadence';
import { isZeroWindSpeed } from '../../utils/windDirectionDisplay';
import type { WindRoseThemeVariant } from './windRoseTheme';
import { createWindRoseStaticLayerCacheKey } from './windRoseStaticLayerCache';

interface WindRoseGaugeProps {
  isActive?: boolean;
  /** False when no live ULSA connection is available. Compass drawing remains independent. */
  hasWindData?: boolean;
  /** False when speed is valid but direction is physically undefined. */
  hasWindDirection?: boolean;
  windSpeed: number | null;
  windSpeedUnit: WindSpeedUnit;
  /** ULSA/body-relative direction. Display rotation never changes this measurement. */
  windDirectionContinuous: number;
  /** Wall-clock timestamp of the BLE sample; distinct from the render clock. */
  sampleTimestampMs?: number | null;
  isTilted?: boolean;
  tiltDegrees?: number;
  themeVariant?: WindRoseThemeVariant;
  /** Hardware-top true heading, in degrees clockwise from geographic north. */
  trueHeading?: number | null;
  /** UIKit plus CSS screen-top bearing relative to hardware top; drawing only. */
  screenRotationDegrees?: number;
  /** Maps the existing screen-relative ULSA zero into the native hardware frame. */
  windReferenceRotationDegrees?: number;
  /** iOS heading uncertainty in degrees. Drawn as a red north-side sector. */
  headingAccuracy?: number | null;
  /** GNSS mode can show platform ground speed in the upper center metric. */
  centerPrimaryMetric?: import('./windRoseCanvasRenderer').WindRoseCenterPrimaryMetric;
  /** Raw GNSS ground speed for the display-only upper center metric. */
  groundSpeedMps?: number | null;
  directionReference?: import('./windRoseCanvasRenderer').WindRoseDirectionReference;
  peakHolds?: readonly WindRosePeakHoldSnapshot[];
  onPeakHoldFrameChange?: (snapshot: WindRoseCapturedFrameSnapshot | null) => void;
}

interface GaugeCanvasSize {
  width: number;
  height: number;
  pixelRatio: number;
}

const EMPTY_CANVAS_SIZE: GaugeCanvasSize = { width: 0, height: 0, pixelRatio: 1 };
const EMPTY_HOLDS: readonly WindRosePeakHoldSnapshot[] = [];

const sameRays = (previous: WindRoseMotionFrame, next: WindRoseMotionFrame) =>
  previous.speedMps === next.speedMps && next.rayActivity.every((value, i) => {
    const last = previous.rayActivity[i];
    return value === last || (value < WIND_ROSE_VISIBLE_ACTIVITY && last < WIND_ROSE_VISIBLE_ACTIVITY);
  });

const WindRoseGauge = ({
  isActive = true,
  hasWindData = true,
  hasWindDirection = hasWindData,
  windSpeed,
  windSpeedUnit,
  windDirectionContinuous,
  sampleTimestampMs = null,
  isTilted = true,
  tiltDegrees = 50,
  themeVariant = 'graphite',
  trueHeading = null,
  screenRotationDegrees = 0,
  windReferenceRotationDegrees = 0,
  headingAccuracy = null,
  centerPrimaryMetric = 'windDirection',
  groundSpeedMps = null,
  directionReference = trueHeading === null ? 'ulsa' : 'trueNorth',
  peakHolds = EMPTY_HOLDS,
  onPeakHoldFrameChange,
}: WindRoseGaugeProps) => {
  const showWindDirection = hasWindDirection && !isZeroWindSpeed(windSpeed);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const readoutRef = useRef<HTMLCanvasElement>(null);
  const canvasSizeRef = useRef<GaugeCanvasSize>(EMPTY_CANVAS_SIZE);
  const staticLayerRef = useRef<{
    key: string; canvas: HTMLCanvasElement; geometry: ReturnType<typeof createWindRoseGeometry>;
  } | null>(null);
  const [motionModel] = useState(() => new WindRoseMotionModel());
  const lastReadout = useRef<string | null>(null);
  const renderCadenceRef = useRef(new WindRoseRenderCadence());
  const directionReferenceRef = useRef(directionReference);
  const windReferenceRotationRef = useRef(windReferenceRotationDegrees);
  const animationFrameRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const documentVisibleRef = useRef(true);
  const renderOptionsRef = useRef({
    isActive,
    hasWindData,
    windSpeed, windDirectionContinuous,
    hasWindDirection: showWindDirection,
    windSpeedUnit,
    isTilted,
    tiltDegrees,
    themeVariant,
    trueHeading,
    screenRotationDegrees,
    windReferenceRotationDegrees,
    headingAccuracy,
    centerPrimaryMetric,
    groundSpeedMps,
    directionReference,
    peakHolds,
    onPeakHoldFrameChange,
  });

  // A suspended/aborted concurrent render must not expose uncommitted angles
  // to an animation callback still painting the currently visible surface.
  useLayoutEffect(() => {
    renderOptionsRef.current = {
      isActive,
      hasWindData,
      windSpeed, windDirectionContinuous,
      hasWindDirection: showWindDirection,
      windSpeedUnit,
      isTilted,
      tiltDegrees,
      themeVariant,
      trueHeading,
      screenRotationDegrees,
      windReferenceRotationDegrees,
      headingAccuracy,
      centerPrimaryMetric,
      groundSpeedMps,
      directionReference,
      peakHolds,
      onPeakHoldFrameChange,
    };
  });

  const paintReadout = useCallback(() => {
    const canvas = readoutRef.current;
    const { width, height, pixelRatio } = canvasSizeRef.current;
    const options = renderOptionsRef.current;
    if (!canvas || !width || !options.isActive || !documentVisibleRef.current) return;
    const context = canvas.getContext('2d');
    if (!context) return;
    // Keep exact speed (it also controls the highlight color). Only the rounded
    // angle reaches the number layer; compass and rays still use the raw angle.
    const angle = Math.round(normalizeDegrees(options.windDirectionContinuous + (options.trueHeading ?? 0))) % 360;
    const key = [width, height, pixelRatio, options.windSpeedUnit, options.themeVariant,
      options.windSpeed, angle, options.hasWindData, options.hasWindDirection, options.trueHeading === null,
      options.centerPrimaryMetric, options.groundSpeedMps, options.directionReference].join(':');
    if (lastReadout.current === key) return;
    lastReadout.current = key;
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, width, height);
    drawWindRoseReadout(context, {
      width, height, unit: options.windSpeedUnit, theme: options.themeVariant,
      speedMps: options.windSpeed ?? 0, directionDegrees: options.windDirectionContinuous,
      hasCurrentWindData: options.hasWindData, hasCurrentWindDirection: options.hasWindDirection,
      trueHeading: options.trueHeading, centerPrimaryMetric: options.centerPrimaryMetric,
      groundSpeedMps: options.groundSpeedMps, directionReference: options.directionReference,
    });
  }, []);
  useLayoutEffect(paintReadout, [paintReadout, isActive, windSpeed, windDirectionContinuous, hasWindData,
    showWindDirection, windSpeedUnit, themeVariant, trueHeading, centerPrimaryMetric, groundSpeedMps, directionReference]);

  const requestDrawRef = useRef<() => void>(() => undefined);
  const drawSynchronouslyRef = useRef<() => void>(() => undefined);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    mountedRef.current = true;
    documentVisibleRef.current = document.visibilityState !== 'hidden';
    // Only reuse settled body-relative rays. Compass, HOLD and transition
    // frames always use the full renderer. The number canvas is independent.
    let painted: { options: typeof renderOptionsRef.current; frame: WindRoseMotionFrame } | null = null;

    const draw = (timestamp: number) => {
      animationFrameRef.current = null;
      const options = renderOptionsRef.current;
      if (!mountedRef.current || !options.isActive || !documentVisibleRef.current) return;
      if (!renderCadenceRef.current.shouldRender(timestamp)) {
        requestDrawRef.current();
        return;
      }
      const { width, height, pixelRatio } = canvasSizeRef.current;
      if (width <= 0 || height <= 0) return;
      const context = canvas.getContext('2d');
      if (!context) return;
      const frame = motionModel.advance(timestamp);
      const staticLayerKey = createWindRoseStaticLayerCacheKey({
        width,
        height,
        pixelRatio,
        isTilted: options.isTilted,
        tiltDegrees: options.tiltDegrees,
        theme: options.themeVariant,
      });
      if (staticLayerRef.current?.key !== staticLayerKey) {
        const staticCanvas = document.createElement('canvas');
        staticCanvas.width = Math.max(1, Math.round(width * pixelRatio));
        staticCanvas.height = Math.max(1, Math.round(height * pixelRatio));
        const staticContext = staticCanvas.getContext('2d');
        if (staticContext) {
          staticContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
          drawWindRoseStaticLayer(staticContext, {
            width,
            height,
            isTilted: options.isTilted,
            tiltDegrees: options.tiltDegrees,
            theme: options.themeVariant,
          });
          staticLayerRef.current = {
            key: staticLayerKey, canvas: staticCanvas,
            geometry: createWindRoseGeometry({ size: Math.min(width, height) }),
          };
        }
      }
      const visibleRays = options.hasWindData && options.hasWindDirection;
      const reusable = options.trueHeading === null && options.peakHolds.length === 0
        && (!visibleRays || !frame.needsAnimation);
      const unchanged = reusable && painted
        && painted.options.hasWindData === options.hasWindData
        && painted.options.hasWindDirection === options.hasWindDirection
        && painted.options.isTilted === options.isTilted
        && painted.options.tiltDegrees === options.tiltDegrees
        && painted.options.themeVariant === options.themeVariant
        && (!visibleRays || sameRays(painted.frame, frame));
      if (!unchanged) {
        context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
        drawWindRoseCanvas(context, {
          width,
          height,
          frame,
          separateReadout: true,
          geometry: staticLayerRef.current?.geometry,
          unit: options.windSpeedUnit,
          hasCurrentWindData: options.hasWindData,
          hasCurrentWindDirection: options.hasWindDirection,
          isTilted: options.isTilted,
          tiltDegrees: options.tiltDegrees,
          theme: options.themeVariant,
          trueHeading: options.trueHeading,
          screenRotationDegrees: options.screenRotationDegrees,
          windReferenceRotationDegrees: options.windReferenceRotationDegrees,
          headingAccuracy: options.headingAccuracy,
          centerPrimaryMetric: options.centerPrimaryMetric,
          groundSpeedMps: options.groundSpeedMps,
          directionReference: options.directionReference,
          peakHolds: options.peakHolds,
          staticLayer: staticLayerRef.current?.canvas ?? null,
        });
        painted = reusable ? { options, frame } : null;
      }
      options.onPeakHoldFrameChange?.(options.hasWindData && options.hasWindDirection ? {
        rayActivity: frame.rayActivity,
        speedMps: options.windSpeed ?? 0,
        displayDirectionDegrees: normalizeDegrees(
          options.windDirectionContinuous + (options.trueHeading ?? 0),
        ),
        displayRotationDegrees: options.directionReference === 'trueNorth'
          || options.directionReference === 'trueWind'
          ? normalizeDegrees(options.trueHeading ?? 0)
          : 0,
        directionReference: options.directionReference,
      } : null);
      if (frame.needsAnimation) requestDrawRef.current();
    };

    requestDrawRef.current = () => {
      if (
        animationFrameRef.current === null &&
        mountedRef.current &&
        documentVisibleRef.current &&
        renderOptionsRef.current.isActive
      ) {
        animationFrameRef.current = window.requestAnimationFrame(draw);
      }
    };

    const handleVisibilityChange = () => {
      documentVisibleRef.current = document.visibilityState !== 'hidden';
      if (!documentVisibleRef.current) {
        if (animationFrameRef.current !== null) {
          window.cancelAnimationFrame(animationFrameRef.current);
          animationFrameRef.current = null;
        }
        return;
      }
      renderCadenceRef.current.reset();
      painted = null;
      lastReadout.current = null;
      paintReadout();
      requestDrawRef.current();
    };

    const resizeCanvas = () => {
      painted = null;
      const bounds = canvas.getBoundingClientRect();
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2.5);
      const width = Math.max(1, bounds.width);
      const height = Math.max(1, bounds.height);
      const pixelWidth = Math.max(1, Math.round(width * pixelRatio));
      const pixelHeight = Math.max(1, Math.round(height * pixelRatio));
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      canvasSizeRef.current = { width, height, pixelRatio };
      const readout = readoutRef.current;
      if (readout) {
        if (readout.width !== pixelWidth) readout.width = pixelWidth;
        if (readout.height !== pixelHeight) readout.height = pixelHeight;
        paintReadout();
      }
      requestDrawRef.current();
    };

    drawSynchronouslyRef.current = () => {
      if (!mountedRef.current || !documentVisibleRef.current || !renderOptionsRef.current.isActive) return;
      resizeCanvas();
      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = null;
      }
      // One urgent frame for a viewport transition, not a higher sensor cadence.
      renderCadenceRef.current.reset();
      draw(performance.now());
    };

    const observer = new ResizeObserver(resizeCanvas);
    observer.observe(canvas);
    canvas.addEventListener('contextrestored', handleVisibilityChange);
    const readoutCanvas = readoutRef.current;
    readoutCanvas?.addEventListener('contextrestored', handleVisibilityChange);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    resizeCanvas();
    return () => {
      mountedRef.current = false;
      staticLayerRef.current = null;
      requestDrawRef.current = () => undefined;
      drawSynchronouslyRef.current = () => undefined;
      observer.disconnect();
      canvas.removeEventListener('contextrestored', handleVisibilityChange);
      readoutCanvas?.removeEventListener('contextrestored', handleVisibilityChange);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = null;
      }
    };
  }, [paintReadout, motionModel]);

  useLayoutEffect(() => {
    const now = performance.now();
    const crossesTrueWindBoundary = (
      directionReferenceRef.current === 'trueWind'
    ) !== (directionReference === 'trueWind');
    if (crossesTrueWindBoundary || windReferenceRotationRef.current !== windReferenceRotationDegrees) {
      motionModel.reset(windDirectionContinuous);
    }
    windReferenceRotationRef.current = windReferenceRotationDegrees;
    directionReferenceRef.current = directionReference;
    const hasCurrentWindData = isActive
      && hasWindData
      && windSpeed !== null
      && Number.isFinite(windSpeed)
      && Number.isFinite(windDirectionContinuous);
    motionModel.setTarget(
      hasCurrentWindData ? windSpeed : null,
      windDirectionContinuous,
      hasCurrentWindData,
      now,
      sampleTimestampMs ?? now,
    );
    if (isActive) requestDrawRef.current();
  }, [
    motionModel,
    directionReference,
    hasWindData,
    isActive,
    sampleTimestampMs,
    windDirectionContinuous,
    windSpeed,
    windReferenceRotationDegrees,
  ]);

  // Commit the matching pixels before the parent commits its CSS flip/paint.
  useLayoutEffect(() => {
    if (isActive) drawSynchronouslyRef.current();
  }, [isActive, screenRotationDegrees, windReferenceRotationDegrees]);

  useEffect(() => {
    if (isActive) requestDrawRef.current();
  }, [
    directionReference,
    hasWindDirection,
    centerPrimaryMetric,
    groundSpeedMps,
    headingAccuracy,
    isActive,
    isTilted,
    onPeakHoldFrameChange,
    peakHolds,
    themeVariant,
    tiltDegrees,
    trueHeading,
    windSpeedUnit,
  ]);

  const displayDirection = normalizeDegrees(windDirectionContinuous + (trueHeading ?? 0));
  const speedLabel = hasWindData && windSpeed !== null
    ? `${formatLiveSpeed(windSpeed, windSpeedUnit)} ${windSpeedUnit}` : '--';
  const directionLabel = hasWindData && showWindDirection && windSpeed !== null
    ? `${Math.round(displayDirection) % 360} 度`
    : hasWindData ? '風向未定' : 'データ待ち';
  const groundSpeedLabel = groundSpeedMps !== null && Number.isFinite(groundSpeedMps) && groundSpeedMps >= 0
    ? `${windSpeedUnit === 'cm/s'
      ? Math.round(convertWindSpeed(groundSpeedMps, windSpeedUnit))
      : convertWindSpeed(groundSpeedMps, windSpeedUnit).toFixed(windSpeedUnit === 'km/h' ? 1 : 2)} ${windSpeedUnit}`
    : 'データ待ち';
  const centerPrimaryLabel = centerPrimaryMetric === 'groundSpeed'
    ? `移動速度 ${groundSpeedLabel}`
    : `風向 ${directionLabel}`;
  const compassLabel = trueHeading === null
    ? ''
    : ` 真北基準。端末方位 ${Math.round(trueHeading)} 度。コンパス精度 ${headingAccuracy !== null
      && Number.isFinite(headingAccuracy)
      && headingAccuracy >= 0
      ? `プラスマイナス ${Math.round(headingAccuracy)} 度`
      : '不明'}。`;

  return (
    <>
      <canvas
        ref={canvasRef}
        className="wind-rose-canvas"
        data-testid="wind-rose-gauge"
        role="img"
        aria-label={`放射状風向風速ゲージ。中央上段 ${centerPrimaryLabel}。風速 ${speedLabel}。${compassLabel}`}
      />
      <canvas ref={readoutRef} className="wind-rose-canvas wind-rose-readout" aria-hidden="true" />
    </>
  );
};

const areWindRoseGaugePropsEqual = (previous: WindRoseGaugeProps, next: WindRoseGaugeProps): boolean => {
  const previousActive = previous.isActive ?? true;
  const nextActive = next.isActive ?? true;
  if (!previousActive && !nextActive) return true;
  return previousActive === nextActive
    && previous.hasWindData === next.hasWindData
    && previous.hasWindDirection === next.hasWindDirection
    && Object.is(previous.windSpeed, next.windSpeed)
    && previous.windSpeedUnit === next.windSpeedUnit
    && Object.is(previous.windDirectionContinuous, next.windDirectionContinuous)
    && Object.is(previous.sampleTimestampMs, next.sampleTimestampMs)
    && previous.isTilted === next.isTilted
    && previous.tiltDegrees === next.tiltDegrees
    && previous.themeVariant === next.themeVariant
    && previous.trueHeading === next.trueHeading
    && (previous.screenRotationDegrees ?? 0) === (next.screenRotationDegrees ?? 0)
    && (previous.windReferenceRotationDegrees ?? 0) === (next.windReferenceRotationDegrees ?? 0)
    && previous.headingAccuracy === next.headingAccuracy
    && previous.centerPrimaryMetric === next.centerPrimaryMetric
    && Object.is(previous.groundSpeedMps, next.groundSpeedMps)
    && previous.directionReference === next.directionReference
    && previous.peakHolds === next.peakHolds
    && previous.onPeakHoldFrameChange === next.onPeakHoldFrameChange;
};

export type {
  WindRoseCapturedFrameSnapshot,
  WindRoseGaugeProps,
  WindRosePeakHoldSnapshot,
};
export default memo(WindRoseGauge, areWindRoseGaugePropsEqual);
