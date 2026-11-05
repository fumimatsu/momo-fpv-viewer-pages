(function initImuDriveCalibrationModule(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.MomoImuDriveCalibration = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  const IMU_SOURCE = 'imu0';
  const FUSION_CAPABILITY = 'imu_fusion_v1';
  const STATES = Object.freeze({
    IDLE: 'idle',
    WAITING: 'waiting',
    CALIBRATING: 'calibrating',
    READY: 'ready',
    DEGRADED: 'degraded',
  });
  const FAILURE_REASONS = Object.freeze({
    1: 'unstable',
    2: 'moving',
    3: 'sensor_invalid',
    4: 'timeout',
  });

  function isFusionPayload(payload) {
    return payload?.v === 2
      && payload?.k === 's'
      && payload?.src === IMU_SOURCE
      && Array.isArray(payload?.q?.f)
      && payload.q.f.includes(FUSION_CAPABILITY)
      && Array.isArray(payload.q.c)
      && payload.q.c.length === 3;
  }

  function defaultCalibrationId() {
    const values = new Uint32Array(1);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(values);
    } else {
      values[0] = Math.floor(Math.random() * 0x100000000) >>> 0;
    }
    return values[0] || 1;
  }

  function createController(options = {}) {
    const now = typeof options.now === 'function' ? options.now : () => Date.now();
    const sendCommand = typeof options.sendCommand === 'function' ? options.sendCommand : () => false;
    const onChange = typeof options.onChange === 'function' ? options.onChange : () => {};
    const createCalibrationId = typeof options.createCalibrationId === 'function'
      ? options.createCalibrationId
      : defaultCalibrationId;
    const retryMs = Math.max(50, Number(options.retryMs) || 250);
    const timeoutMs = Math.max(retryMs, Number(options.timeoutMs) || 3500);
    const staleFloorMs = Math.max(250, Number(options.staleFloorMs) || 500);
    const staleCeilingMs = Math.max(staleFloorMs, Number(options.staleCeilingMs) || 2000);
    const stalePeriodMultiplier = Math.max(3, Number(options.stalePeriodMultiplier) || 6);
    const recoveryHoldMs = Math.max(200, Number(options.recoveryHoldMs) || 200);
    const recoveryMinSamples = Math.max(3, Number(options.recoveryMinSamples) || 3);
    let lastReadySample = null;
    let recovery = null;
    let recoveryCount = 0;

    let current = {
      driveRequested: false,
      state: STATES.IDLE,
      reason: '',
      bootId: '',
      calibrationId: 0,
      startedAtMs: 0,
      lastTelemetryAtMs: 0,
      periodUs: 0,
      nextRetryAtMs: 0,
      commandAttempts: 0,
    };

    function snapshot() {
      return Object.freeze({
        driveRequested: current.driveRequested,
        state: current.state,
        reason: current.reason,
        bootId: current.bootId,
        calibrationId: current.calibrationId,
        commandAttempts: current.commandAttempts,
        recoveryAllowed: current.state === STATES.DEGRADED
          && ['telemetry_stale', 'telemetry_recovering'].includes(current.reason),
        recoveryPending: recovery !== null,
        recoverySampleCount: recovery?.count || 0,
        recoveryCount,
        lastTelemetryAgeMs: current.lastTelemetryAtMs > 0 ? Math.max(0, now() - current.lastTelemetryAtMs) : null,
        driveAllowed: current.driveRequested
          && (current.state === STATES.READY || current.state === STATES.DEGRADED),
        imuEffectsEnabled: current.driveRequested && current.state === STATES.READY,
      });
    }

    function publish(previous) {
      const next = snapshot();
      onChange(next, previous);
      return next;
    }

    function transition(patch) {
      const previous = snapshot();
      current = { ...current, ...patch };
      return publish(previous);
    }

    function degrade(reason) {
      recovery = null;
      return transition({
        state: STATES.DEGRADED,
        reason: reason || 'unknown',
        nextRetryAtMs: 0,
      });
    }

    function commandLine() {
      return `IMU:LEVEL:${current.bootId}:${current.calibrationId}`;
    }

    function transmitCalibrationCommand(atMs, force = false) {
      if (current.state !== STATES.CALIBRATING || (!force && atMs < current.nextRetryAtMs)) {
        return false;
      }
      sendCommand(commandLine());
      current.commandAttempts += 1;
      current.nextRetryAtMs = atMs + retryMs;
      return true;
    }

    function beginCalibration(payload, arrivalMs) {
      const calibrationId = Number(createCalibrationId()) >>> 0 || 1;
      const atMs = now();
      transition({
        state: STATES.CALIBRATING,
        reason: '',
        bootId: payload.boot,
        calibrationId,
        startedAtMs: atMs,
        lastTelemetryAtMs: arrivalMs,
        periodUs: payload.q.p,
        nextRetryAtMs: atMs,
        commandAttempts: 0,
      });
      transmitCalibrationCommand(atMs, true);
      return snapshot();
    }

    function acceptInitialPayload(payload, arrivalMs) {
      if (!payload || payload.src !== IMU_SOURCE || payload.k !== 's') {
        return snapshot();
      }
      if (!isFusionPayload(payload)) {
        return degrade('unsupported');
      }
      return beginCalibration(payload, arrivalMs);
    }

    function start(initialPayload = null, arrivalMs = now(), startOptions = {}) {
      if (current.driveRequested) return snapshot();
      lastReadySample = recovery = null;
      recoveryCount = 0;
      const atMs = now();
      if (startOptions.bypass === true) {
        return transition({
          driveRequested: true,
          state: STATES.DEGRADED,
          reason: 'test_mode',
          bootId: '',
          calibrationId: 0,
          startedAtMs: atMs,
          lastTelemetryAtMs: 0,
          periodUs: 0,
          nextRetryAtMs: 0,
          commandAttempts: 0,
        });
      }
      transition({
        driveRequested: true,
        state: STATES.WAITING,
        reason: 'telemetry_wait',
        bootId: '',
        calibrationId: 0,
        startedAtMs: atMs,
        lastTelemetryAtMs: 0,
        periodUs: 0,
        nextRetryAtMs: 0,
        commandAttempts: 0,
      });
      return acceptInitialPayload(initialPayload, arrivalMs);
    }

    function stop() {
      if (!current.driveRequested && current.state === STATES.IDLE) return snapshot();
      lastReadySample = recovery = null;
      recoveryCount = 0;
      return transition({
        driveRequested: false,
        state: STATES.IDLE,
        reason: '',
        bootId: '',
        calibrationId: 0,
        startedAtMs: 0,
        lastTelemetryAtMs: 0,
        periodUs: 0,
        nextRetryAtMs: 0,
        commandAttempts: 0,
      });
    }

    function staleThresholdMs() {
      return Math.min(staleCeilingMs, Math.max(staleFloorMs, (current.periodUs / 1000) * stalePeriodMultiplier));
    }

    // Keep calibration identity, never held acceleration. Recovery requires advancing source samples.
    function freshSample(payload, arrivalMs, atMs) {
      const linear = payload.m?.l;
      if (!Array.isArray(linear) || linear.length !== 3
          || !linear.every(v => Number.isFinite(v) && Math.abs(v) <= 1000)
          || !payload.q.f.includes('flu_axes') || !Number.isFinite(payload.m?.y) || Math.abs(payload.m.y) > 1000
          || !Number.isInteger(payload.seq) || payload.seq < 0 || payload.seq > 0xffffffff
          || !Number.isSafeInteger(payload.t_us) || payload.t_us < 0
          || !Number.isInteger(payload.q.p) || payload.q.p < 1000 || payload.q.p > 1000000
          || !Number.isFinite(arrivalMs) || atMs < arrivalMs || atMs - arrivalMs > 100) return null;
      let sequence = payload.seq, timeUs = payload.t_us, ageMs = atMs - arrivalMs;
      if (payload.q.f.includes('imu_acquisition_v1')) {
        const a = payload.q.a;
        if (!Array.isArray(a) || a.length !== 3 || !Number.isInteger(a[0]) || a[0] < 0 || a[0] > 0xffffffff
            || !Number.isSafeInteger(a[1]) || a[1] <= 0 || a[1] > payload.t_us
            || !Number.isInteger(a[2]) || a[2] < 0 || a[2] > 100 || a[2] * 1000 < payload.t_us - a[1]
            || !Number.isFinite(payload.m.yc) || payload.m.yc < -32.768 || payload.m.yc > 32.767) return null;
        [sequence, timeUs] = a;
        ageMs += a[2];
      } else if (Object.prototype.hasOwnProperty.call(payload.q, 'a') || Object.prototype.hasOwnProperty.call(payload.m, 'yc')) return null;
      return ageMs <= 100 ? { sequence, timeUs, atMs } : null;
    }

    function advances(sample, previous) {
      if (!previous) return true;
      const delta = (sample.sequence - previous.sequence + 0x100000000) % 0x100000000;
      return delta > 0 && delta < 0x80000000 && sample.timeUs > previous.timeUs;
    }

    function resumeTelemetry(payload, arrivalMs) {
      if (!snapshot().recoveryAllowed) return snapshot();
      if (!isFusionPayload(payload)) return degrade('capability_lost');
      if (payload.boot !== current.bootId) return degrade('boot_changed');
      if (payload.q.c[0] !== 2 || payload.q.c[1] !== current.calibrationId || payload.q.c[2] !== 0)
        return degrade('calibration_state_changed');
      if (!Array.isArray(payload.m?.l) || payload.m.l.length !== 3
          || !payload.m.l.every(v => Number.isFinite(v) && Math.abs(v) <= 1000)) return degrade('fused_value_missing');
      const atMs = now();
      const sample = freshSample(payload, arrivalMs, atMs);
      current.lastTelemetryAtMs = arrivalMs;
      current.periodUs = payload.q.p;
      const maxGapMs = Math.max(100, Math.min(staleThresholdMs(), current.periodUs / 1000 * 3));
      if (!sample || !advances(sample, lastReadySample)) {
        if (recovery) return degrade('telemetry_stale');
        return snapshot();
      }
      if (recovery && !advances(sample, recovery.last)) {
        if (atMs - recovery.last.atMs > maxGapMs) return degrade('telemetry_stale');
        return snapshot();
      }
      if (!recovery || atMs - recovery.last.atMs > maxGapMs || (sample.timeUs - recovery.last.timeUs) / 1000 > maxGapMs) {
        recovery = { firstAtMs: atMs, last: sample, count: 1 };
        return transition({ reason: 'telemetry_recovering' });
      }
      recovery.last = sample;
      recovery.count += 1;
      if (recovery.count >= recoveryMinSamples && atMs - recovery.firstAtMs >= recoveryHoldMs) {
        lastReadySample = sample;
        recovery = null;
        recoveryCount += 1;
        return transition({ state: STATES.READY, reason: 'telemetry_resumed' });
      }
      return snapshot();
    }

    function ingest(payload, arrivalMs = now()) {
      if (!current.driveRequested || current.state === STATES.IDLE) {
        return snapshot();
      }
      if (!payload || payload.src !== IMU_SOURCE || payload.k !== 's') return snapshot();
      if (current.state === STATES.DEGRADED) return resumeTelemetry(payload, arrivalMs);
      if (current.state === STATES.WAITING) return acceptInitialPayload(payload, arrivalMs);
      if (!isFusionPayload(payload)) return degrade('capability_lost');
      if (payload.boot !== current.bootId) return degrade('boot_changed');

      if (current.state === STATES.READY && arrivalMs - current.lastTelemetryAtMs > staleThresholdMs()) {
        degrade('telemetry_stale');
        return resumeTelemetry(payload, arrivalMs);
      }

      current.lastTelemetryAtMs = arrivalMs;
      current.periodUs = payload.q.p;
      const [calibrationState, calibrationId, failureReason] = payload.q.c;
      if (current.state === STATES.CALIBRATING) {
        if (calibrationId !== current.calibrationId) return snapshot();
        if (calibrationState === 3) return degrade(FAILURE_REASONS[failureReason] || 'calibration_failed');
        if (calibrationState === 2) {
          if (!Array.isArray(payload.m?.l) || payload.m.l.length !== 3) {
            return degrade('fused_value_missing');
          }
          lastReadySample = freshSample(payload, arrivalMs, now());
          return transition({ state: STATES.READY, reason: '', nextRetryAtMs: 0 });
        }
        return snapshot();
      }

      if (current.state === STATES.READY) {
        if (calibrationId !== current.calibrationId || calibrationState !== 2) {
          return degrade('calibration_state_changed');
        }
        if (!Array.isArray(payload.m?.l) || payload.m.l.length !== 3) {
          return degrade('fused_value_missing');
        }
        const sample = freshSample(payload, arrivalMs, now());
        if (sample && advances(sample, lastReadySample)) lastReadySample = sample;
      }
      return snapshot();
    }

    function tick(atMs = now()) {
      if (!current.driveRequested) return snapshot();
      if (current.state === STATES.WAITING) {
        if (atMs - current.startedAtMs >= timeoutMs) return degrade('telemetry_timeout');
        return snapshot();
      }
      if (current.state === STATES.CALIBRATING) {
        if (atMs - current.startedAtMs >= timeoutMs) return degrade('timeout');
        transmitCalibrationCommand(atMs);
        return snapshot();
      }
      if (current.state === STATES.READY) {
        const staleMs = staleThresholdMs();
        if (atMs - current.lastTelemetryAtMs > staleMs) return degrade('telemetry_stale');
      }
      if (recovery && atMs - recovery.last.atMs > Math.max(100, Math.min(staleThresholdMs(), current.periodUs / 1000 * 3)))
        return degrade('telemetry_stale');
      return snapshot();
    }

    function retryNow(atMs = now()) {
      if (current.state === STATES.CALIBRATING) transmitCalibrationCommand(atMs, true);
      return snapshot();
    }

    return Object.freeze({ ingest, retryNow, snapshot, start, stop, tick });
  }

  return Object.freeze({
    FAILURE_REASONS,
    FUSION_CAPABILITY,
    IMU_SOURCE,
    STATES,
    createController,
    isFusionPayload,
  });
}));
