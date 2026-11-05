(() => {
  'use strict';

  const roles = ['steering', 'throttle', 'brake', 'driveButton', 'paddleLeftButton', 'paddleRightButton', 'ffbPresetButton', 'menuButton'];
  const buttons = roles.slice(3);
  const units = ['steeringCenter', 'steeringLeft', 'steeringRight', 'throttleIdle', 'throttlePressed', 'brakeIdle', 'brakePressed'];
  const defaults = { steeringCenter: 0, steeringLeft: -1, steeringRight: 1, steeringInvert: false,
    steeringGain: 1, steeringDeadzone: 0.03, throttleIdle: -1, throttlePressed: 1,
    brakeIdle: -1, brakePressed: 1, throttleInvert: false, brakeInvert: false, pedalDeadzone: 0.05 };
  const normalizedId = id => String(id || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const require = (valid, message = '入力セットの形式または校正値が不正です。') => { if (!valid) throw new Error(message); };
  const exactKeys = (object, fields) => object && typeof object === 'object' && !Array.isArray(object)
    && Object.keys(object).length === fields.length && fields.every(k => Object.hasOwn(object, k));
  const finite = (n, lo, hi) => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
  const identifier = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(s) && !['__proto__', 'constructor', 'prototype'].includes(s);

  function deviceFor(pad) {
    return { id: pad.id, axes: pad.axes.length, buttons: pad.buttons.length, mapping: pad.mapping || '' };
  }
  function fingerprint(device) {
    return `${normalizedId(device.id)}|axes:${device.axes}|buttons:${device.buttons}|mapping:${device.mapping}`;
  }
  function validateDevice(d) {
    require(exactKeys(d, ['id', 'axes', 'buttons', 'mapping']));
    require(typeof d.id === 'string' && d.id.trim() && d.id.length <= 256 && !/[\x00-\x1f\x7f]/.test(d.id));
    require(Number.isInteger(d.axes) && finite(d.axes, 0, 64));
    require(Number.isInteger(d.buttons) && finite(d.buttons, 0, 128) && d.axes + d.buttons > 0);
    require(d.mapping === '' || d.mapping === 'standard');
    return d;
  }
  function sameBinding(a, b) { return a && b && a.device === b.device && a.kind === b.kind && a.index === b.index; }

  function validate(profile) {
    require(exactKeys(profile, ['version', 'id', 'name', 'revision', 'devices', 'bindings', 'calibration']));
    require(profile.version === 2 && identifier(profile.id) && Number.isInteger(profile.revision) && finite(profile.revision, 0, 2147483647));
    require(typeof profile.name === 'string' && profile.name.trim() && profile.name.length <= 80 && !/[\x00-\x1f\x7f]/.test(profile.name));
    const ds = profile.devices;
    require(ds && typeof ds === 'object' && !Array.isArray(ds) && Object.keys(ds).length >= 1 && Object.keys(ds).length <= 8);
    const fingerprints = new Set();
    for (const [key, d] of Object.entries(ds)) {
      require(identifier(key)); validateDevice(d);
      const fp = fingerprint(d);
      require(!fingerprints.has(fp), '同じ機器を重複登録できません。'); fingerprints.add(fp);
    }
    require(exactKeys(profile.bindings, roles));
    const used = new Set();
    for (const role of roles) {
      const b = profile.bindings[role];
      if (buttons.includes(role) && b === null) continue;
      require(exactKeys(b, ['device', 'kind', 'index']) && identifier(b.device) && Object.hasOwn(ds, b.device));
      require((b.kind === 'axis' || b.kind === 'button') && (role !== 'steering' || b.kind === 'axis')
        && (!buttons.includes(role) || b.kind === 'button'));
      require(Number.isInteger(b.index) && b.index >= 0 && b.index < ds[b.device][b.kind === 'axis' ? 'axes' : 'buttons']);
      used.add(b.device);
    }
    require(used.size === Object.keys(ds).length, '未使用機器は入力セットから外してください。');
    for (let i = 0; i < roles.length; i++) for (let j = i + 1; j < roles.length; j++) {
      if (!sameBinding(profile.bindings[roles[i]], profile.bindings[roles[j]])) continue;
      require(roles[i] === 'throttle' && roles[j] === 'brake' && profile.bindings.throttle.kind === 'axis', '入力の割当が重複しています。');
    }
    const c = profile.calibration;
    require(exactKeys(c, Object.keys(defaults)));
    for (const key of units) require(finite(c[key], -1, 1));
    for (const key of ['steeringInvert', 'throttleInvert', 'brakeInvert']) require(typeof c[key] === 'boolean');
    require(finite(c.steeringGain, 0.1, 10) && finite(c.steeringDeadzone, 0, 0.5) && finite(c.pedalDeadzone, 0, 0.5));
    const left = c.steeringLeft - c.steeringCenter, right = c.steeringRight - c.steeringCenter;
    require(Math.abs(left) >= 0.15 && Math.abs(right) >= 0.15 && left * right < 0);
    for (const role of ['throttle', 'brake']) {
      require(Math.abs(c[role + 'Pressed'] - c[role + 'Idle']) >= 0.15);
      if (profile.bindings[role].kind === 'button') require(c[role + 'Idle'] >= 0 && c[role + 'Pressed'] >= 0);
    }
    if (sameBinding(profile.bindings.throttle, profile.bindings.brake))
      require((c.throttlePressed - c.throttleIdle) * (c.brakePressed - c.brakeIdle) < 0);
    return profile;
  }

  function validateStore(store) {
    require(exactKeys(store, ['version', 'activeSetId', 'profiles']) && store.version === 2 && Array.isArray(store.profiles) && store.profiles.length <= 32);
    const ids = new Set();
    for (const p of store.profiles) { validate(p); require(p.revision >= 1 && !ids.has(p.id)); ids.add(p.id); }
    require(store.activeSetId === '' || ids.has(store.activeSetId));
    return store;
  }

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const deadzone = (v, d) => Math.abs(v) <= d ? 0 : Math.sign(v) * ((Math.abs(v) - d) / (1 - d));
  function normalize(raw, c) {
    const value = c.steeringInvert ? -raw.steering : raw.steering;
    const center = c.steeringInvert ? -c.steeringCenter : c.steeringCenter;
    const left = c.steeringInvert ? -c.steeringRight : c.steeringLeft;
    const right = c.steeringInvert ? -c.steeringLeft : c.steeringRight;
    const steering = value < center ? -Math.min(1, Math.abs(value - center) / Math.max(0.001, Math.abs(center - left)))
      : Math.min(1, Math.abs(value - center) / Math.max(0.001, Math.abs(right - center)));
    // As in V1, the measured idle/pressed endpoints define pedal direction. Do not
    // change existing invert semantics while introducing multiple input sources.
    const pedal = role => deadzone(clamp((raw[role] - c[role + 'Idle']) / (c[role + 'Pressed'] - c[role + 'Idle']), 0, 1), c.pedalDeadzone);
    return { steering: clamp(deadzone(steering, c.steeringDeadzone) * c.steeringGain, -1, 1), throttle: pedal('throttle'), brake: pedal('brake') };
  }

  function createResolver(inputProfile) {
    // Own a validated copy: a caller editing the wizard must not mutate a live set.
    const profile = validate(JSON.parse(JSON.stringify(inputProfile)));
    const deviceKeys = Object.keys(profile.devices);
    let topology = [], resolved = {}, resolutionError = '', previousSelection = '', baseline = true;
    let previousButtons = {}, connectedBefore = false;
    const failed = (reason, changed = false) => {
      baseline = true; connectedBefore = false;
      return { ok: false, reason, changed, stopRequired: true, values: { steering: 0, throttle: 0, brake: 0 }, buttons: {}, edges: {}, timestamps: {} };
    };
    function read(pads) {
      if (!pads || !Number.isInteger(pads.length)) return failed('入力機器の読取りに失敗しました。');
      let topologyChanged = pads.length !== topology.length;
      for (let i = 0; i < pads.length && !topologyChanged; i++) {
        const p = pads[i], t = topology[i];
        topologyChanged = (p?.id !== t?.id || p?.index !== t?.index || p?.connected !== t?.connected
          || p?.axes?.length !== t?.axes || p?.buttons?.length !== t?.buttons || p?.mapping !== t?.mapping);
      }
      let changed = false;
      if (topologyChanged) {
        topology = Array.from(pads, p => p && ({ id: p.id, index: p.index, connected: p.connected,
          axes: p.axes?.length, buttons: p.buttons?.length, mapping: p.mapping }));
        const next = {}, indices = new Set(); resolutionError = '';
        for (const key of deviceKeys) {
          const wanted = fingerprint(profile.devices[key]);
          const found = [];
          for (let i = 0; i < pads.length; i++) {
            const p = pads[i];
            if (p?.connected && p.axes && p.buttons && fingerprint(deviceFor(p)) === wanted) found.push(i);
          }
          if (found.length !== 1) { resolutionError = found.length ? '同型機器が複数あり入力元を判別できません。' : '必要な入力機器が未接続です。'; break; }
          const slot = found[0];
          if (!Number.isInteger(pads[slot].index) || pads[slot].index < 0 || indices.has(pads[slot].index)) { resolutionError = '入力機器の番号が不正です。'; break; }
          indices.add(pads[slot].index); next[key] = slot;
        }
        const selection = deviceKeys.map(k => `${k}:${next[k]}:${pads[next[k]]?.index}`).join('|');
        changed = previousSelection !== '' && previousSelection !== selection;
        previousSelection = selection; resolved = next;
        if (changed || resolutionError) baseline = true;
      }
      if (resolutionError || deviceKeys.some(k => resolved[k] === undefined)) return failed(resolutionError || '必要な入力機器が未接続です。', changed);
      const raw = {}, pressed = {}, edges = {}, timestamps = {};
      for (const key of deviceKeys) timestamps[key] = pads[resolved[key]].timestamp;
      for (const role of roles) {
        const b = profile.bindings[role];
        if (!b) { pressed[role] = false; edges[role] = false; continue; }
        const p = pads[resolved[b.device]];
        const sample = b.kind === 'axis' ? p.axes[b.index] : p.buttons[b.index];
        if (b.kind === 'axis' && typeof sample !== 'number') return failed('軸入力の形式が不正です。', changed);
        const value = typeof sample === 'number' ? sample : sample?.value;
        if (!finite(value, b.kind === 'axis' ? -1 : 0, 1) || (b.kind === 'button' && typeof sample !== 'number' && typeof sample?.pressed !== 'boolean'))
          return failed('割当済み入力の値が不正です。', changed);
        if (buttons.includes(role)) {
          pressed[role] = value >= 0.5 || sample?.pressed === true;
          edges[role] = !baseline && pressed[role] && !previousButtons[role];
        } else raw[role] = value;
      }
      const stopRequired = changed && connectedBefore;
      previousButtons = pressed; baseline = false; connectedBefore = true;
      return { ok: true, reason: '', changed, stopRequired, values: normalize(raw, profile.calibration), buttons: pressed, edges, timestamps };
    }
    return { profile, read, resetEdges() { baseline = true; } };
  }

  // Calibration only: snapshots/candidate search are not used in the driving poll.
  function snapshot(pads) {
    const result = {}, seen = new Set();
    for (const p of pads || []) {
      if (!p?.connected) continue;
      const device = validateDevice(deviceFor(p)), key = fingerprint(device);
      require(!seen.has(key), '同型機器が複数あります。未使用の機器を外してください。'); seen.add(key);
      const axes = Array.from(p.axes), values = Array.from(p.buttons, b => typeof b === 'number' ? b : b.value);
      require(axes.every(v => finite(v, -1, 1)) && values.every(v => finite(v, 0, 1)), '入力値が不正です。');
      result[key] = { device, axes, buttons: values, index: p.index };
    }
    return result;
  }
  function candidates(base, current, { kind, excluded = [], threshold = 0.15 } = {}) {
    require(Object.keys(base).length === Object.keys(current).length && Object.keys(base).every(k => current[k] && current[k].index === base[k].index), '校正中に機器構成が変わりました。Restartしてください。');
    const result = [];
    for (const [device, now] of Object.entries(current)) for (const type of ['axis', 'button']) {
      if (kind && kind !== type) continue;
      const field = type === 'axis' ? 'axes' : 'buttons';
      now[field].forEach((value, index) => {
        if (excluded.some(b => b && b.device === device && b.kind === type && b.index === index)) return;
        const before = base[device][field][index], delta = Math.abs(value - before);
        if (delta >= threshold) result.push({ device, kind: type, index, before, value, delta });
      });
    }
    return result;
  }

  function importV1(profile, id, name) {
    // Caller explicitly selects import; V1 files/settings are never overwritten.
    const c = profile.calibration, bindings = {};
    for (const role of roles) {
      const isButton = buttons.includes(role);
      const b = c[isButton ? role : role + 'Button'];
      const a = c[role + 'Axis'];
      bindings[role] = isButton ? b < 0 ? null : { device: 'wheel', kind: 'button', index: b }
        : { device: 'wheel', kind: b >= 0 ? 'button' : 'axis', index: b >= 0 ? b : a };
    }
    const calibration = Object.fromEntries(Object.keys(defaults).map(k => [k, c[k]]));
    return validate({ version: 2, id, name, revision: 0, devices: { wheel: { id: profile.id,
      axes: profile.axes, buttons: profile.buttons, mapping: profile.gamepadMapping } }, bindings, calibration });
  }

  window.MomoInputSet = { roles, buttons, defaults, normalizedId, deviceFor, fingerprint, validateDevice,
    sameBinding, validate, validateStore, normalize, createResolver, snapshot, candidates, importV1 };
})();
