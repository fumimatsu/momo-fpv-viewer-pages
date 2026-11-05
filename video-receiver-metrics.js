// Display-only receiver statistics. No timers, I/O, or control decisions.
(() => {
  'use strict';
  const finite = (value) => Number.isFinite(value) ? value : null;
  const nonnegative = (value) => Number.isFinite(value) && value >= 0 ? value : null;
  const counters = ['bytesReceived', 'packetsReceived', 'framesDecoded', 'framesDropped',
    'jitterBufferDelay', 'jitterBufferEmittedCount', 'totalProcessingDelay', 'totalDecodeTime'];
  const ms = (value) => value === null ? 'n/a' : `${value.toFixed(1)}ms`;
  const count = (value) => value === null ? 'n/a' : String(value);

  function create() {
    let previous = null;
    let history = [];
    function reset() { previous = null; history = []; }
    function sample(stats, now) {
      const videos = [];
      stats.forEach((report) => {
        if (report.type === 'inbound-rtp' && (report.kind || report.mediaType) === 'video') videos.push(report);
      });
      // A Pilot has one video receiver. Do not guess which of several streams is its picture.
      if (videos.length !== 1) { reset(); return null; }
      const inbound = videos[0];
      const transport = stats.get(inbound.transportId);
      const pairReport = transport?.selectedCandidatePairId ? stats.get(transport.selectedCandidatePairId) : null;
      const pair = pairReport?.type === 'candidate-pair' ? pairReport : null;
      const current = {
        identity: JSON.stringify([inbound.id, inbound.ssrc, inbound.trackIdentifier, inbound.transportId]),
        time: finite(inbound.timestamp) ?? now,
        clock: Number.isFinite(inbound.timestamp) ? 'report' : 'sample',
        packetsLost: finite(inbound.packetsLost),
      };
      for (const key of counters) current[key] = nonnegative(inbound[key]);
      let baseline = !previous || previous.identity !== current.identity || previous.clock !== current.clock
        || current.time <= previous.time;
      // packetsLost is an estimate: late arrivals can reduce it, even below zero.
      if (!baseline) baseline = counters.some((key) => current[key] !== null && previous[key] !== null && current[key] < previous[key]);
      if (baseline) history = [];
      const delta = (key) => !baseline && current[key] !== null && previous[key] !== null
        ? current[key] - previous[key] : null;
      const frames = delta('framesDecoded');
      const ratioMs = (total, items) => {
        const numerator = delta(total);
        const denominator = delta(items);
        return numerator !== null && denominator > 0 ? numerator * 1000 / denominator : null;
      };
      const received = delta('packetsReceived');
      const lost = delta('packetsLost');
      const estimatedLost = lost === null ? null : Math.max(0, lost);
      const packets = received !== null && estimatedLost !== null ? received + estimatedLost : 0;
      const bytes = delta('bytesReceived');
      let decodedFps = null;
      if (current.framesDecoded === null) history = [];
      else {
        history.push({ time: current.time, frames: current.framesDecoded });
        while (history.length > 2 && history[0].time < current.time - 3500) history.shift();
        if (frames !== null && history.length > 1) {
          decodedFps = frames === 0 ? 0 : (current.framesDecoded - history[0].frames) * 1000 / (current.time - history[0].time);
        }
      }
      const result = {
        inbound, pair, baseline,
        framesAdvanced: baseline ? current.framesDecoded > 0 : frames > 0,
        decodedFps,
        bitrateKbps: bytes === null ? null : bytes * 8 / (current.time - previous.time),
        lossPercent: packets > 0 ? estimatedLost * 100 / packets : null,
        jitterMs: nonnegative(inbound.jitter) === null ? null : inbound.jitter * 1000,
        rttMs: nonnegative(pair?.currentRoundTripTime) === null ? null : pair.currentRoundTripTime * 1000,
        rxProcessingMs: ratioMs('totalProcessingDelay', 'framesDecoded'),
        bufferMs: ratioMs('jitterBufferDelay', 'jitterBufferEmittedCount'),
        decodeMs: ratioMs('totalDecodeTime', 'framesDecoded'),
        droppedWindow: delta('framesDropped'),
        droppedTotal: current.framesDropped,
        packetsLostTotal: current.packetsLost,
      };
      previous = current;
      return result;
    }
    return { reset, sample };
  }

  function labels(value) {
    return {
      net: value?.bitrateKbps == null ? 'n/a' : `${value.bitrateKbps.toFixed(0)}kbps`,
      loss: value?.lossPercent == null ? 'n/a' : `${value.lossPercent.toFixed(1)}%`,
      jitter: ms(value?.jitterMs ?? null),
      rtt: ms(value?.rttMs ?? null),
      processing: ms(value?.rxProcessingMs ?? null),
      buffer: ms(value?.bufferMs ?? null),
      decode: ms(value?.decodeMs ?? null),
      dropped: `${count(value?.droppedWindow ?? null)} / ${count(value?.droppedTotal ?? null)}`,
      lostTotal: count(value?.packetsLostTotal ?? null),
    };
  }
  globalThis.FpvVideoReceiverMetrics = { create, labels };
})();
