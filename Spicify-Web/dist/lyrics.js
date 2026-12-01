(() => {
  let selected = null, version = 0, lines = [], active = -2, request;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const panels = ['sidebar','mobile','stage'].map(name => {
    const root = $('lyrics-' + name);
    root.className = 'lyrics-panel';
    root.hidden = true;
    const header = element('div','lyrics-heading','');
    header.append(element('strong','','Paroles'));
    if (name === 'sidebar') {
      const expand = element('button','lyrics-expand','⛶');
      expand.type = 'button';
      expand.setAttribute('aria-label','Afficher les paroles en plein écran');
      expand.title = 'Paroles en plein écran';
      expand.onclick = () => $('open-lyrics').click();
      header.append(expand);
    }
    const status = element('p','lyrics-status','');
    const scroll = element('div','lyrics-scroll','');
    scroll.setAttribute('role','group');
    scroll.setAttribute('aria-label','Paroles synchronisées');
    root.append(header,status,scroll);
    return {root,status,scroll,buttons:[]};
  });

  function parseLrc(text) {
    const offset = Number(text.match(/^\s*\[offset:\s*([+-]?\d+)\]/im)?.[1] || 0) / 1000;
    const output = [];
    for (const line of text.split(/\r?\n/)) {
      const stamps = [...line.matchAll(/\[(\d+):([0-5]\d)(?:[.,:](\d{1,3}))?\]/g)];
      if (!stamps.length) continue;
      const words = line.slice(stamps.at(-1).index + stamps.at(-1)[0].length).trim()
        .replace(/<\d+:\d{2}(?:[.,:]\d{1,3})?>/g,'');
      for (const [,minutes,seconds,fraction] of stamps) {
        const time = Math.max(0,Number(minutes)*60 + Number(seconds) + Number('0.' + (fraction || '0')) - offset);
        output.push({time,text:words});
      }
    }
    return output;
  }

  function sanitize(items) {
    if (!Array.isArray(items)) return [];
    return items.filter(line => Number.isFinite(line?.time) && line.time >= 0 && typeof line.text === 'string')
      .sort((a,b) => a.time-b.time).slice(0,2000);
  }

  function display(items, message = '') {
    lines = sanitize(items);
    if (!lines.some(line=>line.text.trim())) lines = [];
    active = -2;
    for (const panel of panels) {
      panel.status.textContent = message;
      panel.status.hidden = !message;
      panel.scroll.hidden = !lines.length;
      panel.scroll.replaceChildren();
      panel.buttons = lines.map(({text,time}) => {
        if (!text.trim()) return null;
        const button = element('button','lyrics-line',text);
        button.type = 'button';
        button.onclick = () => {
          if (!Number.isFinite(audio.duration)) return;
          stopFade();
          fadeAttempted = -1;
          audio.currentTime = Math.min(time,audio.duration);
          sync(true);
        };
        panel.scroll.append(button);
        return button;
      });
      panel.scroll.scrollTop = 0;
    }
    sync(true);
  }

  function sync(force = false) {
    if (!lines.length) return;
    let left = 0, right = lines.length;
    while (left < right) {
      const middle = (left + right) >> 1;
      if (lines[middle].time <= audio.currentTime) left = middle + 1;
      else right = middle;
    }
    const index = left - 1;
    if (!force && index === active) return;
    const previous = active;
    active = index;
    const behavior = force || !settings.motion || reducedMotion.matches ? 'instant' : 'smooth';
    for (const {scroll,buttons} of panels) {
      buttons[previous]?.removeAttribute('aria-current');
      const line = buttons[index];
      line?.setAttribute('aria-current','true');
      if (!scroll.clientHeight) continue;
      const target = line || buttons.slice(0,index + 1).findLast(Boolean);
      if (!target) { scroll.scrollTo({top:0,behavior}); continue; }
      const factor = scroll.getBoundingClientRect().height / scroll.offsetHeight || 1;
      const distance = (target.getBoundingClientRect().top - scroll.getBoundingClientRect().top) / factor;
      scroll.scrollTo({top:scroll.scrollTop + distance - (scroll.clientHeight - target.offsetHeight) / 2,behavior});
    }
  }

  const onlineCache = new Map();
  const matchText = text => String(text ?? '').normalize('NFKD').toLowerCase()
    .replace(/\p{M}/gu,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const baseTitle = title => title.replace(/\s*[([\-–]?\s*(?:feat\.?|ft\.?|featuring)\s+.*$/i,'').trim();
  const leadArtist = artist => artist.split(',')[0].trim();

  async function searchLyrics(title, artist, signal) {
    const url = new URL('/api/lyrics/search',location.origin);
    url.search = new URLSearchParams({track_name:title, artist_name:artist});
    const response = await fetch(url,{
      signal:AbortSignal.any([signal,AbortSignal.timeout(9000)]),
    });
    if (!response.ok) throw Error('LRCLIB ' + response.status);
    return response.json();
  }

  async function onlineLyrics(track, signal) {
    const title = track.title?.trim();
    const artist = track.artist?.trim();
    if (!title || !artist || /^(artiste inconnu|unknown artist)$/i.test(artist)) return [];
    const key = track.id.replace(/^offline-/,'');
    if (onlineCache.has(key)) return onlineCache.get(key);
    const duration = Number(track.duration);
    const mainTitle = baseTitle(title);
    const mainArtist = leadArtist(artist);
    const matching = records => records.filter(item =>
      typeof item.syncedLyrics === 'string' &&
      matchText(baseTitle(item.trackName || '')) === matchText(mainTitle) &&
      (matchText(item.artistName) === matchText(artist) ||
        matchText(leadArtist(item.artistName || '')) === matchText(mainArtist)) &&
      (!(duration > 0) || Math.abs(item.duration - duration) <= 3)
    );
    let candidates = matching(await searchLyrics(title,artist,signal));
    if (!candidates.length && (mainTitle !== title || mainArtist !== artist)) {
      candidates = matching(await searchLyrics(mainTitle,mainArtist,signal));
    }
    candidates.sort((a,b) => Number(matchText(b.albumName) === matchText(track.album)) -
      Number(matchText(a.albumName) === matchText(track.album)) ||
      (duration > 0 ? Math.abs(a.duration-duration) - Math.abs(b.duration-duration) : 0));
    const items = candidates.length ? parseLrc(candidates[0].syncedLyrics) : [];
    onlineCache.set(key,items);
    return items;
  }

  async function load(track) {
    const ticket = ++version;
    request?.abort();
    request = new AbortController();
    const signal = request.signal;
    selected = track;
    $('open-lyrics').disabled = !track;
    $('lyrics-dialog-title').textContent = track?.title || '';
    $('lyrics-dialog-artist').textContent = track?.artist || '';
    for (const {root} of panels) root.hidden = !track;
    display([],track ? 'Recherche des paroles…' : '');
    if (!track) { $('lyrics-dialog').close(); return; }
    const id = track.id.replace(/^offline-/,'');
    try {
      const imported = await storage('readonly', store => store.get(id),'lyrics').catch(() => null);
      if (ticket !== version) return;
      if (imported) { display(parseLrc(imported)); return; }
      if (!track.local || track.id.startsWith('offline-')) {
        const response = await fetch('/api/tracks/' + encodeURIComponent(id) + '/lyrics',{signal});
        if (response.ok) {
          const data = await response.json();
          if (ticket !== version) return;
          const items = data.lrc ? parseLrc(data.lrc) : sanitize(data.lines);
          if (items.some(line=>line.text.trim())) { display(items); return; }
        }
      }
    } catch { if (ticket !== version) return; }
    if (ticket !== version) return;
    try {
      const items = await onlineLyrics(track,signal);
      if (ticket !== version) return;
      if (items.some(line=>line.text.trim())) { display(items,'Paroles fournies par LRCLIB'); return; }
      display([], 'Paroles synchronisées introuvables.');
    } catch {
      if (ticket === version) display([], 'LRCLIB est indisponible.');
    }
  }

  window.addEventListener('spicify:lyrics-track',event => load(event.detail));
  const open = $('open-lyrics');
  const dialog = $('lyrics-dialog');
  open.onclick = () => {
    if (dialog.open) return;
    dialog.showModal();
    dialog.requestFullscreen?.().catch(() => {});
    sync(true);
  };
  dialog.addEventListener('close',() => {
    if (document.fullscreenElement === dialog) document.exitFullscreen().catch(() => {});
  });
  $('fullscreen').addEventListener('click',() => requestAnimationFrame(() => sync(true)));
  for (const deck of [audio,spareAudio]) {
    deck.addEventListener('timeupdate',() => { if (deck === audio) sync(); });
    deck.addEventListener('seeked',() => { if (deck === audio) sync(true); });
  }
})();
