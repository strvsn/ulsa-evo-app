import { describe, expect, it } from 'vitest';
import {
  assessGnssMotion,
  calculateTrueWind,
  type GnssMotionSample,
} from './trueWind';

const NOW = 1_000_000;

const motionSample = (
  overrides: Partial<GnssMotionSample> = {},
): GnssMotionSample => ({
  speedMps: 5,
  speedAccuracyMps: 0.2,
  courseDegrees: 0,
  courseAccuracyDegrees: 3,
  horizontalAccuracyMeters: 4,
  timestampMs: NOW - 200,
  available: true,
  authorization: 'authorized',
  accuracyAuthorization: 'full',
  ...overrides,
});

describe('assessGnssMotion', () => {
  it('explains reduced permission before waiting for missing motion data', () => {
    const sample = motionSample({ accuracyAuthorization: 'reduced', speedMps: null, available: false });
    expect(assessGnssMotion(sample, NOW)).toMatchObject({
      usable: false, status: 'lowAccuracy', reason: '設定でこのアプリの「正確な位置情報」をオンにしてください',
    });
    expect(assessGnssMotion({ ...sample, authorization: 'denied' }, NOW).status).toBe('denied');
  });

  it.each([
    [NOW - 5_000, true], [NOW - 5_001, false], [NOW + 1_000, true], [NOW + 1_001, false],
  ] as const)('accepts only fresh samples at %d', (timestampMs, expected) => {
    expect(assessGnssMotion(motionSample({ timestampMs }), NOW).usable).toBe(expected);
  });

  it('uses inclusive start and retention limits for all GNSS accuracy fields', () => {
    const start = assessGnssMotion(motionSample({
      speedAccuracyMps: 2, courseAccuracyDegrees: 45, horizontalAccuracyMeters: 80,
    }), NOW);
    expect(start.status).toBe('ready');
    const retained = motionSample({
      speedAccuracyMps: 3, courseAccuracyDegrees: 60, horizontalAccuracyMeters: 120,
    });
    expect(assessGnssMotion(retained, NOW).usable).toBe(false);
    expect(assessGnssMotion(retained, NOW, true, { previousAssessment: start }).status).toBe('ready');
    const stationary = assessGnssMotion({ ...retained, speedMps: 0.5, courseDegrees: null }, NOW);
    expect(stationary.status).toBe('stationary');
    expect(assessGnssMotion({ ...retained, speedMps: 1, courseDegrees: null }, NOW, true,
      { previousAssessment: stationary }).status).toBe('stationary');
  });

  it.each([
    ['speedAccuracyMps', 2, 3],
    ['courseAccuracyDegrees', 45, 60],
    ['horizontalAccuracyMeters', 80, 120],
  ] as const)('checks each entry and retention boundary independently for %s', (field, start, retain) => {
    const assess = (value: number, previousAssessment?: ReturnType<typeof assessGnssMotion>) =>
      assessGnssMotion(motionSample({ [field]: value }), NOW, true, { previousAssessment });
    const ready = assess(start);
    expect(ready.status).toBe('ready');
    expect(assess(start + 0.001).status).toBe('lowAccuracy');
    expect(assess(retain, ready).status).toBe('ready');
    const dropped = assess(retain + 0.001, ready);
    expect(dropped).toMatchObject({
      usable: false, status: 'lowAccuracy', platformSpeedMps: 0, platformCourseDegrees: null,
    });
    expect(assess(retain, dropped).status).toBe('lowAccuracy');
    expect(assess(start, dropped).status).toBe('ready');
  });

  it.each([
    ['speedAccuracyMps', 2.001, 3.001, 'GNSS速度精度が2.0 m/sを超えています', 'GNSS速度精度が3.0 m/sを超えています'],
    ['horizontalAccuracyMeters', 80.01, 120.01, 'GNSS位置精度が80 mを超えています', 'GNSS位置精度が120 mを超えています'],
    ['courseAccuracyDegrees', 45.01, 60.01, 'GNSS方位精度が±45°を超えています', 'GNSS方位精度が±60°を超えています'],
  ] as const)('avoids showing rounded %s as exactly the acceptable value', (field, start, retain, first, next) => {
    const previousAssessment = assessGnssMotion(motionSample(), NOW);
    expect(assessGnssMotion(motionSample({ [field]: start }), NOW))
      .toMatchObject({ usable: false, status: 'lowAccuracy', reason: first });
    expect(assessGnssMotion(motionSample({ [field]: retain }), NOW, true, { previousAssessment }))
      .toMatchObject({ usable: false, status: 'lowAccuracy', reason: next });
  });

  it.each([
    ['speedAccuracyMps', 2.2, 'GNSS速度精度 2.2 m/s（2.0以下が必要）'],
    ['horizontalAccuracyMeters', 82, 'GNSS位置精度 82 m（80以下が必要）'],
    ['courseAccuracyDegrees', 48, 'GNSS方位精度 ±48°（±45°以内が必要）'],
  ] as const)('preserves distinct current and required values for %s', (field, value, reason) => {
    expect(assessGnssMotion(motionSample({ [field]: value }), NOW).reason).toBe(reason);
  });

  it('requires a course above the stationary entry and exit speeds and preserves the hysteresis band', () => {
    const stopped = motionSample({ speedMps: 0.5, courseDegrees: null, courseAccuracyDegrees: null });
    const start = assessGnssMotion(stopped, NOW);
    expect(start.status).toBe('stationary');
    expect(assessGnssMotion({ ...stopped, speedMps: 0.5001 }, NOW).status).toBe('requesting');
    const retained = assessGnssMotion(motionSample({ speedMps: 1 }), NOW, true, { previousAssessment: start });
    expect(retained).toMatchObject({ status: 'stationary', platformSpeedMps: 0, platformCourseDegrees: null });
    const ready = assessGnssMotion(motionSample({ speedMps: 1.0001 }), NOW, true, { previousAssessment: retained });
    expect(ready).toMatchObject({ status: 'ready', platformSpeedMps: 1.0001 });
    expect(assessGnssMotion({ ...stopped, speedMps: 0.8 }, NOW, true, { previousAssessment: ready })
      .status).toBe('requesting');
    expect(assessGnssMotion(stopped, NOW, true, { previousAssessment: ready }).status).toBe('stationary');
  });

  it.each([
    [{ timestampMs: NOW - 5_001 }, 'stale'], [{ timestampMs: NOW + 1_001 }, 'stale'],
    [{ speedAccuracyMps: 3.001 }, 'lowAccuracy'], [{ horizontalAccuracyMeters: 120.001 }, 'lowAccuracy'],
    [{ speedAccuracyMps: null }, 'requesting'], [{ horizontalAccuracyMeters: null }, 'requesting'],
  ] as const)('rejects invalid stopped fixes %j even with prior stationary state', (change, status) => {
    const sample = motionSample({
      speedMps: 0.5, speedAccuracyMps: 3, horizontalAccuracyMeters: 120,
      courseDegrees: null, courseAccuracyDegrees: null,
    });
    const previousAssessment = assessGnssMotion(sample, NOW);
    expect(previousAssessment.status).toBe('stationary');
    expect(assessGnssMotion({ ...sample, ...change }, NOW, true, { previousAssessment }))
      .toMatchObject({ status, usable: false, platformSpeedMps: 0, platformCourseDegrees: null });
  });

  it('accepts a fresh accurate moving vector', () => {
    expect(assessGnssMotion(motionSample(), NOW)).toEqual({
      status: 'ready',
      usable: true,
      platformSpeedMps: 5,
      platformCourseDegrees: 0,
      reason: null,
    });
  });

  it('treats a stopped vehicle as stationary without requiring a course', () => {
    expect(assessGnssMotion(motionSample({
      speedMps: 0.12,
      speedAccuracyMps: 2.8,
      horizontalAccuracyMeters: 110,
      courseDegrees: null,
      courseAccuracyDegrees: null,
    }), NOW)).toEqual({
      status: 'stationary',
      usable: true,
      platformSpeedMps: 0,
      platformCourseDegrees: null,
      reason: null,
    });
  });

  it('uses a wider exit threshold to prevent stopped and moving state chatter', () => {
    const stationary = assessGnssMotion(motionSample({
      speedMps: 0.3,
      courseDegrees: null,
      courseAccuracyDegrees: null,
    }), NOW);
    const retained = assessGnssMotion(motionSample({
      speedMps: 0.8,
      courseDegrees: null,
      courseAccuracyDegrees: null,
    }), NOW, true, { previousAssessment: stationary });
    const moving = assessGnssMotion(motionSample({
      speedMps: 1.1,
      courseDegrees: null,
      courseAccuracyDegrees: null,
    }), NOW, true, { previousAssessment: retained });

    expect(retained.status).toBe('stationary');
    expect(retained.usable).toBe(true);
    expect(moving.status).toBe('requesting');
    expect(moving.usable).toBe(false);
  });

  it('rejects stale, reduced-accuracy, and entry data outside vehicle thresholds', () => {
    expect(assessGnssMotion(motionSample({ timestampMs: NOW - 5_001 }), NOW).status)
      .toBe('stale');
    expect(assessGnssMotion(motionSample({ accuracyAuthorization: 'reduced' }), NOW).status)
      .toBe('lowAccuracy');
    expect(assessGnssMotion(motionSample({ speedAccuracyMps: 2.01 }), NOW).status)
      .toBe('lowAccuracy');
    expect(assessGnssMotion(motionSample({ horizontalAccuracyMeters: 80.1 }), NOW).status)
      .toBe('lowAccuracy');
    expect(assessGnssMotion(motionSample({ courseAccuracyDegrees: 45.1 }), NOW).status)
      .toBe('lowAccuracy');
  });

  it('retains an established correction through moderate accuracy degradation', () => {
    const ready = assessGnssMotion(motionSample(), NOW);
    expect(assessGnssMotion(motionSample({
      speedAccuracyMps: 2.8,
      horizontalAccuracyMeters: 110,
      courseAccuracyDegrees: 55,
    }), NOW, true, { previousAssessment: ready })).toMatchObject({
      status: 'ready',
      usable: true,
    });
  });

  it('drops an established correction on severe degradation or stale data', () => {
    const ready = assessGnssMotion(motionSample(), NOW);
    expect(assessGnssMotion(
      motionSample({ speedAccuracyMps: 3.1 }),
      NOW,
      true,
      { previousAssessment: ready },
    ).usable).toBe(false);
    expect(assessGnssMotion(
      motionSample({ timestampMs: NOW - 5_001 }),
      NOW,
      true,
      { previousAssessment: ready },
    ).status).toBe('stale');
  });

  it('does not mistake missing moving course data for a valid true-wind correction', () => {
    const assessment = assessGnssMotion(motionSample({
      speedMps: 4,
      courseDegrees: null,
      courseAccuracyDegrees: null,
    }), NOW);
    expect(assessment.usable).toBe(false);
    expect(assessment.status).toBe('requesting');
  });
});

