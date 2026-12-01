(() => {
  const hz = [60,150,400,1000,2400,15000];
  const labels = ['60 Hz','150 Hz','400 Hz','1 kHz','2,4 kHz','15 kHz'];
  const presets = {
    'Neutre':[0,0,0,0,0,0], 'Graves':[7,4,0,0,-1,-1],
    'R&B':[6,4,-2,-1,2,4], 'Rock':[5,2,-2,1,3,5], 'Voix':[-3,-1,2,4,4,0],
  };
  const enabled = $('eq-enabled'), preset = $('eq-preset');
  const graph = $('eq-graph'), brush = graph.getContext('2d');
  const Context = window.AudioContext || window.webkitAudioContext;
  let context, filters, headroom, direct, leveled;
  const leveling = $('volume-leveling');
  settings.volumeLeveling = Boolean(settings.volumeLeveling && Context);
  leveling.checked = settings.volumeLeveling;
  leveling.disabled = !Context;
  settings.eqEnabled = Boolean(settings.eqEnabled && Context);
  settings.eqBands = hz.map((_,i) => Math.max(-12,Math.min(12,Number(settings.eqBands?.[i]) || 0)));
  const dB = n => (n > 0 ? '+' : '') + n + ' dB';
  for (const name of [...Object.keys(presets),'Personnalisé']) preset.add(new Option(name,name));

  const bands = labels.map((name,i) => {
    const label = element('label','eq-band','');
    const slider = document.createElement('input');
    slider.type = 'range'; slider.min = -12; slider.max = 12; slider.step = 1;
    slider.setAttribute('aria-label',name);
    const value = element('output','','');
    label.append(element('span','',name),slider,value);
    $('eq-bands').append(label);
    slider.oninput = () => { settings.eqBands[i] = Number(slider.value); updateEq(); };
    return {slider,value};
  });

  function configureFilters() {
    if (!filters) return;
    const values = settings.eqEnabled ? settings.eqBands : hz.map(() => 0);
    filters.forEach((filter,i) => filter.gain.setTargetAtTime(values[i],context.currentTime,0.015));
    headroom.gain.setTargetAtTime(10 ** (-Math.max(0,...values) / 20),context.currentTime,0.015);
    direct.gain.setTargetAtTime(settings.volumeLeveling ? 0 : 1,context.currentTime,0.015);
    leveled.gain.setTargetAtTime(settings.volumeLeveling ? 1 : 0,context.currentTime,0.015);
  }

  function showAudioState() {
    $('eq-status').textContent = settings.eqEnabled
      ? context?.state === 'running' ? 'Égaliseur actif sur le lecteur.' : 'Lance un morceau pour activer le traitement audio.'
      : '';
  }

  function prepareAudio() {
    if (!settings.eqEnabled && !settings.volumeLeveling && !context) return;
    try {
      if (!context) {
        const next = new Context();
        const input = next.createGain();
        const nextFilters = hz.map((frequency,i) => {
          const filter = next.createBiquadFilter();
          filter.type = i === 0 ? 'lowshelf' : i === hz.length - 1 ? 'highshelf' : 'peaking';
          filter.frequency.value = Math.min(frequency,next.sampleRate * 0.49);
          filter.Q.value = 1;
          return filter;
        });
        let previous = input;
        for (const filter of nextFilters) { previous.connect(filter); previous = filter; }
        const compressor = next.createDynamicsCompressor();
        compressor.threshold.value = -24;
        compressor.knee.value = 18;
        compressor.ratio.value = 3;
        compressor.attack.value = 0.015;
        compressor.release.value = 0.25;
        direct = next.createGain();
        leveled = next.createGain();
        direct.gain.value = settings.volumeLeveling ? 0 : 1;
        leveled.gain.value = settings.volumeLeveling ? 1 : 0;
        previous.connect(direct).connect(next.destination);
        previous.connect(compressor).connect(leveled).connect(next.destination);
        // Both decks use the same filters; their own volumes still control the crossfade.
        for (const deck of [$('audio'),$('audio-spare')]) next.createMediaElementSource(deck).connect(input);
        context = next; filters = nextFilters; headroom = input;
        context.addEventListener('statechange', showAudioState);
        configureFilters();
      }
      if (context.state !== 'running') context.resume().then(showAudioState).catch(() => {
        $('eq-status').textContent = 'Relance la lecture pour activer le traitement audio.';
      });
      else showAudioState();
    } catch { $('eq-status').textContent = 'Égaliseur indisponible dans ce navigateur.'; }
  }

  function draw() {
    if (!brush) return;
    const {width:w,height:h} = graph;
    const points = settings.eqBands.map((gain,i) => [28+i*(w-56)/5, h/2-gain*(h-30)/24]);
    brush.clearRect(0,0,w,h);
    brush.strokeStyle = '#77808855'; brush.lineWidth = 1;
    brush.beginPath(); brush.moveTo(12,h/2); brush.lineTo(w-12,h/2);
    for (const [x] of points) { brush.moveTo(x,12); brush.lineTo(x,h-12); }
    brush.stroke();
    brush.strokeStyle = settings.eqEnabled ? getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() : '#89919a';
    brush.lineWidth = 3; brush.beginPath(); brush.moveTo(...points[0]);
    for (let i=1;i<points.length;i++) {
      const [x,y] = points[i], [lastX,lastY] = points[i-1];
      const middle = (x+lastX)/2;
      brush.bezierCurveTo(middle,lastY,middle,y,x,y);
    }
    brush.stroke(); brush.fillStyle = brush.strokeStyle;
    for (const [x,y] of points) { brush.beginPath(); brush.arc(x,y,5,0,2*Math.PI); brush.fill(); }
  }

  function updateEq() {
    enabled.checked = settings.eqEnabled;
    preset.disabled = !settings.eqEnabled;
    preset.value = Object.keys(presets).find(name => presets[name].every((n,i) => n === settings.eqBands[i])) || 'Personnalisé';
    bands.forEach(({slider,value},i) => {
      slider.disabled = !settings.eqEnabled;
      slider.value = settings.eqBands[i];
      value.textContent = dB(settings.eqBands[i]);
      slider.setAttribute('aria-valuetext',value.textContent);
    });
    configureFilters(); draw(); save('settings',settings);
    if (Context) showAudioState();
  }
  enabled.disabled = !Context;
  if (!Context) $('eq-status').textContent = 'Ton navigateur ne prend pas en charge l’égaliseur.';
  enabled.onchange = () => { settings.eqEnabled = enabled.checked; updateEq(); if (enabled.checked) prepareAudio(); };
  leveling.onchange = () => {
    settings.volumeLeveling = leveling.checked;
    save('settings',settings);
    configureFilters();
    if (leveling.checked) prepareAudio();
  };
  preset.onchange = () => { if (presets[preset.value]) settings.eqBands = [...presets[preset.value]]; updateEq(); };
  $('eq-reset').onclick = () => { settings.eqBands = [...presets.Neutre]; updateEq(); };

  $('accent-enabled').addEventListener('change', () => requestAnimationFrame(draw));
  $('accent').addEventListener('change', () => requestAnimationFrame(draw));
  $('theme').addEventListener('change', () => requestAnimationFrame(draw));
  window.addEventListener('spicify:prepare-audio',prepareAudio);

  const zooms = [70,80,90,100,110,120,130];
  const zoomButtons = zooms.map(value => {
    const button = element('button','zoom-step',value + ' %');
    button.onclick = () => applyZoom(value);
    $('zoom-options').append(button);
    return button;
  });
  function applyZoom(value) {
    settings.zoom = zooms.includes(value) ? value : 100;
    document.documentElement.style.setProperty('--interface-zoom',String(settings.zoom / 100));
    zoomButtons.forEach((button,i) => button.setAttribute('aria-pressed',String(zooms[i] === settings.zoom)));
    save('settings',settings);
  }
  $('zoom-reset').onclick = () => applyZoom(100);
  applyZoom(settings.zoom);
  updateEq();
})();
