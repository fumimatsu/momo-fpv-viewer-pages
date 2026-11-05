(() => {
  'use strict';
  const api = window.MomoInputSet;
  const newId = () => 'set-' + Array.from(crypto.getRandomValues(new Uint32Array(4)), v => v.toString(16).padStart(8, '0')).join('');
  const labels = {steering:'ハンドル',throttle:'アクセル',brake:'ブレーキ',driveButton:'Drive',
    paddleLeftButton:'左パドル',paddleRightButton:'右パドル',ffbPresetButton:'FFB強度',menuButton:'メニュー'};
  const stylesheet = document.createElement('link'); stylesheet.rel='stylesheet';
  stylesheet.href=new URL('input-set.css',document.currentScript.src).href; document.head.appendChild(stylesheet);
  const steps = [
    ['center','ハンドルの中央','ハンドルを中央に戻し、ペダルとボタンを離して記録します。'],
    ['left','左いっぱい','ハンドルを左端まで回して記録します。他の入力は動かさないでください。'],
    ['right','右いっぱい','ハンドルを右端まで回して記録します。'],
    ['throttleIdle','アクセルを離す','ハンドルを中央へ戻し、アクセルを離して記録します。'],
    ['throttlePressed','アクセルを踏む','アクセルだけを奥まで踏んで記録します。'],
    ['brakeIdle','ブレーキを離す','両ペダルを離して記録します。'],
    ['brakePressed','ブレーキを踏む','ブレーキだけを奥まで踏んで記録します。'],
    ['paddleLeftButton','左パドル','左パドルを押してください。自動検出します。なければスキップできます。'],
    ['paddleRightButton','右パドル','右パドルを押してください。'],
    ['driveButton','Driveボタン','Drive ON/OFFに使うボタンを押してください。画面ボタンだけならスキップします。'],
    ['ffbPresetButton','FFB強度ボタン','FFB強度変更に使うボタンを押すか、スキップします。'],
    ['menuButton','メニューボタン','メニューに使うボタンを押すか、スキップします。'],
  ];
  function create({ runtime, onOpen = () => {}, onSaved = () => location.reload(), legacyMapping = () => null }) {
    const root = document.createElement('section');
    root.className = 'input-set-setup'; root.hidden = true;
    root.setAttribute('role','dialog'); root.setAttribute('aria-modal','true'); root.setAttribute('aria-label','ハンドル・ペダルの校正');
    root.innerHTML = `<div class="input-set-panel"><h2>ハンドル・ペダルの校正</h2>
      <p>車体出力はOFF。別々の機器を1つの入力セットとして記録します。</p>
      <label>セット名 <input class="set-name" maxlength="80" value="ハンドル＋ペダル"></label>
      <h3 class="set-step"></h3><p class="set-instruction"></p><pre class="set-live"></pre><p class="set-preview"></p>
      <p class="set-error" role="status"></p><label class="set-choice-label" hidden>複数入力が動きました。入力元を選択 <select class="set-choice"></select></label>
      <div class="set-actions"><button class="set-record">記録</button><button class="set-skip">スキップ</button>
      <button class="set-back">戻る</button><button class="set-restart">最初から</button></div>
      <div class="set-actions"><button class="set-save-pc" hidden>PC共通に保存</button><button class="set-save-local" hidden>このブラウザだけに保存</button>
      <button class="set-import">既存の1台用設定を取り込む</button><button class="set-legacy">1台用設定を使う</button><button class="set-close">閉じる</button></div>
      <p class="set-storage"></p></div>`;
    document.body.appendChild(root);
    const el = name => root.querySelector('.set-' + name);
    let state = null, frame = 0, lastPaint = 0, busy = false, pending = null, previousFocus;
    const read = () => api.snapshot(navigator.getGamepads?.() || []);
    function draft() {
      return {version:2,id:runtime.profile?.id || newId(),name:el('name').value.trim(),revision:runtime.profile?.revision || 0,
        devices:{},bindings:Object.fromEntries(api.roles.map(k=>[k,null])),calibration:{...api.defaults}};
    }
    function bind(candidate) {
      const d = state.latest[candidate.device].device;
      let key = Object.keys(state.profile.devices).find(k => api.fingerprint(state.profile.devices[k]) === candidate.device);
      if (!key) { key = 'd' + Object.keys(state.profile.devices).length; state.profile.devices[key] = d; }
      return {device:key,kind:candidate.kind,index:candidate.index};
    }
    function physical(binding) {
      return binding && {...binding,device:api.fingerprint(state.profile.devices[binding.device])};
    }
    function currentValue(binding, snapshot) {
      const b = physical(binding), p = snapshot[b.device];
      if (!p) throw new Error('必要な機器が切断されました。最初からやり直してください。');
      return p[b.kind === 'axis' ? 'axes' : 'buttons'][b.index];
    }
    function error(e) { el('error').textContent = e.message || String(e); }
    function clearChoice() { pending = null; el('choice-label').hidden = true; }
    function render() {
      const step = steps[state.step], complete = !step;
      el('step').textContent = complete ? '校正完了 — 割当を確認' : `${state.step+1}/${steps.length} ${step[1]}`;
      el('instruction').textContent = complete ? '保存後もDriveはOFFです。再接続後の停止確認とFFB確認は別に行います。' : step[2];
      el('record').hidden = complete; el('record').disabled = Boolean(step && api.buttons.includes(step[0]) && !pending);
      el('skip').hidden = complete || !api.buttons.includes(step[0]); el('back').disabled = state.step===0 || complete;
      el('save-pc').hidden = !complete; el('save-local').hidden = !complete;
      el('save-pc').disabled = runtime.client.state !== 'ready';
      el('storage').textContent = runtime.client.state === 'ready' ? 'PC共通保存V2に対応しています。FFB出力設定や車体設定は変更しません。'
        : `PC共通保存V2: ${runtime.client.detail || '確認中…'} ブラウザ保存はこのRelayのURL内でのみ使用できます。`;
      el('error').textContent = '';
      el('preview').textContent = '';
      if (complete) el('live').textContent = api.roles.map(role => {
        const b=state.profile.bindings[role]; return `${labels[role]}: ${b ? state.profile.devices[b.device].id + ' / ' + b.kind + ' ' + b.index : '未割当'}`;
      }).join('\n');
    }
    function advance() {
      clearChoice(); state.step++; state.buttonBase = state.latest; render();
    }
    function accept(candidate, stepId) {
      const p=state.profile,c=p.calibration;
      if (stepId === 'left') {
        p.bindings.steering=bind(candidate); c.steeringCenter=candidate.before; c.steeringLeft=candidate.value;
        c.steeringInvert=candidate.value > candidate.before;
      } else if (stepId === 'throttlePressed' || stepId === 'brakePressed') {
        const role=stepId.startsWith('throttle')?'throttle':'brake';
        const binding=bind(candidate);
        if (role==='brake' && api.sameBinding(binding,p.bindings.throttle)
          && (c.throttlePressed-c.throttleIdle)*(candidate.value-candidate.before)>=0)
          throw new Error('同じ軸のアクセルとブレーキは反対方向に記録してください。');
        p.bindings[role]=binding; c[role+'Idle']=candidate.before; c[role+'Pressed']=candidate.value;
      } else p.bindings[stepId]=bind(candidate);
      advance();
    }
    function choose(candidates, stepId) {
      if (!candidates.length) throw new Error('入力の変化が見つかりません。対象だけを操作してください。');
      if (candidates.length===1) { accept(candidates[0],stepId); return; }
      pending={candidates,stepId}; el('choice').replaceChildren();
      for (let i=0;i<candidates.length;i++) {
        const b=candidates[i], option=document.createElement('option'); option.value=String(i);
        option.textContent=`${state.latest[b.device].device.id} / ${b.kind} ${b.index}`; el('choice').append(option);
      }
      el('choice').selectedIndex=-1; el('choice-label').hidden=false; el('record').disabled=false;
      error('複数の候補があります。入力元を選択して「記録」を押してください。');
    }
    function record() {
      if (busy) return;
      try {
        if (pending) {
          const selected=pending.candidates[el('choice').value];
          if (!selected) throw new Error('入力元を選択してください。');
          accept(selected,pending.stepId); return;
        }
        state.latest=read(); api.candidates(state.initial,state.latest,{threshold:3}); // topology check
        const [stepId]=steps[state.step], c=state.profile.calibration;
        if (stepId==='center') state.center=state.latest;
        else if (stepId==='left') { choose(api.candidates(state.center,state.latest,{kind:'axis'}),stepId); return; }
        else if (stepId==='right') {
          const value=currentValue(state.profile.bindings.steering,state.latest);
          if (Math.abs(value-c.steeringCenter)<0.15 || (value-c.steeringCenter)*(c.steeringLeft-c.steeringCenter)>=0)
            throw new Error('中央と左端の反対側へ、右いっぱいまで回してください。');
          c.steeringRight=value;
        } else if (stepId.endsWith('Idle')) state[stepId]=state.latest;
        else {
          const role=stepId.startsWith('throttle')?'throttle':'brake';
          const excluded=[physical(state.profile.bindings.steering)];
          if (role==='brake' && state.profile.bindings.throttle?.kind==='button') excluded.push(physical(state.profile.bindings.throttle));
          choose(api.candidates(state[role+'Idle'],state.latest,{excluded}),stepId); return;
        }
        advance();
      } catch(e) { error(e); }
    }
    function tick(now) {
      if (root.hidden) return;
      if (!busy && state && !pending && now-lastPaint>=80) {
        lastPaint=now;
        try {
          state.latest=read(); api.candidates(state.initial,state.latest,{threshold:3});
          if (!steps[state.step]) {
            const raw=Object.fromEntries(['steering','throttle','brake'].map(role=>[role,currentValue(state.profile.bindings[role],state.latest)]));
            const v=api.normalize(raw,state.profile.calibration);
            el('preview').textContent=`入力プレビュー（出力なし）: ハンドル ${Math.round(v.steering*100)}% / アクセル ${Math.round(v.throttle*100)}% / ブレーキ ${Math.round(v.brake*100)}%`;
          } else {
          el('live').textContent=Object.values(state.latest).map(p=>`${p.device.id}\n${p.axes.map((v,i)=>`A${i}:${v.toFixed(2)}`).join(' ')}  ${p.buttons.map((v,i)=>v>=0.5?`B${i}`:'').filter(Boolean).join(' ')}`).join('\n');
          const stepId=steps[state.step][0];
          if (api.buttons.includes(stepId)) {
            const excluded=Object.values(state.profile.bindings).filter(Boolean).map(physical);
            const found=api.candidates(state.buttonBase,state.latest,{kind:'button',excluded,threshold:0.5}).filter(c=>c.value>=0.5 && c.before<0.5);
            state.buttonBase=state.latest;
            if (found.length) choose(found,stepId);
          }
          }
        } catch(e) { error(e); }
      }
      frame=requestAnimationFrame(tick);
    }
    function restart() {
      if (busy) return;
      state=null; clearChoice();
      try {
        const initial=read(); if (!Object.keys(initial).length) throw new Error('ハンドル・ペダルを操作してChromeに認識させてください。');
        state={profile:draft(),step:0,initial,latest:initial,buttonBase:initial}; clearChoice(); render();
      } catch(e) {
        el('record').disabled=true; el('back').disabled=true;
        el('save-pc').hidden=el('save-local').hidden=el('skip').hidden=true; error(e);
      }
    }
    function open() {
      onOpen(); previousFocus=document.activeElement; root.hidden=false;
      el('name').value=runtime.profile?.name || 'ハンドル＋ペダル'; restart();
      if (!state) { el('record').disabled=true; el('step').textContent='機器を接続して「最初から」を押してください。'; }
      cancelAnimationFrame(frame); frame=requestAnimationFrame(tick); el('close').focus();
      runtime.ready.then(()=>{if(!root.hidden && state) render();});
    }
    function close() { if(busy)return; root.hidden=true; cancelAnimationFrame(frame); state=null; runtime.resetEdges(); previousFocus?.focus(); }
    async function save(browserOnly) {
      if(busy)return;
      try {
        api.candidates(state.initial,read(),{threshold:3});
        const p=state.profile; p.name=el('name').value.trim();
        const used=new Set(Object.values(p.bindings).filter(Boolean).map(b=>b.device));
        p.devices=Object.fromEntries(Object.entries(p.devices).filter(([k])=>used.has(k))); api.validate(p);
        busy=true; el('save-pc').disabled=el('save-local').disabled=true;
        await runtime.save(p,{browserOnly}); busy=false; close(); onSaved();
      } catch(e) { busy=false; el('save-local').disabled=false; el('save-pc').disabled=runtime.client.state!=='ready'; error(e); }
    }
    el('record').onclick=record; el('restart').onclick=restart; el('close').onclick=close;
    el('skip').onclick=()=>{if(!busy && state && api.buttons.includes(steps[state.step]?.[0])){state.profile.bindings[steps[state.step][0]]=null; advance();}};
    el('back').onclick=()=>{try {if(!busy && state?.step>0){state.step--; clearChoice(); state.buttonBase=read(); render();}}catch(e){error(e);}};
    el('save-pc').onclick=()=>save(false); el('save-local').onclick=()=>save(true);
    el('legacy').onclick=()=>{if(!busy){runtime.useLegacy();close();onSaved();}};
    el('import').onclick=()=>{
      if(busy)return;
      try {
        const mapping=legacyMapping(); if(!mapping)throw new Error('取り込める1台用設定がありません。通常の校正を行ってください。');
        const pads=Array.from(navigator.getGamepads?.()||[]).filter(p=>p?.connected && api.normalizedId(p.id)===api.normalizedId(mapping.id));
        if(pads.length!==1)throw new Error('1台用設定の機器を一意に特定できません。');
        const profile=window.MomoInputProfileBridge.fromMapping(mapping,pads[0]);
        state={profile:api.importV1(profile,newId(),el('name').value.trim()),step:steps.length,initial:read()};clearChoice();render();
      }catch(e){error(e);}
    };
    root.addEventListener('keydown',event=>{
      if(event.key==='Tab') {
        const focusable=Array.from(root.querySelectorAll('button,input,select')).filter(n=>!n.disabled && n.getClientRects().length);
        const first=focusable[0],last=focusable.at(-1);
        if(event.shiftKey && document.activeElement===first){event.preventDefault();last?.focus();}
        else if(!event.shiftKey && document.activeElement===last){event.preventDefault();first?.focus();}
      }
      if(event.key==='Escape'){event.stopPropagation();close();}
      if(event.key==='Enter' && event.target.tagName!=='INPUT' && event.target.tagName!=='BUTTON'){event.preventDefault();if(!el('record').disabled && !el('record').hidden)record();}
    });
    return { open, close, get active(){return !root.hidden;} };
  }
  window.MomoInputSetSetup={create};
})();
