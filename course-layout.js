(() => {
  'use strict';

  const id = 'experience-v1';
  const runtimeBase = typeof document !== 'undefined' ? document.currentScript?.src : null;
  const viewBox = '0 0 760 800';
  const pathD = `M476 144
    C555 144 617 177 646 222
    C672 263 681 347 686 424
    C690 491 690 561 687 619
    C685 657 659 682 625 697
    C584 715 541 704 510 688
    C486 676 473 658 478 638
    C484 616 506 596 544 578
    C579 562 599 544 604 514
    C610 477 607 430 597 398
    C588 369 566 353 542 352
    C520 351 502 365 480 380
    C459 395 442 397 419 390
    C391 382 367 365 341 348
    C315 331 292 322 272 327
    C247 333 229 351 218 377
    C207 403 211 433 224 458
    C239 486 264 504 292 513
    C318 520 345 519 365 529
    C390 542 403 566 403 591
    C403 617 389 638 366 653
    C341 670 308 674 274 673
    C222 672 182 657 158 630
    C134 603 132 563 134 513
    C136 458 137 398 139 341
    L142 286
    C145 239 159 206 183 182
    C210 155 249 148 287 148
    C350 149 421 143 476 144
    Z`;
  const sectorBoundaries = Object.freeze([0, 0.32346, 0.70503, 1]);
  const boundaries = Object.freeze({
    start: Object.freeze({ progress: 0, line: Object.freeze([476, 119, 476, 169]), label: Object.freeze([476, 105, 'START']) }),
    s1: Object.freeze({ progress: sectorBoundaries[1], line: Object.freeze([532, 555, 555, 595]), label: Object.freeze([507, 548, 'S1']) }),
    s2: Object.freeze({ progress: sectorBoundaries[2], line: Object.freeze([274, 648, 274, 698]), label: Object.freeze([274, 730, 'S2']) }),
  });

  function applyBoundary(svg, key, boundary) {
    const group = svg.querySelector(`[data-course-boundary="${key}"]`);
    if (!group) return;
    group.dataset.courseProgress = String(boundary.progress);
    for (const line of group.querySelectorAll('line')) {
      ['x1', 'y1', 'x2', 'y2'].forEach((attribute, index) => {
        line.setAttribute(attribute, String(boundary.line[index]));
      });
    }
    const label = group.querySelector('text');
    if (label) {
      label.setAttribute('x', String(boundary.label[0]));
      label.setAttribute('y', String(boundary.label[1]));
      label.textContent = boundary.label[2];
    }
  }

  function applyToSvg(svg) {
    if (!svg) throw new Error('Course layout SVG is required.');
    svg.setAttribute('viewBox', viewBox);
    svg.dataset.courseLayout = id;
    for (const path of svg.querySelectorAll('[data-course-path]')) {
      path.setAttribute('d', pathD);
    }
    for (const [key, boundary] of Object.entries(boundaries)) {
      applyBoundary(svg, key, boundary);
    }
    return svg;
  }

  function coursePreset(data, expectedId) {
    const finite = values => Array.isArray(values) && values.every(Number.isFinite);
    const safePath = value => typeof value === 'string' && value.length > 0
      && /^[MLCZQmlczq0-9eE.,+\-\s]+$/.test(value);
    const bounds = data?.sectorBoundaries;
    const backdrop = data?.backdrop;
    if (data?.version !== 1 || data.id !== expectedId || data.presentationOnly !== true
        || typeof data.label !== 'string' || !data.label || data.label.length > 80
        || !/^0 0 [1-9]\d{1,3} [1-9]\d{1,3}$/.test(data.viewBox)
        || !safePath(data.pathD) || !finite(bounds) || bounds.length !== 4
        || bounds[0] !== 0 || bounds[3] !== 1 || !(bounds[1] > 0 && bounds[1] < bounds[2] && bounds[2] < 1)
        || !backdrop || backdrop.transform !== 'translate(23 20) scale(2.8)'
        || !['surfaceD', 'dividerD', 'pitD'].every(key => safePath(backdrop[key]))
        || !finite(backdrop.pitRect) || backdrop.pitRect.length !== 4
        || backdrop.pitRect.slice(2).some(value => value <= 0)
        || !Array.isArray(backdrop.pitLabel) || backdrop.pitLabel.length !== 3
        || !finite(backdrop.pitLabel.slice(0, 2)) || backdrop.pitLabel[2] !== 'PIT') {
      throw new Error('Invalid course display preset.');
    }
    for (const [index, key] of ['start', 's1', 's2'].entries()) {
      const boundary = data.boundaries?.[key];
      if (!boundary || boundary.progress !== bounds[index]
          || !finite(boundary.line) || boundary.line.length !== 4
          || !Array.isArray(boundary.label) || boundary.label.length !== 3
          || !finite(boundary.label.slice(0, 2)) || boundary.label[2] !== ['START', 'CP1', 'CP2'][index]
          || !/^#[0-9a-f]{6}$/i.test(boundary.color)) throw new Error('Invalid course boundary.');
    }
    return Object.freeze({
      id: data.id, label: data.label, viewBox: data.viewBox, pathD: data.pathD,
      boundaries: data.boundaries, sectorBoundaries: Object.freeze([...bounds]),
      applyToSvg(svg) {
        if (!svg) throw new Error('Course layout SVG is required.');
        const doc = svg.ownerDocument;
        const make = (tag, attrs, parent) => {
          const node = doc.createElementNS('http://www.w3.org/2000/svg', tag);
          for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
          parent.appendChild(node);
          return node;
        };
        svg.querySelector('[data-course-backdrop]')?.remove();
        const layer = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
        layer.setAttribute('data-course-backdrop', data.id);
        layer.setAttribute('transform', backdrop.transform);
        layer.setAttribute('aria-hidden', 'true');
        svg.insertBefore(layer, svg.firstChild);
        make('path', { d: backdrop.surfaceD, fill: '#28343a', 'fill-rule': 'evenodd', stroke: '#c9d2d6', 'stroke-width': 1.3 }, layer);
        make('path', { d: backdrop.dividerD, fill: 'none', stroke: '#c9d2d6', 'stroke-width': 1.3 }, layer);
        make('path', { d: backdrop.pitD, fill: 'none', stroke: '#79b6c5', 'stroke-width': 1, 'stroke-dasharray': '3 2' }, layer);
        const [x, y, width, height] = backdrop.pitRect;
        make('rect', { x, y, width, height, rx: 2, fill: '#f5c949', stroke: '#171e24', 'stroke-width': 1 }, layer);
        const pitLabel = make('text', { x: backdrop.pitLabel[0], y: backdrop.pitLabel[1], fill: '#171e24', 'font-size': 13, 'font-family': 'sans-serif', 'font-weight': 800, 'text-anchor': 'middle' }, layer);
        pitLabel.textContent = backdrop.pitLabel[2];
        svg.setAttribute('viewBox', data.viewBox);
        svg.setAttribute('aria-label', `${data.label}: START, CP1, CP2, PIT; estimated vehicle positions`);
        svg.dataset.courseLayout = data.id;
        for (const path of svg.querySelectorAll('[data-course-path]')) {
          path.setAttribute('d', data.pathD);
          if (!path.id) path.style.visibility = 'hidden';
        }
        for (const [key, boundary] of Object.entries(data.boundaries)) {
          applyBoundary(svg, key, boundary);
          const group = svg.querySelector(`[data-course-boundary="${key}"]`);
          const label = group?.querySelector('text');
          if (label) { label.style.fontSize = '36px'; label.style.fill = boundary.color; }
          const line = group?.querySelector('.boundary-line');
          if (line) line.style.stroke = boundary.color;
        }
        return svg;
      },
    });
  }

  async function load(requestedId = id) {
    if (requestedId === id) return window.MomoCourseLayout;
    if (requestedId !== 'tunneltokyo-sdk-20261023-24-v1') throw new Error('Unknown course layout.');
    if (!runtimeBase) throw new Error('Course layout runtime URL is unavailable.');
    const url = new URL(`./course-layout-${requestedId}.json`, runtimeBase);
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(1500) });
    if (!response.ok) throw new Error('Course layout is unavailable.');
    return coursePreset(await response.json(), requestedId);
  }

  window.MomoCourseLayout = Object.freeze({
    id,
    viewBox,
    pathD,
    sectorBoundaries,
    boundaries,
    applyToSvg,
    load,
  });
})();
