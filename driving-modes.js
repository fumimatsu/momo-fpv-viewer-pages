(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MomoDrivingModes = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const profiles = Object.freeze({
    kids: Object.freeze({ id: 'kids', label: 'キッズ', gearCount: 2, boostEnabled: false }),
    normal: Object.freeze({ id: 'normal', label: 'ノーマル', gearCount: 3, boostEnabled: true }),
    expert: Object.freeze({ id: 'expert', label: 'エキスパート', gearCount: 5, boostEnabled: false }),
  });
  function parsePolicy(payload) {
    // Existing Relays support normal gearing, but cannot select new profiles.
    if (payload.drivingMode === undefined && payload.boostEnabled === undefined) {
      return Number.isInteger(payload.gear) && payload.gear >= 1 && payload.gear <= 4 ? undefined : null;
    }
    const profile = Object.hasOwn(profiles, payload.drivingMode) ? profiles[payload.drivingMode] : null;
    if (!profile || payload.normalGearMax !== profile.gearCount
        || payload.boostEnabled !== profile.boostEnabled) return null;
    const active = payload.boostState === 'active';
    if (!Number.isInteger(payload.gear) || payload.gear < 1
        || (active ? !profile.boostEnabled || payload.gear !== 4 : payload.gear > profile.gearCount)) return null;
    if (!profile.boostEnabled && (payload.boost !== 0 || payload.boostRemainingMs !== 0)) return null;
    return profile;
  }
  function gearAction(profile, requested, boostState) {
    const gear = Number(requested);
    if (!profile || boostState === 'active' || !Number.isInteger(gear) || gear < 1) return null;
    if (profile.boostEnabled && gear === 4) return 'boost';
    return gear <= profile.gearCount ? gear : null;
  }
  return Object.freeze({ profiles, parsePolicy, gearAction });
});
