(function initRaceUiPerformance(root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
    return;
  }
  root.MomoRaceUiPerformance = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  const DEFAULT_MAXIMUM_CARS = 100;
  const DEFAULT_SAMPLE_LIMIT = 600;
  const DEFAULT_PATH_SAMPLES = 1024;
  const FIRST_FOUR_OFFSETS = Object.freeze([[-15, -15], [15, -15], [-15, 15], [15, 15]]);

  function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
  }

  function normalizeFixtureCarCount(value, fallback = 0, maximum = DEFAULT_MAXIMUM_CARS) {
    const fallbackValue = Number.isInteger(fallback) ? fallback : 0;
    const limit = Number.isInteger(maximum) && maximum > 0 ? maximum : DEFAULT_MAXIMUM_CARS;
    const parsed = Number(value);
    return Number.isInteger(parsed) ? clamp(parsed, 0, limit) : clamp(fallbackValue, 0, limit);
  }

  function normalizeSnapshotRate(value, fallback = 0) {
    const supported = new Set([0, 1, 5, 10]);
    const parsed = Number(value);
    if (Number.isInteger(parsed) && supported.has(parsed)) return parsed;
    const fallbackValue = Number(fallback);
    return Number.isInteger(fallbackValue) && supported.has(fallbackValue) ? fallbackValue : 0;
  }

  function createRaceFixture(count, options = {}) {
    const fieldSize = normalizeFixtureCarCount(count, 4);
    if (fieldSize < 1) {
      throw new Error('Race UI fixture requires at least one car.');
    }
    const prefix = String(options.carPrefix || 'FPV-');
    const lapDurationMs = Math.max(3000, Number(options.lapDurationMs) || 24_000);
    const selfPosition = clamp(
      Number.isInteger(options.selfPosition) ? options.selfPosition : Math.ceil(fieldSize / 2),
      1,
      fieldSize,
    );
    const carIdFor = (position) => `${prefix}${String(position).padStart(3, '0')}`;
    const rivals = Array.from({ length: fieldSize }, (_, index) => {
      const position = index + 1;
      const phaseOffset = ((fieldSize - index) / fieldSize + 0.08) % 1;
      return {
        carId: carIdFor(position),
        driver: `D${String(position).padStart(3, '0')}`,
        position,
        status: 'racing',
        lap: 3,
        sectorCount: 3,
        currentSector: Math.min(3, Math.floor(phaseOffset * 3) + 1),
        currentLapMs: Math.floor(phaseOffset * lapDurationMs),
        lapTimeMs: lapDurationMs + ((position % 7) * 70),
        bestLapMs: lapDurationMs - 300 + ((position % 5) * 60),
        intervalToAheadMs: position === 1 ? null : 600 + ((position % 9) * 120),
        lapDeltaToAhead: 0,
      };
    });
    return {
      phase: 'RUNNING',
      phaseCode: 'green',
      carId: carIdFor(selfPosition),
      lap: 3,
      lapCount: 10,
      position: selfPosition,
      fieldSize,
      totalTimeMs: 72_430,
      currentLapMs: rivals[selfPosition - 1].currentLapMs,
      lastLapMs: lapDurationMs + 280,
      bestLapMs: lapDurationMs - 300,
      overallBestLapMs: lapDurationMs - 420,
      clockRunning: false,
      rivals,
    };
  }

  function createObserverCars(count, templates = []) {
    const fieldSize = normalizeFixtureCarCount(count, templates.length || 4);
    const colors = ['cyan', 'yellow', 'green', 'red'];
    return Array.from({ length: fieldSize }, (_, index) => {
      const template = templates[index % Math.max(1, templates.length)] || {};
      if (index < templates.length) {
        return {
          ...template,
          speedProfile: typeof template.speedProfileId === 'string'
            ? template.speedProfileId
            : typeof template.speedProfile === 'string' ? template.speedProfile : '',
        };
      }
      const position = index + 1;
      const suffix = String(position).padStart(3, '0');
      return {
        device: `fixture-${suffix}`,
        sourceId: `fixture-${suffix}`,
        vehicleId: `fixture-vehicle-${suffix}`,
        carId: `CP-${suffix}`,
        displayNumber: suffix,
        driver: `DRIVER ${suffix}`,
        color: colors[index % colors.length],
        flip: false,
        speedProfile: typeof template.speedProfileId === 'string'
          ? template.speedProfileId
          : typeof template.speedProfile === 'string' ? template.speedProfile : '',
      };
    });
  }

  function createSvgPathLookup(path, sampleCount = DEFAULT_PATH_SAMPLES) {
    if (!path || typeof path.getTotalLength !== 'function'
        || typeof path.getPointAtLength !== 'function') {
      return null;
    }
    const length = Number(path.getTotalLength());
    if (!Number.isFinite(length) || length <= 0) {
      return null;
    }
    const samples = clamp(
      Number.isInteger(sampleCount) ? sampleCount : DEFAULT_PATH_SAMPLES,
      32,
      4096,
    );
    const points = new Float32Array((samples + 1) * 2);
    for (let index = 0; index <= samples; index += 1) {
      const point = path.getPointAtLength((index / samples) * length);
      points[index * 2] = Number(point?.x) || 0;
      points[(index * 2) + 1] = Number(point?.y) || 0;
    }
    return Object.freeze({ length, samples, points });
  }

  function pointAtProgress(lookup, progress) {
    if (!lookup?.points || !Number.isInteger(lookup.samples) || lookup.samples < 1) {
      return null;
    }
    const value = Number(progress);
    if (!Number.isFinite(value)) {
      return null;
    }
    let normalized = ((value % 1) + 1) % 1;
    if (value > 0 && Math.abs(normalized) < 0.000001) normalized = 1;
    const scaled = normalized * lookup.samples;
    const lower = Math.min(lookup.samples, Math.floor(scaled));
    const upper = Math.min(lookup.samples, lower + 1);
    const ratio = scaled - lower;
    const lowerOffset = lower * 2;
    const upperOffset = upper * 2;
    return {
      x: lookup.points[lowerOffset]
        + ((lookup.points[upperOffset] - lookup.points[lowerOffset]) * ratio),
      y: lookup.points[lowerOffset + 1]
        + ((lookup.points[upperOffset + 1] - lookup.points[lowerOffset + 1]) * ratio),
    };
  }

  function markerOffset(index, fieldSize) {
    if (fieldSize <= FIRST_FOUR_OFFSETS.length) {
      return FIRST_FOUR_OFFSETS[index] || [0, 0];
    }
    const radiusLimit = fieldSize > 48 ? 8 : 14;
    const ring = Math.floor(index / 12) + 1;
    const radius = Math.min(radiusLimit, 2 + (ring * 2));
    const angle = index * 2.399963229728653;
    return [Math.cos(angle) * radius, Math.sin(angle) * radius];
  }

  function percentile(sorted, ratio) {
    if (!sorted.length) return null;
    const index = clamp(Math.ceil(sorted.length * ratio) - 1, 0, sorted.length - 1);
    return sorted[index];
  }

  function createDurationSampler(limit = DEFAULT_SAMPLE_LIMIT) {
    const maximum = clamp(
      Number.isInteger(limit) ? limit : DEFAULT_SAMPLE_LIMIT,
      16,
      10_000,
    );
    const samples = [];
    return Object.freeze({
      record(value) {
        const duration = Number(value);
        if (!Number.isFinite(duration) || duration < 0) return false;
        samples.push(duration);
        if (samples.length > maximum) samples.splice(0, samples.length - maximum);
        return true;
      },
      reset() {
        samples.length = 0;
      },
      snapshot() {
        const sorted = [...samples].sort((left, right) => left - right);
        const total = sorted.reduce((sum, value) => sum + value, 0);
        return Object.freeze({
          samples: sorted.length,
          meanMs: sorted.length ? total / sorted.length : null,
          p50Ms: percentile(sorted, 0.5),
          p95Ms: percentile(sorted, 0.95),
          maxMs: sorted.length ? sorted[sorted.length - 1] : null,
          lastMs: samples.length ? samples[samples.length - 1] : null,
        });
      },
    });
  }

  function createLongTaskTracker() {
    const entries = [];
    let observer = null;
    return Object.freeze({
      start() {
        if (observer || typeof PerformanceObserver !== 'function') return false;
        try {
          observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              entries.push(Number(entry.duration) || 0);
              if (entries.length > DEFAULT_SAMPLE_LIMIT) entries.shift();
            }
          });
          observer.observe({ type: 'longtask', buffered: true });
          return true;
        } catch (_) {
          observer = null;
          return false;
        }
      },
      stop() {
        observer?.disconnect();
        observer = null;
      },
      reset() {
        entries.length = 0;
      },
      snapshot() {
        return Object.freeze({
          supported: typeof PerformanceObserver === 'function',
          count: entries.length,
          totalMs: entries.reduce((sum, value) => sum + value, 0),
          maxMs: entries.length ? Math.max(...entries) : null,
        });
      },
    });
  }

  // Read-only MAP motion. Accepted timing anchors remain the only corrections;
  // dead reckoning never creates a passage, lap, rank or reverse gate rule.
  function mapAnchorFromStanding(standing, boundaries) {
    const r = standing?.routeProgress;
    let route = null;
    if (r && Number.isInteger(r.gateIndex) && Number.isInteger(r.gateCount)
        && r.gateCount > 0 && r.gateCount <= 50 && r.gateIndex >= 0 && r.gateIndex < r.gateCount
        && Number.isFinite(r.courseProgress) && r.courseProgress >= 0 && r.courseProgress < 1
        && Number.isFinite(r.nextCourseProgress) && r.nextCourseProgress > r.courseProgress && r.nextCourseProgress <= 1
        && Number.isInteger(r.raceTimeMs) && r.raceTimeMs >= 0) {
      route = { key: `route:${r.gateIndex}:${r.raceTimeMs}`, id: r.gateId || `route-${r.gateIndex}`,
        progress: r.courseProgress, next: r.nextCourseProgress, raceMs: r.raceTimeMs };
    }
    const i = standing?.lastMarkerIndex;
    if (Number.isInteger(i) && Array.isArray(boundaries) && i >= 0 && i + 1 < boundaries.length
        && Number.isInteger(standing.lastMarkerRaceMs) && standing.lastMarkerRaceMs >= 0) {
      if (route && route.raceMs >= standing.lastMarkerRaceMs) return route;
      return { key: `public:${i}:${standing.lastMarkerRaceMs}`, id: `public-${i}`,
        progress: boundaries[i], next: boundaries[i + 1], raceMs: standing.lastMarkerRaceMs };
    }
    return route;
  }

  // Presentation-only effective RPM. Raw ESC values, timing and PIT never use
  // this filter. Neutral can report zero while a real car is still coasting.
  class RpmCoastSpeed {
    constructor({zeroHoldMs=800,zeroDecayMs=700,zeroStopMs=3000,
      riseMs=180,fallMs=250,missingHoldMs=250,missingDecayMs=500,missingStopMs=1500}={}) {
      const options={zeroHoldMs,zeroDecayMs,zeroStopMs,riseMs,fallMs,missingHoldMs,missingDecayMs,missingStopMs};
      if(Object.values(options).some(v=>!Number.isFinite(v)||v<=0)
        ||zeroStopMs<=zeroHoldMs||missingStopMs<=missingHoldMs)throw new RangeError('Invalid MAP coasting settings');
      Object.assign(this,options);this.reset();
    }
    reset(){this.runId=null;this.boot=null;this.at=null;this.effectiveRpm=0;this.zeroAt=null;this.coastRpm=0;this.missingAt=null;this.missingRpm=0;}
    sample({runId,nowMs,reading=null}) {
      if(!runId||!Number.isFinite(nowMs)){this.reset();return {effectiveRpm:0,source:'unknown'};}
      const good=reading&&Number.isInteger(reading.rpm)&&reading.rpm>=0&&reading.rpm<=2000000
        &&typeof reading.boot==='string'&&reading.boot&&Number.isFinite(reading.atMs)
        &&reading.atMs<=nowMs&&Number.isFinite(reading.validUntilMs)&&nowMs<=reading.validUntilMs;
      if(this.runId!==runId||(this.at!==null&&nowMs<this.at)||(good&&this.boot&&reading.boot!==this.boot))this.reset();
      const step=this.at===null?0:Math.max(0,nowMs-this.at);
      // An inactive/hidden tab does not integrate a long unseen interval.
      const dt=Math.min(200,step);this.at=nowMs;this.runId=runId;
      let target=0,source;
      if(good){
        this.boot=reading.boot;this.missingAt=null;
        if(reading.rpm>0){this.zeroAt=null;target=reading.rpm;source='rpm';}
        else {
          if(this.zeroAt===null){this.zeroAt=reading.atMs;this.coastRpm=this.effectiveRpm;}
          const age=Math.max(0,nowMs-this.zeroAt);
          target=age<this.zeroStopMs?this.coastRpm*Math.exp(-Math.max(0,age-this.zeroHoldMs)/this.zeroDecayMs):0;
          source=age<this.zeroHoldMs?'coast-grace':age<this.zeroStopMs?'coast-decay':'held-after-zero';
        }
      }else{
        if(this.missingAt===null){this.missingAt=nowMs;this.missingRpm=this.effectiveRpm;}
        // Missing data is observable as unknown, never a fresh zero RPM.
        const age=nowMs-this.missingAt;
        target=age<this.missingStopMs?this.missingRpm*Math.exp(-Math.max(0,age-this.missingHoldMs)/this.missingDecayMs):0;
        source='telemetry-unknown';
      }
      const tau=target>this.effectiveRpm?this.riseMs:this.fallMs;
      this.effectiveRpm+=(target-this.effectiveRpm)*(1-Math.exp(-dt/tau));
      if(target===0&&this.effectiveRpm<5)this.effectiveRpm=0;
      return {effectiveRpm:this.effectiveRpm,source,rpm:good?reading.rpm:null,estimated:true};
    }
  }

  function mapRpmSample(stream,nowMs){
    const p=stream?.state;
    if(stream?.stale!==false||p?.q?.ok!==true||!Number.isFinite(p.q.age)||p.q.age<0
      ||!Number.isInteger(p.esc?.rpm)||p.esc.rpm<0||p.esc.rpm>2000000||typeof p.boot!=='string'||!p.boot
      ||!Number.isFinite(stream.lastStateAt)||stream.lastStateAt>nowMs
      ||!Number.isFinite(stream.staleThresholdMs)||stream.staleThresholdMs<=0)return null;
    const until=stream.lastStateAt+Math.min(500,stream.staleThresholdMs)-p.q.age;
    return nowMs<=until?{rpm:p.esc.rpm,boot:p.boot,atMs:stream.lastStateAt,validUntilMs:until}:null;
  }

  // Ease the final quarter of an accepted marker interval to its next marker.
  // The raw prediction/RPM integral remains independent for speed calibration.
  // Twice the remaining travel budget brings display velocity smoothly from
  // its incoming rate to zero, without crossing an unconfirmed marker.
  function approachMapMarker(predicted, anchorPhase, anchor) {
    const next = anchor.next + (anchorPhase - anchor.progress);
    const span = (anchor.next - anchor.progress) * .25;
    const start = next - span;
    if (predicted <= start) return { progress: predicted, velocityScale: 1, approaching: false, holding: false };
    if (predicted >= next + span) return { progress: next, velocityScale: 0, approaching: false, holding: true };
    const t = clamp((predicted - start) / (2 * span), 0, 1);
    return { progress: Math.min(next, start + span * t * (2 - t)), velocityScale: 1 - t, approaching: true, holding: false };
  }

  class RouteMotionTracker {
    constructor({ correctionMs = 360, maximumPredictionMs = 15000 } = {}) {
      if (!Number.isFinite(correctionMs) || correctionMs < 0 || correctionMs > 3000
          || !Number.isFinite(maximumPredictionMs) || maximumPredictionMs <= 0 || maximumPredictionMs > 60000) {
        throw new RangeError('Invalid MAP motion limits');
      }
      this.correctionMs = correctionMs;
      this.maximumPredictionMs = maximumPredictionMs;
      this.cars = new Map();
    }
    clear() { this.cars.clear(); }
    delete(carId) { this.cars.delete(carId); }
    sample({ runId, carId, nowMs, raceElapsedMs, anchor, lapDurationMs, running, sourceFresh = true, rpm = null }) {
      if (!runId || !carId || !Number.isFinite(nowMs)) { this.delete(carId); return null; }
      let s = this.cars.get(carId);
      if (s && (s.runId !== runId || nowMs < s.at)) { this.delete(carId); s = null; }
      const filter = s?.rpmFilter ?? new RpmCoastSpeed();
      const velocity = filter.sample({ runId, nowMs, reading: rpm });
      const liveRpm = velocity.rpm !== null && velocity.rpm !== undefined;
      const bootChanged = Boolean(s?.rpmBoot && liveRpm && s.rpmBoot !== rpm.boot);
      if (s && bootChanged) {
        s.rpmFactor = null; s.rpmComplete = false; s.rpmReference = null;
      }
      const rpmBoot = liveRpm ? rpm.boot : s?.rpmBoot;
      // Before two accepted positions provide a scale, do not divide by the
      // tiny first RPM seen during launch and magnify the whole acceleration.
      const rpmReference = liveRpm && rpm.rpm > 0 && s?.rpmFactor == null
        ? Math.max(s?.rpmReference ?? 0, rpm.rpm) : s?.rpmReference ?? null;
      const valid = anchor && typeof anchor.key === 'string'
        && Number.isFinite(anchor.progress) && anchor.progress >= 0 && anchor.progress < 1
        && Number.isFinite(anchor.next) && anchor.next > anchor.progress && anchor.next <= 1
        && Number.isInteger(anchor.raceMs) && anchor.raceMs >= 0;
      const isNew = valid && (!s || anchor.raceMs > s.anchor.raceMs);
      if (s) {
        const dt = Math.max(0, nowMs - s.at);
        if (!s.rpmBoot && rpmBoot) s.rpmComplete = false;
        if (dt > 200 || !liveRpm || bootChanged) s.rpmComplete = false;
        // Never catch up an unobserved outage when data resumes. A new anchor
        // is required. Fresh heartbeat messages do not renew the anchor budget.
        if (!sourceFresh) s.needsObservation = true;
        if (running && s.running && sourceFresh && !s.needsObservation) {
          const advance = Math.min(dt, Math.max(0, this.maximumPredictionMs - s.ageMs));
          if (rpmBoot) {
            // Display estimate only. Never integrate a hidden tab's whole gap.
            const step = Math.min(advance, 200);
            const factor = s.rpmFactor ?? (rpmReference ? s.rate / rpmReference : 0);
            s.predicted += step * Math.min(1 / 3000, velocity.effectiveRpm * factor);
            s.rpmIntegral += step * velocity.effectiveRpm;
            s.rpmDuration += dt;
          } else s.predicted += advance * s.rate;
          s.ageMs += dt;
        } else if (dt > 0) s.rpmComplete = false;
        s.rpmFilter = filter; s.rpmBoot = rpmBoot; s.rpmReference = rpmReference;
        s.velocity = velocity;
        s.at = nowMs; s.running = running;
      }
      if (isNew && sourceFresh) {
        let rate = s?.rate ?? (Number.isFinite(lapDurationMs) && lapDurationMs >= 3000 ? 1 / lapDurationMs : 0);
        let rateSource = s?.rateSource || (rate ? 'lap-pace' : 'unknown');
        let anchorPhase = anchor.progress;
        if (s) {
          let delta = anchor.progress - s.anchor.progress;
          if (delta < -.65) delta += 1;
          else if (delta > .65) delta -= 1;
          anchorPhase = s.anchorPhase + delta;
          const duration = anchor.raceMs - s.anchor.raceMs;
          const measured = delta / duration;
          // A repeated/backwards anchor may correct position, but alone does
          // not prove stopped/reverse motion. Keep the previous forward pace.
          // These bounds are UI pace limits, not physical vehicle guarantees.
          if (duration >= 200 && duration <= 120000 && delta > .001
              && delta <= .5 && Math.abs(measured) <= 1 / 3000) {
            rate = rateSource === 'marker-interval' && Math.sign(rate) === Math.sign(measured)
              ? .5 * rate + .5 * measured : measured;
            rateSource = 'marker-interval';
          }
        }
        let rpmFactor = s?.rpmFactor ?? null;
        if (s?.rpmComplete && liveRpm && s.rpmIntegral > 0 && s.rpmDuration >= 200
            && Math.abs(s.rpmDuration - (anchor.raceMs - s.anchor.raceMs)) <= 500) {
          const delta = anchorPhase - s.anchorPhase;
          if (delta > .001 && delta <= .5 && delta / s.rpmDuration <= 1 / 3000) {
            rpmFactor = delta / s.rpmIntegral;
          }
        }
        // Terminal currentLapMs may describe the completed lap; never extrapolate
        // a newly accepted anchor while paused/finished from that clock.
        const age = running && Number.isFinite(raceElapsedMs) ? Math.max(0, raceElapsedMs - anchor.raceMs) : 0;
        // Current RPM cannot reconstruct the observation's transport delay.
        const predicted = anchorPhase + (rpmBoot ? 0 : rate * Math.min(age, this.maximumPredictionMs));
        s = { runId, anchor: { ...anchor }, anchorPhase, at: nowMs, ageMs: age, rate, rateSource,
          rpmFilter: filter, velocity, rpmBoot, rpmReference, rpmFactor,
          rpmIntegral: 0, rpmDuration: 0, rpmComplete: liveRpm,
          running, needsObservation: age >= this.maximumPredictionMs,
          predicted, rendered: s?.rendered ?? predicted, renderAt: s?.renderAt ?? nowMs,
          displayVelocity: s?.displayVelocity ?? 0,
          // A new accepted observation can settle while paused (e.g. finish).
          // An ordinary pause has no permission to keep advancing the display.
          settling: !running && Boolean(s),
          // Display is a loop; align equivalent lap copies to avoid a nearly
          // full-circle correction after a skipped or inconsistent observation.
          displayOffset: s ? Math.round(s.rendered - predicted) : 0 };
        this.cars.set(carId, s);
      }
      if (!s) return null;
      const target = approachMapMarker(s.predicted, s.anchorPhase, s.anchor);
      target.progress += s.displayOffset;
      const renderDt = Math.min(200, Math.max(0, nowMs - s.renderAt));
      s.renderAt = nowMs;
      const pace = Math.max(Number.isFinite(lapDurationMs) && lapDurationMs >= 3000
        ? 1 / lapDurationMs : s.rate, 1 / 120000);
      const blocked = !sourceFresh || s.needsObservation || s.ageMs >= this.maximumPredictionMs;
      if (running) s.settling = false;
      if (blocked || (!running && !s.settling)) {
        s.displayVelocity = 0;
      } else if (this.correctionMs === 0) {
        s.rendered = target.progress; s.displayVelocity = 0; s.settling = false;
      } else {
        const rawSpeed = !running ? 0 : s.rpmBoot
          ? Math.min(1 / 3000, s.velocity.effectiveRpm
            * (s.rpmFactor ?? (s.rpmReference ? s.rate / s.rpmReference : 0))) : s.rate;
        const forward = rawSpeed * target.velocityScale;
        const responseMs = this.correctionMs * (2 / 3);
        const acceleration = pace / 200;
        // Keep velocity across observations. Only the position residual changes
        // the requested speed; no fresh position tween starts at each marker.
        let desired = clamp(forward + (target.progress - s.rendered - forward * renderDt) / responseMs,
          -2 * pace, 2 * pace);
        const next = s.anchor.next + (s.anchorPhase - s.anchor.progress) + s.displayOffset;
        if (s.rendered <= next) {
          const distance = Math.max(0, next - s.rendered);
          const brakingSpeed = Math.max(0, Math.sqrt((acceleration * renderDt) ** 2
            + 2 * acceleration * distance) - acceleration * renderDt);
          desired = Math.min(desired, brakingSpeed);
        }
        const velocity = s.displayVelocity + clamp(desired - s.displayVelocity,
          -acceleration * renderDt, acceleration * renderDt);
        const position = s.rendered + (s.displayVelocity + velocity) * .5 * renderDt;
        if (s.rendered <= next && position >= next) {
          s.rendered = next; s.displayVelocity = 0;
        } else { s.rendered = position; s.displayVelocity = velocity; }
        // Snap only a sub-pixel settled residual, never a newly received marker.
        if (forward === 0 && Math.abs(s.rendered - target.progress) < 1e-6
            && Math.abs(s.displayVelocity) < pace * .02) {
          s.rendered = target.progress; s.displayVelocity = 0; s.settling = false;
        }
      }
      const state = !sourceFresh || s.needsObservation ? 'stale'
        : !running ? 'paused' : s.ageMs >= this.maximumPredictionMs ? 'awaiting-observation'
        : s.rpmBoot && s.velocity.source === 'telemetry-unknown' ? 'rpm-unavailable'
        : target.holding ? 'holding-checkpoint' : 'projected';
      return { courseProgress: ((s.rendered % 1) + 1) % 1, unwrappedProgress: s.rendered,
        anchorProgress: s.anchor.progress, anchorId: s.anchor.id, anchorKey: s.anchor.key,
        approachingMarker: target.approaching,
        state, rateSource: s.rateSource,
        speedSource: s.rpmBoot ? s.velocity.source : 'pace',
        rpmCalibrated: s.rpmFactor !== null, effectiveRpm: s.rpmBoot ? s.velocity.effectiveRpm : null,
        ageMs: s.ageMs, correcting: Math.abs(s.rendered - target.progress) > 1e-6,
        displayVelocity: s.displayVelocity,
        markerConfirmed: true, routeConfirmed: s.anchor.key.startsWith('route:') };
    }
  }

  return Object.freeze({
    DEFAULT_MAXIMUM_CARS,
    createDurationSampler,
    createLongTaskTracker,
    createObserverCars,
    createRaceFixture,
    createSvgPathLookup,
    markerOffset,
    normalizeFixtureCarCount,
    normalizeSnapshotRate,
    pointAtProgress,
    mapAnchorFromStanding,
    RouteMotionTracker,
    RpmCoastSpeed,
    mapRpmSample,
  });
}));
