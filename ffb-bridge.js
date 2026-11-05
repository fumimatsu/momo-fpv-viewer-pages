(() => {
  'use strict';

  const DEFAULT_URL = 'ws://127.0.0.1:24725';

  function createImpactPreviewV1(payload, stream, carId, enabled, nowMs) {
    const motion = createMotionSampleV4(stream, enabled, nowMs);
    if (!motion.valid || !carId || payload?.v !== 2 || payload.k !== 'e'
        || payload.src !== 'imu0' || payload.boot !== motion.bootId
        || payload.e?.n !== 'impact_candidate'
        || !Number.isInteger(payload.seq) || payload.seq < 0 || payload.seq > 0xffffffff
        || !Number.isSafeInteger(payload.t_us) || payload.t_us < 0
        || !Number.isFinite(payload.e.m) || payload.e.m < 5 || payload.e.m > 1000
        || !Number.isFinite(payload.e.j) || payload.e.j < 80 || payload.e.j > 1000000
        || !Array.isArray(payload.e.a) || payload.e.a.length !== 3
        || !payload.e.a.every(v => Number.isFinite(v) && Math.abs(v) <= 1.01)) return null;
    // Use the latest state clock to reject delayed candidates; event arrival
    // itself must not make a stale IMU state appear fresh.
    const ageMs = (stream.state.t_us - payload.t_us) / 1000 + (nowMs - stream.lastStateAt);
    if (!Number.isFinite(ageMs) || ageMs < -100 || ageMs > 150) return null;
    return { eventId: `${carId}:${payload.boot}:${payload.seq}`, lateralAxis: payload.e.a[1] };
  }

  // Use the state packet's identity, not the stream's most recent event identity.
  function createMotionSampleV4(stream, enabled, nowMs) {
    const p = stream?.state;
    const linear = p?.m?.l;
    let ageMs = nowMs - stream?.lastStateAt;
    const maxAgeMs = stream?.staleThresholdMs;
    if (!enabled || stream?.stale || p?.v !== 2 || p?.k !== 's'
        || !Array.isArray(p?.q?.f) || !p.q.f.includes('flu_axes') || !p.q.f.includes('imu_fusion_v1')
        || p?.q?.c?.[0] !== 2 || !Array.isArray(linear) || linear.length !== 3
        || !linear.every((v) => Number.isFinite(v) && Math.abs(v) <= 1000)
        || !Number.isFinite(p?.m?.y) || Math.abs(p.m.y) > 1000
        || typeof p.boot !== 'string' || !p.boot.trim() || p.boot !== p.boot.trim() || p.boot.length > 16
        || !Number.isInteger(p.seq) || p.seq < 0 || p.seq > 0xffffffff
        || !Number.isSafeInteger(p.t_us) || p.t_us < 0
        || !Number.isInteger(p.q.p) || p.q.p < 1000 || p.q.p > 1000000
        || !Number.isFinite(ageMs) || ageMs < 0
        || !Number.isFinite(maxAgeMs) || maxAgeMs < 50 || maxAgeMs > 5000 || ageMs > maxAgeMs) {
      return { valid: false };
    }
    const acquisition = p.q.f.includes('imu_acquisition_v1');
    let sequence = p.seq;
    let sampleTimeUs = p.t_us;
    let yawRateRadPerSec = p.m.y;
    if (acquisition) {
      const a = p.q.a;
      if (!Array.isArray(a) || a.length !== 3
          || !Number.isInteger(a[0]) || a[0] < 0 || a[0] > 0xffffffff
          || !Number.isSafeInteger(a[1]) || a[1] <= 0 || a[1] > p.t_us
          || !Number.isInteger(a[2]) || a[2] < 0 || a[2] > 100
          || a[2] * 1000 < p.t_us - a[1]
          || !Number.isFinite(p.m.yc) || p.m.yc < -32.768 || p.m.yc > 32.767) {
        return { valid: false };
      }
      [sequence, sampleTimeUs] = a;
      ageMs += a[2];
      if (ageMs > maxAgeMs) return { valid: false };
      yawRateRadPerSec = p.m.yc;
    } else if (Object.prototype.hasOwnProperty.call(p.q, 'a') || Object.prototype.hasOwnProperty.call(p.m, 'yc')) {
      // A broken new packet must never become a legacy FFB input.
      return { valid: false };
    }
    return {
      valid: true, source: 'imu_fusion_v1', bootId: p.boot, sequence,
      sampleTimeUs, periodUs: p.q.p, ageMs, maxAgeMs,
      linearMps2: linear.slice(), yawRateRadPerSec,
    };
  }

  function parseJson(value) {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }

  function collectCompatibilityInfo() {
    const gamepads = navigator.getGamepads
      ? Array.from(navigator.getGamepads()).filter(Boolean).map((gamepad) => ({
        id: String(gamepad.id || '').slice(0, 256),
        index: gamepad.index,
        mapping: String(gamepad.mapping || '').slice(0, 32),
        axes: gamepad.axes.length,
        buttons: gamepad.buttons.length,
      }))
      : [];
    return {
      userAgent: String(navigator.userAgent || '').slice(0, 512),
      platform: String(navigator.platform || '').slice(0, 128),
      gamepads,
    };
  }

  class FfbBridgeClient {
    constructor(options = {}) {
      this.url = options.url || DEFAULT_URL;
      this.onState = typeof options.onState === 'function' ? options.onState : () => {};
      this.ws = null;
      this.connected = false;
      this.connecting = false;
      this.acquired = false;
      this.devices = [];
      this.selectedDeviceId = '';
      this.deviceProfile = null;
      this.deviceCapabilities = null;
      this.protocol = 0;
      this.features = [];
      this.lastError = '';
      this.updateRequired = false;
      this.lastStatus = null;
      this.heartbeatId = 0;
    }

    snapshot() {
      return {
        url: this.url,
        connected: this.connected,
        connecting: this.connecting,
        acquired: this.acquired,
        devices: this.devices,
        selectedDeviceId: this.selectedDeviceId,
        deviceProfile: this.deviceProfile,
        deviceCapabilities: this.deviceCapabilities,
        protocol: this.protocol,
        features: this.features.slice(),
        lastError: this.lastError,
        updateRequired: this.updateRequired,
        lastStatus: this.lastStatus,
      };
    }

    emitState() {
      this.onState(this.snapshot());
    }

    connect(url = this.url) {
      this.url = url || DEFAULT_URL;
      if (this.connected || this.connecting) return;
      this.connecting = true;
      this.lastError = '';
      this.emitState();
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.addEventListener('open', () => {
        this.connected = true;
        this.connecting = false;
        this.send({ type: 'hello', client: 'momo-fpv-viewer', protocol: 2, compatibility: collectCompatibilityInfo() });
        this.listDevices();
        this.startHeartbeat();
        this.emitState();
      });
      ws.addEventListener('message', (event) => this.handleMessage(parseJson(event.data)));
      ws.addEventListener('close', () => {
        this.stopHeartbeat();
        if (this.ws === ws) this.ws = null;
        this.connected = false;
        this.connecting = false;
        this.acquired = false;
        this.deviceProfile = null;
        this.deviceCapabilities = null;
        this.protocol = 0;
        this.features = [];
        this.updateRequired = false;
        this.lastStatus = null;
        this.emitState();
      });
      ws.addEventListener('error', () => {
        this.lastError = 'Bridge WebSocket error.';
        this.emitState();
      });
    }

    handleMessage(message) {
      if (!message || typeof message.type !== 'string') return;
      if (message.type === 'helloAck') {
        this.protocol = Number.isInteger(message.protocol) ? message.protocol : 0;
        this.features = Array.isArray(message.features)
          ? message.features.filter((feature) => typeof feature === 'string')
          : [];
        this.updateRequired = !this.supportsFeature('vehicleDynamicsV4');
        this.lastError = this.updateRequired ? 'FFB Bridge の更新が必要です。' : '';
        if (this.updateRequired) this.stopAll();
      } else if (message.type === 'deviceList') {
        this.devices = Array.isArray(message.devices) ? message.devices : [];
      } else if (message.type === 'acquired') {
        this.acquired = !!message.ok;
        if (message.ok) {
          this.selectedDeviceId = String(message.deviceId || this.selectedDeviceId);
          this.deviceProfile = message.profile || null;
          this.deviceCapabilities = message.capabilities || null;
        }
      } else if (message.type === 'ffbStatus') {
        this.lastStatus = message;
        if (!this.updateRequired && message.dynamics?.enabled === true) this.lastError = '';
      } else if (message.type === 'error') {
        this.lastError = `${message.code || 'ERROR'}: ${message.message || ''}`.trim();
      }
      this.emitState();
    }

    send(message) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
      this.ws.send(JSON.stringify(message));
      return true;
    }

    listDevices() { return this.send({ type: 'listDevices' }); }

    acquire(deviceId) {
      this.selectedDeviceId = String(deviceId || '');
      return this.send({
        type: 'acquireDevice',
        deviceId: this.selectedDeviceId,
        preferExclusive: true,
        compatibility: collectCompatibilityInfo(),
      });
    }

    supportsFeature(feature) {
      return this.features.includes(feature);
    }

    sendVehicleDynamics(state) {
      if (!this.connected || !this.acquired) return false;
      if (!this.supportsFeature('vehicleDynamicsV4')) return false;
      return this.send({ ...state, type: 'setVehicleDynamics', schemaVersion: 4 });
    }

    sendDashboardTelemetry(state) {
      if (!this.connected || !this.acquired || !this.supportsFeature('dashboardTelemetryV1')) return false;
      return this.send({ ...state, type: 'setDashboardTelemetry', schemaVersion: 1 });
    }

    clearDashboard() {
      return this.sendDashboardTelemetry({
        enabled: false,
        speedFresh: false,
        speedKph: 0,
        rpmFresh: false,
        rpmRatio: 0,
        sourceAgeMs: 0,
        sourceMaxAgeMs: 500,
      });
    }

    triggerVehicleImpact(event) {
      if (!this.connected || !this.acquired || !this.supportsFeature('vehicleImpactV1')) return false;
      // An older Bridge would interpret a road event as a full collision kick.
      if (event?.impactKind === 'road_impact' && !this.supportsFeature('vehicleImpactKindsV1')) return false;
      return this.send({ ...event, type: 'vehicleImpact', schemaVersion: 1 });
    }

    previewVehicleImpact(event) {
      if (!this.connected || !this.acquired || !this.supportsFeature('vehicleImpactPreviewV1')) return false;
      return this.send({ ...event, type: 'previewVehicleImpact', schemaVersion: 1, sentAtUnixMs: Date.now() });
    }

    stopAll() { return this.send({ type: 'stopAll' }); }

    disconnect() {
      this.stopAll();
      this.stopHeartbeat();
      try { this.ws?.close(); } catch {}
      this.ws = null;
      this.connected = false;
      this.connecting = false;
      this.acquired = false;
      this.deviceProfile = null;
      this.deviceCapabilities = null;
      this.protocol = 0;
      this.features = [];
      this.updateRequired = false;
      this.lastStatus = null;
      this.emitState();
    }

    startHeartbeat() {
      this.stopHeartbeat();
      this.heartbeatId = window.setInterval(() => this.send({ type: 'ping', timeMs: Date.now() }), 1000);
    }

    stopHeartbeat() {
      if (!this.heartbeatId) return;
      window.clearInterval(this.heartbeatId);
      this.heartbeatId = 0;
    }
  }

  window.FpvFfbBridge = { FfbBridgeClient, DEFAULT_URL, createMotionSampleV4, createImpactPreviewV1 };
})();