describe('calculateTrueWind', () => {
  it.each([
    [5.009999, 0, null], [5.01, 0.01, 0], [5.010001, 0.010001, 0],
    [4.990001, 0, null], [4.99, 0.01, 180], [4.989999, 0.010001, 180],
  ] as const)('distinguishes calm from a residual headwind or tailwind at %f m/s', (speed, expected, from) => {
    const result = calculateTrueWind({
      apparentSpeedMps: speed, apparentDirectionFromDeviceDegrees: 0, deviceTrueHeadingDegrees: 0,
      platformSpeedMps: 5, platformCourseDegrees: 0,
    });
    expect(result?.isCalm).toBe(from === null);
    expect(result?.speedMps).toBeCloseTo(expected, 12);
    if (expected === 0.01) expect(result?.speedMps).toBe(0.01);
    if (from === null) {
      expect(result?.directionFromTrueNorthDegrees).toBeNull();
      expect(result?.directionFromDeviceDegrees).toBeNull();
    } else {
      expect(result?.directionFromTrueNorthDegrees).toBeCloseTo(from, 8);
      expect(result?.directionFromDeviceDegrees).toBeCloseTo(from, 8);
    }
  });

  it.each([0, 45, 90, 180, 270, 359])('preserves the 0.01 m/s residual on course %d° after inversion', (course) => {
    const result = calculateTrueWind({
      apparentSpeedMps: 5.01, apparentDirectionFromDeviceDegrees: 180,
      deviceTrueHeadingDegrees: (course + 180) % 360, platformSpeedMps: 5, platformCourseDegrees: course,
    });
    expect(result?.isCalm).toBe(false);
    expect(result?.speedMps).toBe(0.01);
    expect(result?.directionFromTrueNorthDegrees).toBeCloseTo(course, 8);
    expect(result?.directionFromDeviceDegrees).toBeCloseTo(180, 8);
  });

  it.each([[0.0099, true], [0.01, false], [0.0101, false]] as const)(
    'does not assign a direction below the calm threshold for %f m/s', (speed, calm) => {
      const solution = calculateTrueWind({
        apparentSpeedMps: speed, apparentDirectionFromDeviceDegrees: 0, deviceTrueHeadingDegrees: 0,
        platformSpeedMps: 0, platformCourseDegrees: null,
      });
      expect(solution?.isCalm).toBe(calm);
      if (calm) expect(solution?.directionFromTrueNorthDegrees).toBeNull();
      else expect(solution?.directionFromTrueNorthDegrees).toBeCloseTo(0);
    },
  );

  it('returns the compass-corrected apparent wind while stationary', () => {
    const result = calculateTrueWind({
      apparentSpeedMps: 2,
      apparentDirectionFromDeviceDegrees: 30,
      deviceTrueHeadingDegrees: 45,
      platformSpeedMps: 0,
      platformCourseDegrees: null,
    });
    expect(result?.speedMps).toBeCloseTo(2, 8);
    expect(result?.directionFromTrueNorthDegrees).toBeCloseTo(75, 8);
    expect(result?.directionFromDeviceDegrees).toBeCloseTo(30, 8);
  });

  it('cancels motion-induced headwind in still air', () => {
    const result = calculateTrueWind({
      apparentSpeedMps: 10,
      apparentDirectionFromDeviceDegrees: 0,
      deviceTrueHeadingDegrees: 0,
      platformSpeedMps: 10,
      platformCourseDegrees: 0,
    });
    expect(result?.speedMps).toBe(0);
    expect(result?.isCalm).toBe(true);
    expect(result?.directionFromTrueNorthDegrees).toBeNull();
    expect(result?.directionFromDeviceDegrees).toBeNull();
  });

  it('adds platform velocity to a same-direction tailwind', () => {
    const result = calculateTrueWind({
      apparentSpeedMps: 5,
      apparentDirectionFromDeviceDegrees: 180,
      deviceTrueHeadingDegrees: 0,
      platformSpeedMps: 10,
      platformCourseDegrees: 0,
    });
    expect(result?.speedMps).toBeCloseTo(15, 8);
    expect(result?.directionFromTrueNorthDegrees).toBeCloseTo(180, 8);
  });

  it('solves a crosswind vector and keeps device-relative rendering consistent', () => {
    const result = calculateTrueWind({
      apparentSpeedMps: 4,
      apparentDirectionFromDeviceDegrees: 270,
      deviceTrueHeadingDegrees: 90,
      platformSpeedMps: 3,
      platformCourseDegrees: 90,
    });
    // Device heading east turns the relative west wind into a true-north
    // apparent wind. Adding 3 m/s eastward ground velocity gives a 3-4-5
    // true-air vector whose wind-from bearing is about 323.13 degrees.
    expect(result?.speedMps).toBeCloseTo(5, 8);
    expect(result?.directionFromTrueNorthDegrees).toBeCloseTo(323.130102, 6);
    expect(result?.directionFromDeviceDegrees).toBeCloseTo(233.130102, 6);
  });

  it.each([
    // Device points south (USB up). A 7 m/s apparent northerly minus 3 m/s northward motion.
    [180, 180, 7, 0, 3, 4, 0, 180],
    // Reverse the platform course while keeping the same apparent wind.
    [180, 180, 7, 180, 3, 10, 0, 180],
    // East/west mirror images of a 3-4-5 vector while moving north.
    [0, 90, 4, 0, 3, 5, 126.869897646, 126.869897646],
    [180, 90, 4, 0, 3, 5, 233.130102354, 53.130102354],
    // Stop across the north seam. Heading and relative wind sum to 361°.
    [359, 2, 2, null, 0, 2, 1, 2],
  ] as const)('solves a known wind with heading %d° and apparent direction %d°',
    (heading, direction, apparent, course, platformSpeed, speed, absolute, relative) => {
      const result = calculateTrueWind({
        apparentSpeedMps: apparent, apparentDirectionFromDeviceDegrees: direction,
        deviceTrueHeadingDegrees: heading, platformSpeedMps: platformSpeed, platformCourseDegrees: course,
      });
      expect(result?.speedMps).toBeCloseTo(speed, 8);
      expect(result?.directionFromTrueNorthDegrees).toBeCloseTo(absolute, 8);
      expect(result?.directionFromDeviceDegrees).toBeCloseTo(relative, 8);
    },
  );

  it('rejects correction when movement course is missing', () => {
    expect(calculateTrueWind({
      apparentSpeedMps: 3,
      apparentDirectionFromDeviceDegrees: 0,
      deviceTrueHeadingDegrees: 0,
      platformSpeedMps: 4,
      platformCourseDegrees: null,
    })).toBeNull();
  });
});
