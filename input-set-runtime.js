(() => {
  'use strict';
  const api = window.MomoInputSet;
  const STORAGE_KEY = 'momoInputSetsV2', MODE_KEY = 'momoInputSetMode';
  const empty = () => ({ version: 2, activeSetId: '', profiles: [] });
  const copy = value => JSON.parse(JSON.stringify(value));
  function loadBrowser(storage) {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw !== null && new TextEncoder().encode(raw).length > 256 * 1024) throw new Error('入力セットの保存サイズが上限を超えています。');
    return raw === null ? empty() : api.validateStore(JSON.parse(raw));
  }
  function saveBrowser(storage, profile, {browserOnly = false} = {}) {
    const store = loadBrowser(storage), next = copy(profile);
    const index = store.profiles.findIndex(p => p.id === next.id);
    next.revision = index < 0 ? 1 : store.profiles[index].revision + 1;
    if (index < 0) store.profiles.push(next); else store.profiles[index] = next;
    store.activeSetId = next.id; api.validateStore(store);
    const raw = JSON.stringify(store);
    if (new TextEncoder().encode(raw).length > 256 * 1024) throw new Error('入力セットの保存サイズが上限を超えています。');
    storage.setItem(STORAGE_KEY, raw);
    storage.setItem(MODE_KEY, browserOnly ? 'v2-local' : 'v2');
    return next;
  }
  function createClient(url) {
    let state = 'idle', detail = '', store = empty();
    const rpc = (request, response) => window.MomoInputProfileBridge.rpc(url, request, response, 1800, 'inputProfilesV2');
    return {
      get state() { return state; }, get detail() { return detail; }, get store() { return copy(store); },
      async load() {
        state = 'loading';
        try {
          const result = await rpc({type:'getInputSetsV2'}, 'inputSetsV2');
          try { store = copy(api.validateStore(result.store)); }
          catch (error) { error.profileError = true; throw error; }
          state = 'ready'; detail = '';
        } catch (error) { state = error.profileError ? 'error' : 'unavailable'; detail = error.message; }
        return state;
      },
      async save(profile) {
        if (state !== 'ready') throw new Error(detail || 'PC共通保存の確認が完了していません。');
        api.validate(profile);
        const request = copy(profile);
        request.revision = store.profiles.find(p => p.id === profile.id)?.revision || 0;
        const {profile: saved} = await rpc({type:'saveInputSetV2',profile:request}, 'inputSetSavedV2');
        api.validate(saved);
        const expected = {...request,revision:request.revision + 1};
        // Compare values structurally; server JSON property order is irrelevant.
        const stable = v => v && typeof v === 'object' ? Array.isArray(v) ? v.map(stable)
          : Object.fromEntries(Object.keys(v).sort().map(k => [k,stable(v[k])])) : v;
        if (JSON.stringify(stable(saved)) !== JSON.stringify(stable(expected))) throw new Error('入力セットの保存確認に失敗しました。');
        const index = store.profiles.findIndex(p => p.id === saved.id);
        if (index < 0) store.profiles.push(copy(saved)); else store.profiles[index] = copy(saved);
        store.activeSetId = saved.id;
        return saved;
      },
    };
  }

  function create({ storage = window.localStorage, url = 'ws://127.0.0.1:24725', getGamepads = () => navigator.getGamepads(), pc = true, required = false } = {}) {
    const client = pc ? createClient(url) : { state:'unavailable', detail:'Directはブラウザ保存のみ対応です。', store:empty(),
      async load() {}, async save() { throw new Error(this.detail); } };
    let profile = null, resolver = null, error = '', loading = true, local, disabled = false, localOnly = false;
    let lastFrame = null;
    try {
      const mode = storage.getItem(MODE_KEY); disabled = mode === 'v1'; localOnly = mode === 'v2-local';
      local = disabled ? empty() : loadBrowser(storage);
    }
    catch (e) { error = `入力セットの読込み失敗: ${e.message}`; }
    const select = p => { profile = p ? copy(api.validate(p)) : null; resolver = profile ? api.createResolver(profile) : null; lastFrame = null; };
    if (!error && !disabled && local.activeSetId) select(local.profiles.find(p => p.id === local.activeSetId));
    const ready = client.load().then(() => {
      loading = false;
      if (disabled || error) return;
      if (localOnly && profile) return; // Explicit browser-only save must not be replaced by an older PC copy.
      if (client.state === 'error') { error = client.detail; return; }
      if (client.state === 'ready') {
        const store = client.store;
        const selected = store.profiles.find(p => p.id === (profile?.id || store.activeSetId));
        if (profile && !selected) {
          // A browser-only set is an explicit, complete V2 configuration, not a
          // lossy fallback to V1. It remains local until the user requests PC save.
          return;
        }
        if (selected) select(selected);
      }
      if (required && !profile) error = 'このURLにはV2入力セットが必要です。校正画面でセットを読み込むか保存してください。';
    });
    return {
      client, ready,
      get loading() { return loading; }, get active() { return !disabled && Boolean(profile || error); },
      get profile() { return profile; }, get detail() { return error || (loading ? '入力セットを確認中…' : ''); },
      get lastFrame() { return lastFrame; },
      snapshot() { return copy({active:this.active,loading,localOnly,storageState:client.state,detail:this.detail,profile,lastFrame}); },
      read(pads) {
        if (disabled || (!profile && !error)) return null;
        if (loading || error) return {ok:false,stopRequired:true,reason:this.detail};
        try { lastFrame = resolver.read(pads ?? getGamepads()); }
        catch (_) { resolver.resetEdges(); lastFrame = {ok:false,stopRequired:true,reason:'入力機器の読取りに失敗しました。'}; }
        return lastFrame;
      },
      resetEdges() { resolver?.resetEdges(); },
      usesDevice(pad) {
        return Boolean(profile && pad && Object.values(profile.devices).some(d => api.fingerprint(d) === api.fingerprint(api.deviceFor(pad))));
      },
      async save(proposed, { browserOnly = false } = {}) {
        api.validate(proposed); loadBrowser(storage); // Never overwrite a corrupt local document after a PC save.
        const saved = browserOnly ? proposed : await client.save(proposed);
        const browser = saveBrowser(storage, saved, {browserOnly});
        disabled = false; localOnly = browserOnly; error = ''; select(saved); return browser;
      },
      useLegacy() { storage.setItem(MODE_KEY, 'v1'); disabled = true; resolver?.resetEdges(); },
    };
  }
  window.MomoInputSetRuntime = { STORAGE_KEY, MODE_KEY, loadBrowser, saveBrowser, createClient, create };
})();
