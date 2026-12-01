const $ = id => document.getElementById(id);
let audio = $('audio');
let spareAudio = $('audio-spare');
let transition = null;
let fadeAttempted = 0;
let catalogue = [], personal = [], current = null, objectUrl, playbackRequest = 0;
let noticeTimer;
function notice(message) {
  const toast = $('notice');
  clearTimeout(noticeTimer);
  if (toast.hidePopover) toast.hidePopover();
  else toast.classList.remove('toast-visible');
  toast.textContent = message;
  if (!message) return;
  if (toast.showPopover) toast.showPopover();
  else toast.classList.add('toast-visible');
  noticeTimer = setTimeout(() => {
    if (toast.hidePopover) toast.hidePopover();
    else toast.classList.remove('toast-visible');
    toast.textContent = '';
  }, 3200);
}
const tracks = () => [...catalogue, ...personal];

const profileKey = 'ma-musique-active-profile';
let profileId = 'principal';
try { profileId = localStorage.getItem(profileKey) || 'principal'; } catch {}
const storagePrefix = profileId === 'principal' ? 'ma-musique-' : 'ma-musique-profile-' + profileId + '-';
const db = new Promise((resolve, reject) => {
  const request = indexedDB.open(profileId === 'principal' ? 'ma-musique' : 'ma-musique-' + profileId, 2);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains('tracks')) request.result.createObjectStore('tracks', { keyPath: 'id' });
    if (!request.result.objectStoreNames.contains('lyrics')) request.result.createObjectStore('lyrics');
  };
  request.onsuccess = () => {
    const connection = request.result;
    connection.onversionchange = () => connection.close();
    resolve(connection);
  };
  request.onerror = () => reject(request.error);
});

async function storage(mode, action, store = 'tracks') {
  const connection = await db;
  return new Promise((resolve, reject) => {
    const transaction = connection.transaction(store, mode);
    const request = action(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}


const views = { home: 'Accueil', all: 'Tous les titres', favorites: 'Favoris', local: 'Sur cet appareil', online: 'En ligne' };
let view = 'home';
let queue = [];
let lastPosition = read('position', null);
let pendingResume = null;
let lastSavedAt = 0;
let listeningCounts = new Map();
let deviceCounts = read('device-listens', {});
let selectedMix = null;
let playlistSort = 'default';
let displayedPlaylistId;
const activePlaylist = () => playlists.find(list => list.id === view);
function read(key, fallback) { try { return JSON.parse(localStorage.getItem(storagePrefix+key)) ?? fallback; } catch { return fallback; } }
function save(key, value) { try { localStorage.setItem(storagePrefix+key, JSON.stringify(value)); } catch {} }
let playlists = read('playlists', []), history = read('history', []);
const pinnedPlaylists = new Set(read('pinned-playlists', []));
let recentPlaylists = read('recent-playlists', []);
let playbackPlaylistId = null;
const settings = {volume:1, autoplay:true, accent:'#1ed760', accentEnabled:true, shuffle:false, repeat:false, theme:'dark', motion:true, sort:'default', crossfade:0, ...read('settings', {})};
settings.crossfade = Math.max(0, Math.min(8, Number(settings.crossfade) || 0));
function playlistCover(list) {
  return list.cover || tracks().find(track => track.id === list.ids[0])?.artwork || './spicify-black-192.png';
}
function renderPlaylists() {
  $('playlists').replaceChildren();
  for (const list of playlists) {
    const button = element('button','playlist-link',list.name);
    {
      const cover = new Image();
      cover.src = playlistCover(list);
      cover.alt = '';
      button.prepend(cover);
    }
    button.onclick = () => { view=list.id; render(); };
    $('playlists').append(button);
  }
}

let favorites = new Set();
try { favorites = new Set(JSON.parse(localStorage.getItem(storagePrefix+'favorites') || '[]')); } catch {}
function toggleFavorite(track) {
  const liked = favorites.has(track.id);
  if (liked) {
    favorites.delete(track.id);
    favoriteOrder = favoriteOrder.filter(id => id !== track.id);
    save('favorites-order',favoriteOrder);
  }
  else favorites.add(track.id);
  try { localStorage.setItem(storagePrefix+'favorites', JSON.stringify([...favorites])); } catch {}
  if (!track.local && window.privateApiReady) api('/api/favorites/'+encodeURIComponent(track.id),{method:'PUT',body:JSON.stringify({liked:!liked})}).catch(e=>notice(e.message));
  render();
  notice(liked ? 'Retiré des favoris' : 'Ajouté aux favoris');
}
let favoriteOrder = read('favorites-order', []);
if (!Array.isArray(favoriteOrder)) favoriteOrder = [];
function favoriteIds() {
  return [...new Set([...favoriteOrder.filter(id => favorites.has(id)), ...favorites])];
}
const normalize = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('fr');
const available = () => tracks().filter(track =>
  (!selectedMix || selectedMix.ids.includes(track.id)) &&
  (view !== 'history' || history.includes(track.id)) &&
  (!activePlaylist() || activePlaylist().ids.includes(track.id)) &&
  (view !== 'favorites' || favorites.has(track.id)) &&
  (view !== 'local' || track.local) &&
  (view !== 'online' || !track.local) &&
  normalize(track.title + ' ' + track.artist + ' ' + (track.album || '')).includes(normalize($('search').value.trim()))
);
function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function renderHome() {
  const home = view === 'home' && !$('search').value.trim();
  const library = tracks();
  $('highlights').hidden = !home || (!library.length && !playlists.length);
  if (!home) return;
  renderHomePlaylists('home-pinned', [...pinnedPlaylists]);
  renderHomePlaylists('home-recent', recentPlaylists);
  const resume = $('resume-card');
  const track = library.find(item => item.id === lastPosition?.id);
  resume.replaceChildren();
  resume.hidden = !track;
  if (track) {
    const button = element('button', 'music-card resume-button', '');
    const image = new Image();
    image.src = track.artwork || './spicify-black-512.png';
    image.alt = '';
    const label = element('span', 'resume-label', '');
    const detail = element('span', 'track-meta', resumeDetail(track));
    detail.id = 'resume-detail';
    label.append(element('strong', '', '▶ Reprendre'), element('span', 'track-title', track.title), detail);
    button.append(image, label);
    button.onclick = () => {
      if (current === track.id && !audio.ended) {
        if (audio.paused) $('play').click();
      } else playTrack(track, lastPosition.seconds);
    };
    resume.append(button);
  }
  const titles = library.filter(track => !track.id.startsWith('offline-') || !catalogue.some(item => item.id === track.id.slice(8)));
  const count = track => (listeningCounts.get(track.id) || 0) + (deviceCounts[track.id] || 0);
  const mixes = [
    ['Tes plus écoutés', '♫', titles.filter(track => count(track) > 0).sort((a,b) => count(b) - count(a))],
    ['Ajoutés récemment', '✦', titles.filter(track => track.addedAt).sort((a,b) => String(b.addedAt).localeCompare(String(a.addedAt)))],
    ['À redécouvrir', '◈', [...titles].sort((a,b) => count(a) - count(b) || history.indexOf(b.id) - history.indexOf(a.id) || a.title.localeCompare(b.title, 'fr'))],
  ];
  $('cards').replaceChildren();
  const usedCovers = new Set();
  for (const [index, [title, icon, list]] of mixes.entries()) {
    const ids = list.slice(0, 20).map(track => track.id);
    const card = element('button', 'music-card mix-card', '');
    const art = element('span', 'mix-art', icon);
    art.dataset.mix = index;
    art.setAttribute('aria-hidden', 'true');
    const coverKey = track => track.album ? normalize(track.artist + ' ' + track.album) : track.artwork;
    const artwork = list.find(track => track.artwork && !usedCovers.has(coverKey(track)));
    if (artwork) {
      usedCovers.add(coverKey(artwork));
      const cover = new Image();
      cover.alt = '';
      cover.onerror = () => cover.remove();
      cover.src = artwork.artwork;
      art.append(cover);
    }
    card.append(art, element('strong', 'track-title', title), element('span', 'track-meta',
      ids.length ? ids.length + (ids.length === 1 ? ' titre' : ' titres') : index === 0 ? 'Écoute un titre pour commencer' : 'Aucun ajout daté'));
    const openMix = () => {
      selectedMix = {title, ids};
      view = 'mix';
      render();
      (ids.length ? $('play-mix') : $('collection-title')).focus();
    };
    card.onclick = openMix;
    const tile = element('div', 'mix-tile', '');
    tile.append(card);
    if (ids.length) {
      const play = element('button', 'mix-quick-play', '▶');
      play.setAttribute('aria-label', 'Lancer le mix ' + title);
      play.onclick = () => { openMix(); startMix(); };
      tile.append(play);
    }
    $('cards').append(tile);
  }
}

function renderHomePlaylists(id, ids) {
  const section = $(id);
  const cards = section.querySelector('.home-playlist-cards');
  cards.replaceChildren();
  for (const listId of ids) {
    const list = playlists.find(item => item.id === listId);
    if (!list) continue;
    const card = element('button','music-card home-playlist-card','');
    const cover = new Image();
    cover.src = playlistCover(list);
    cover.alt = '';
    card.append(cover, element('strong','track-title',list.name));
    card.onclick = () => {
      view = list.id;
      $('search').value = '';
      render();
      $('collection-title').focus();
    };
    cards.append(card);
  }
  section.hidden = !cards.childElementCount;
}

const workspace = document.querySelector('.workspace');
const compactView = matchMedia('(max-width:950px)');
const sidePanels = {
  library: {button:$('toggle-library'), panel:$('library-panel'), label:'Bibliothèque'},
  now: {button:$('toggle-now'), panel:$('now-panel'), label:'En cours'},
};
function updateSidePanels() {
  for (const [id,{button,panel,label}] of Object.entries(sidePanels)) {
    const collapsed = read('panel-' + id + '-collapsed', id === 'now' && compactView.matches);
    workspace.classList.toggle(id + '-collapsed',collapsed);
    panel.hidden = collapsed;
    button.setAttribute('aria-expanded',String(!collapsed));
    button.title = (collapsed ? 'Afficher' : 'Réduire') + ' le panneau';
    button.textContent = (collapsed ? '＋ ' : '− ') + label;
  }
}
for (const [id,{button}] of Object.entries(sidePanels)) {
  button.onclick = () => {
    save('panel-' + id + '-collapsed',button.getAttribute('aria-expanded') === 'true');
    updateSidePanels();
  };
}
for (const [id,{panel}] of Object.entries(sidePanels)) {
  const grip = $('resize-' + id);
  const minimum = id === 'library' ? 150 : 185;
  const direction = id === 'library' ? 1 : -1;
  const property = '--' + id + '-size';
  const key = 'panel-' + id + '-width';
  const maximum = () => Math.floor(workspace.clientWidth * (id === 'now' && compactView.matches ? .6 : .35));
  const refresh = () => {
    grip.setAttribute('aria-valuemin', minimum);
    grip.setAttribute('aria-valuemax', maximum());
    grip.setAttribute('aria-valuenow', panel.offsetWidth);
  };
  const setWidth = width => {
    workspace.style.setProperty(property, Math.round(Math.max(minimum,Math.min(maximum(),width))) + 'px');
  };
  const stored = read(key, 0);
  if (Number.isFinite(stored) && stored > 0) workspace.style.setProperty(property, stored + 'px');
  new ResizeObserver(refresh).observe(panel);
  const persist = () => save(key, panel.offsetWidth);
  let drag;
  grip.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return;
    drag = {id:event.pointerId, x:event.clientX, width:panel.offsetWidth,
      scale:workspace.getBoundingClientRect().width / workspace.offsetWidth};
    grip.setPointerCapture(event.pointerId);
    grip.classList.add('resizing');
  });
  grip.addEventListener('pointermove', event => {
    if (event.pointerId === drag?.id) setWidth(drag.width + direction * (event.clientX - drag.x) / drag.scale);
  });
  grip.addEventListener('lostpointercapture', () => {
    if (drag && panel.offsetWidth && workspace.style.getPropertyValue(property)) persist();
    drag = undefined;
    grip.classList.remove('resizing');
  });
  grip.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    setWidth(panel.offsetWidth + direction * (event.key === 'ArrowLeft' ? -16 : 16));
    persist();
  });
}

compactView.addEventListener('change',updateSidePanels);
$('close-now').onclick = () => {
  $('toggle-now').click();
  $('toggle-now').focus();
};
updateSidePanels();

$('playlist-pin').onclick = () => {
  const list = activePlaylist();
  if (!list) return;
  if (pinnedPlaylists.has(list.id)) pinnedPlaylists.delete(list.id);
  else pinnedPlaylists.add(list.id);
  save('pinned-playlists',[...pinnedPlaylists]);
  render();
};

function resumeDetail(track) {
  return track.artist + ' · ' + formatTime(lastPosition.seconds);
}

function render() {
  if (view !== 'mix') selectedMix = null;
  const rows = available();
  const list = activePlaylist();
  const pinned = pinnedPlaylists.has(list?.id);
  $('playlist-pin').textContent = pinned ? 'Désépingler de l’accueil' : 'Épingler à l’accueil';
  $('playlist-pin').setAttribute('aria-pressed',String(pinned));
  const manualCollection = list?.id || (view === 'favorites' ? 'favorites' : null);
  if (displayedPlaylistId !== manualCollection) playlistSort = 'default';
  displayedPlaylistId = manualCollection;
  const sort = manualCollection ? playlistSort : settings.sort;
  $('sort').value = sort;
  const order = list?.ids || (view === 'favorites' ? favoriteIds() : []);
  const canReorder = Boolean(manualCollection && sort === 'default' && rows.length > 1);
  const persistOrder = list
    ? ids => savePlaylist(list,list.name,ids)
    : ids => { favoriteOrder = ids; save('favorites-order',ids); render(); };
  window.dispatchEvent(new CustomEvent('spicify:playlist-render', {detail:list}));
  $('playlist-reorder-hint').hidden = !manualCollection || rows.length < 2;
  $('playlist-reorder-hint').textContent = canReorder
    ? 'Attrape la poignée ⠿ pour déplacer un titre.'
    : 'Choisis « Ordre de la collection » pour déplacer les titres.';
  $('rename-list').hidden = $('delete-list').hidden = !list;
  if (manualCollection) rows.sort((a,b) => order.indexOf(a.id) - order.indexOf(b.id));
  if (selectedMix) rows.sort((a,b) => selectedMix.ids.indexOf(a.id) - selectedMix.ids.indexOf(b.id));
  else if (sort !== 'default') rows.sort((a,b) => sort === 'duration' ? (a.duration || 0)-(b.duration || 0) : String(a[sort] || '').localeCompare(String(b[sort] || ''), 'fr'));
  if(view==='history') rows.sort((a,b)=>history.indexOf(a.id)-history.indexOf(b.id));
  renderHome();
  $('collection-title').textContent = selectedMix?.title || views[view] || list?.name || "Historique";
  $('count').textContent = rows.length + (rows.length === 1 ? ' titre' : ' titres');
  $('play-mix').hidden = !selectedMix;
  $('save-mix').hidden = !selectedMix?.ids.length;
  $('play-mix').disabled = !rows.length;
  $('tracks').replaceChildren();
  $('play').disabled = !current && !rows.length;
  window.dispatchEvent(new Event('spicify:mini-update'));
  for (const button of document.querySelectorAll('[data-view]')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === view));
  }
  if (!rows.length) {
    const message = $('search').value.trim() ? 'Aucun résultat.' : {
      home: 'Importe des fichiers audio pour commencer.',
      all: 'Importe des fichiers audio pour commencer.',
      favorites: 'Touche le cœur à côté d’un titre pour le retrouver ici.',
      local: 'Touche Importer pour ajouter des MP3 depuis tes fichiers.',
      online: 'Aucun titre en ligne pour le moment.',
    }[view] || 'Aucun titre dans cette collection.';
    $('tracks').append(element('li', 'empty', message));
  }
  for (const [index, track] of rows.entries()) {
    const row = element('li', 'track-row', '');
    const number = element('span', 'track-number', String(index + 1));
    const play = element('button', 'track-main', '');
    const icon = element('span', 'track-icon', track.id === current ? '▶' : '♪');
    icon.setAttribute('aria-hidden', 'true');
    if (track.artwork) { const img = new Image(); img.src = track.artwork; img.alt = ''; img.loading = 'lazy'; icon.replaceChildren(img); }
    const copy = element('span', 'track-copy', '');
    copy.append(element('span', 'track-title', track.title), element('span', 'track-meta', track.artist));
    play.append(icon, copy);
    play.onclick = () => playTrack(track);
    if (track.id === current) play.setAttribute('aria-current', 'true');
    const actions = element('span', 'track-actions', '');
    const liked = favorites.has(track.id);
    const like = element('button', liked ? 'liked' : '', liked ? '♥' : '♡');
    like.setAttribute('aria-label', (liked ? 'Retirer des favoris : ' : 'Ajouter aux favoris : ') + track.title);
    like.setAttribute('aria-pressed', String(liked));
    like.onclick = () => toggleFavorite(track);
    actions.append(like);

    const queued = element('button','','≡'); queued.title = 'Ajouter à la file d’attente'; queued.setAttribute('aria-label',queued.title); queued.onclick = () => { queue.push(track.id); notice(track.title + ' · Ajouté à la file d’attente'); renderQueue(); }; actions.append(queued);
    const add = element('button','','＋');
    add.title = 'Ajouter à une playlist';
    add.setAttribute('aria-label',add.title);
    add.onclick = () => choosePlaylist(track);
    actions.append(add);
    if (list) {
      const remove = element('button','','−');
      remove.title = 'Retirer de la playlist';
      remove.onclick = async () => {
        try { await savePlaylist(list,list.name,list.ids.filter(id=>id!==track.id)); notice('Titre retiré de ' + list.name); }
        catch(error) { notice(error.message); }
      };
      actions.append(remove);
    }
    if(!track.local){const dl=element('button','','↓');dl.title='Enregistrer hors ligne';dl.onclick=async()=>{try{const r=await fetch(track.url);if(!r.ok)throw Error();const file=await r.blob();const copy={...track,id:'offline-'+track.id,local:true};await storage('readwrite',st=>st.put({...copy,file}));if(!personal.some(t=>t.id===copy.id))personal.push(copy);render();notice('Disponible hors ligne.');}catch{notice('Téléchargement impossible.');}};actions.append(dl);}

    if (track.local) {
      const remove = element('button', '', '×');
      remove.setAttribute('aria-label', 'Retirer ' + track.title);
      remove.onclick = () => removeTrack(track);
      actions.append(remove);
    }
    row.append(number, play, element('span', 'track-source', [track.album, track.duration ? formatTime(track.duration) : ''].filter(Boolean).join(' · ') || '—'), actions);
    if (canReorder) {
      window.dispatchEvent(new CustomEvent('spicify:playlist-row', {detail:{row,list,track,order,persistOrder}}));
    }
    $('tracks').append(row);
  }
}

function updateNow(track) {
  updateStageArtwork(track);
  $('playing').textContent = $('now-title').textContent = track?.title || 'Choisis un morceau';
  $('artist').textContent = track?.artist || '';
  document.querySelector('.now .cover').src = track?.artwork || './spicify-black-512.png';
  $('now-artist').textContent = track?.artist || 'Il s’affichera ici.';
  window.dispatchEvent(new CustomEvent('spicify:lyrics-track', {detail:track}));
  window.dispatchEvent(new Event('spicify:mini-update'));
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = track && 'MediaMetadata' in window
      ? new MediaMetadata({ title: track.title, artist: track.artist, artwork: [{ src: new URL(track.artwork || './spicify-black-512.png', location.href).href }] })
      : null;
  }
}

function formatTime(seconds) {
  const whole = Number.isFinite(seconds) ? Math.floor(seconds) : 0;
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
}
function updateControls() {
  const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
  $('seek').disabled = !duration;
  $('seek').max = duration || 1;
  $('seek').value = audio.currentTime;
  $('elapsed').textContent = formatTime(audio.currentTime);
  $('duration').textContent = formatTime(duration);
  $('play').textContent = audio.paused ? '▶' : 'Ⅱ';
  $('play').setAttribute('aria-label', audio.paused ? 'Lecture' : 'Pause');
  $('stage-play').textContent = $('play').textContent;
  $('stage-play').setAttribute('aria-label', $('play').getAttribute('aria-label'));
  $('stage-play').disabled = $('play').disabled;
  window.dispatchEvent(new Event('spicify:mini-update'));
  $('stage-seek').disabled = $('seek').disabled;
  $('stage-seek').max = $('seek').max;
  $('stage-seek').value = $('seek').value;
  $('stage-time').textContent = $('elapsed').textContent + ' / ' + $('duration').textContent;
}
for (const deck of [audio, spareAudio]) {
  for (const event of ['play', 'pause', 'timeupdate', 'durationchange', 'emptied']) {
    deck.addEventListener(event, () => { if (deck === audio) updateControls(); });
  }
}
for (const id of ['seek','stage-seek']) $(id).oninput = () => {
  stopFade();
  audio.currentTime = Number($(id).value);
  fadeAttempted = -1;
};
$('play').onclick = () => {
  if (selectedMix && !selectedMix.ids.includes(current)) { playTrack(mixSelection()[0]); return; }
  const list = activePlaylist();
  if (list && !list.ids.includes(current)) {
    const visible = new Map(available().map(track => [track.id,track]));
    playTrack(list.ids.map(id => visible.get(id)).find(Boolean));
    return;
  }
  if (!current) { const saved = tracks().find(track => track.id === lastPosition?.id); playTrack(saved || available()[0], saved ? lastPosition.seconds : 0); return; }
  if (audio.paused) {
    window.dispatchEvent(new Event('spicify:prepare-audio'));
    audio.play().catch(() => notice('Impossible de lire ce morceau.'));
  }
  else { stopFade(); audio.pause(); }
};
for (const button of document.querySelectorAll('[data-view]')) button.onclick = () => {
  view = button.dataset.view;
  render();
};


async function playTrack(track, resumeAt = 0) {
  if (!track) return;
  const list = activePlaylist();
  const playlistId = list?.ids.includes(track.id) ? list.id : null;
  window.dispatchEvent(new Event('spicify:prepare-audio'));
  stopFade();
  const request = ++playbackRequest;
  try {
    const source = track.local ? (await storage('readonly', store => store.get(track.id)))?.file : null;
    if (request !== playbackRequest) return;
    if (track.local && !source) throw new Error('Fichier introuvable');
    window.dispatchEvent(new Event('spicify:before-track-change'));
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = source ? URL.createObjectURL(source) : null;
    pendingResume = resumeAt > 0 ? request : null;
    audio.src = objectUrl || track.url;
    current = track.id;
    updateNow(track);
    notice('');
    render();
    if (resumeAt > 0) audio.addEventListener('loadedmetadata', () => {
      if (request !== playbackRequest) return;
      if (resumeAt < audio.duration) audio.currentTime = resumeAt;
      pendingResume = null;
    }, {once:true});
    await audio.play();
    if (request !== playbackRequest) return;
    playbackPlaylistId = playlistId;
    recordPlay(track);
    rememberPosition();
    if (view === 'home') renderHome();
  } catch (error) {
    if (request !== playbackRequest || error.name === 'AbortError') return;
    notice(error.name === 'NotAllowedError' ? 'Appuie sur Lecture dans le lecteur.' : 'Ce morceau est indisponible. Vérifie ta connexion ou le format du fichier.');
  }
}

function recordPlay(track) {
  if (playbackPlaylistId) {
    recentPlaylists = [playbackPlaylistId,...recentPlaylists.filter(id=>id!==playbackPlaylistId)].slice(0,8);
    save('recent-playlists',recentPlaylists);
  }
  window.dispatchEvent(new CustomEvent('spicify:play-start', {detail:track}));
  history = [track.id,...history.filter(id=>id!==track.id)].slice(0,200);
  save('history',history);
  if (!track.local && window.privateApiReady) {
    listeningCounts.set(track.id,(listeningCounts.get(track.id) || 0) + 1);
    api('/api/history/'+encodeURIComponent(track.id),{method:'POST'}).catch(e=>notice(e.message));
  } else {
    deviceCounts[track.id] = (deviceCounts[track.id] || 0) + 1;
    save('device-listens',deviceCounts);
  }
}

async function removeTrack(track) {
  if (transition?.target.track.id === track.id || current === track.id) stopFade();
  try {
    await storage('readwrite', store => store.delete(track.id));
    personal = personal.filter(item => item.id !== track.id);
    if (current === track.id) {
      window.dispatchEvent(new Event('spicify:before-track-change'));
      playbackRequest++;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = null;
      current = null;
      updateNow(null);
    }
    render();
  } catch { notice('Impossible de retirer ce morceau.'); }
}

$('files').addEventListener('change', async event => {
  const picker = event.target;
  const files = [...picker.files];
  picker.value = '';
  picker.disabled = true;
  let added = 0, failed = 0;
  try {
    if (files.length) notice('Import des morceaux…');
    await navigator.storage?.persist?.().catch(() => false);
    for (const file of files) {
      if (!file.type.startsWith('audio/') && !/\.(mp3|m4a|wav|aac|ogg|flac)$/i.test(file.name)) { failed++; continue; }
      const name = file.name.replace(/\.[^.]+$/, '');
      const separator = name.lastIndexOf(' - ');
      const track = {
        id: 'local-' + file.name + '-' + file.size + '-' + file.lastModified,
        filename: file.name,
        title: separator > 0 ? name.slice(0, separator) : name,
        artist: separator > 0 ? name.slice(separator + 3) : 'Artiste inconnu',
        addedAt: new Date().toISOString().replace('T',' ').slice(0,19),
        local: true,
      };
      if (personal.some(item => item.id === track.id)) continue;
      try {
        await storage('readwrite', store => store.put({ ...track, file }));
        personal.push(track);
        added++;
      } catch { failed++; }
    }
    notice(added + ' morceau(x) ajouté(s).' + (failed ? ' ' + failed + ' fichier(s) non importé(s). Vérifie le format et l’espace libre.' : ''));
    render();
  } finally { picker.disabled = false; }
});

function mixSelection() {
  const byId = new Map(available().filter(track => navigator.onLine || track.local).map(track => [track.id,track]));
  return selectedMix.ids.map(id => byId.get(id)).filter(Boolean);
}
function startMix() {
  const first = mixSelection()[0];
  if (first) playTrack(first);
}
$('play-mix').onclick = startMix;
function nextTarget(direction, automatic) {
  if (selectedMix?.surprise) {
    const list = mixSelection();
    const position = list.findIndex(track => track.id === current);
    const track = list[position < 0 ? 0 : position + direction];
    if (track) return {track};
    if (list.length && settings.repeat === 'all') return {track:list[direction > 0 ? 0 : list.length - 1]};
    return;
  }
  if (direction > 0) {
    for (const id of queue) {
      const track = tracks().find(item => item.id === id);
      if (track && (navigator.onLine || track.local)) return {track, queued:true};
    }
  }
  const pool = navigator.onLine ? tracks() : personal;
  const selection = available().filter(track => navigator.onLine || track.local);
  const playlist = activePlaylist();
  if (playlist && playlistSort === 'default') selection.sort((a,b) => playlist.ids.indexOf(a.id) - playlist.ids.indexOf(b.id));
  const list = selectedMix ? mixSelection() : selection.some(track => track.id === current) || !current ? selection : pool;
  if (!list.length) return;
  const position = list.findIndex(track => track.id === current);
  if (automatic && position === list.length - 1 && settings.repeat !== 'all' && !settings.shuffle) return;
  if(settings.shuffle && direction===1 && list.length>1){const others=list.filter(t=>t.id!==current);return {track:others[Math.floor(Math.random()*others.length)]};}
  return {track:list[position < 0 ? 0 : (position + direction + list.length) % list.length]};
}
function consumeQueued(target) {
  if (!target.queued) return;
  const index = queue.indexOf(target.track.id);
  if (index >= 0) { queue.splice(index, 1); renderQueue(); }
  renderQueue();
}
function clearDeck(deck) {
  deck.pause();
  deck.removeAttribute('src');
  deck.load();
}
function stopFade() {
  if (!transition) return;
  const fade = transition;
  transition = null;
  clearInterval(fade.timer);
  clearDeck(fade.incoming);
  if (fade.url) URL.revokeObjectURL(fade.url);
  audio.volume = settings.volume;
}
function finishFade(fade) {
  if (transition !== fade) return;
  window.dispatchEvent(new Event('spicify:before-track-change'));
  transition = null;
  clearInterval(fade.timer);
  const outgoing = audio;
  audio = fade.incoming;
  spareAudio = outgoing;
  playbackRequest++;
  current = fade.target.track.id;
  audio.volume = settings.volume;
  audio.loop = outgoing.loop;
  clearDeck(outgoing);
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = fade.url;
  consumeQueued(fade.target);
  updateNow(fade.target.track);
  updateControls();
  playbackPlaylistId = fade.playlistId;
  recordPlay(fade.target.track);
  rememberPosition();
  render();
}
async function tickFade() {
  if (!settings.crossfade || !settings.autoplay || audio.loop || audio.paused ||
      audio.seeking || transition || fadeAttempted === playbackRequest ||
      !Number.isFinite(audio.duration)) return;
  const left = audio.duration - audio.currentTime;
  if (left <= 0.1 || left > Math.min(settings.crossfade, audio.duration / 2)) return;
  fadeAttempted = playbackRequest;
  const target = nextTarget(1, true);
  if (!target || target.track.id === current) return;
  const list = activePlaylist();
  const playlistId = list?.ids.includes(target.track.id) ? list.id : null;
  const fade = {target, playlistId, incoming:spareAudio, url:null, timer:null, started:false};
  transition = fade;
  try {
    const track = target.track;
    const file = track.local ? (await storage('readonly', store => store.get(track.id)))?.file : null;
    if (transition !== fade) return;
    if (track.local && !file) throw new Error('Fichier introuvable');
    fade.url = file ? URL.createObjectURL(file) : null;
    fade.incoming.src = fade.url || track.url;
    fade.incoming.volume = 0;
    fade.incoming.loop = false;
    await fade.incoming.play();
    if (transition !== fade) return;
    fade.started = true;
    const start = audio.currentTime;
    const length = Math.max(0.05, Math.min(settings.crossfade, audio.duration - start));
    fade.timer = setInterval(() => {
      if (audio.paused && !audio.ended) { stopFade(); return; }
      if (fade.incoming.ended || fade.incoming.error) { stopFade(); return; }
      const progress = Math.max(0, Math.min(1, (audio.currentTime - start) / length));
      audio.volume = settings.volume * Math.cos(progress * Math.PI / 2);
      fade.incoming.volume = settings.volume * Math.sin(progress * Math.PI / 2);
      if (progress === 1) finishFade(fade);
    }, 40);
  } catch {
    if (transition === fade) stopFade();
  }
}
function step(direction, automatic = false) {
  stopFade();
  const target = nextTarget(direction, automatic);
  if (!target) return;
  consumeQueued(target);
  playTrack(target.track);
}
$('prev').onclick = () => step(-1);
$('next').onclick = () => step(1);
for (const deck of [audio, spareAudio]) {
  deck.addEventListener('timeupdate', () => { if (deck === audio) tickFade(); });
  deck.addEventListener('ended', () => {
    if (deck !== audio) return;
    if (transition?.started) finishFade(transition);
    else if (settings.autoplay) step(1,true);
  });
}
$('search').oninput = render;
let installPrompt;
function showInstallPanel(open) {
  $('guide').hidden = !open;
  document.querySelector('.workspace').classList.toggle('install-open', open);
  $('install').setAttribute('aria-expanded', String(open));
  if (open) $('close-guide').focus();
  else if (!$('install').hidden) $('install').focus();
}
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
  $('confirm-install').hidden = false;
});
function hideInstallOptions() {
  $('install').hidden = true;
  $('settings-install').hidden = true;
  showInstallPanel(false);
}
window.addEventListener('appinstalled', hideInstallOptions);
if (new URLSearchParams(location.search).has('desktop') ||
    matchMedia('(display-mode: standalone)').matches || navigator.standalone) hideInstallOptions();
$('install').onclick = () => showInstallPanel($('guide').hidden);
$('close-guide').onclick = () => showInstallPanel(false);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('guide').hidden) showInstallPanel(false);
});
$('confirm-install').onclick = async () => {
  if (!installPrompt) return;
  const prompt = installPrompt;
  installPrompt = null;
  $('confirm-install').hidden = true;
  try { await prompt.prompt(); } catch {}
};
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => notice('Le mode hors ligne est indisponible.'));
}

fetch('./catalogue.json').then(response => {
  if (!response.ok) throw new Error('Catalogue indisponible');
  return response.json();
}).then(items => {
  if (!document.body.classList.contains('public-catalogue') && !window.privateApiReady) { catalogue = items; render(); }
}).catch(() => {
  if (!document.body.classList.contains('authenticated')) notice('Le catalogue en ligne est indisponible.');
});
db.then(connection => new Promise((resolve, reject) => {
  const request = connection.transaction('tracks').objectStore('tracks').openCursor();
  const saved = [];
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) { resolve(saved); return; }
    const { file, ...track } = cursor.value;
    saved.push(track);
    cursor.continue();
  };
  request.onerror = () => reject(request.error);
})).then(saved => {
  const items = new Map(saved.map(track => [track.id, track]));
  for (const track of personal) items.set(track.id, track);
  personal = [...items.values()];
  render();
}).catch(() => notice('Le stockage des morceaux est indisponible sur cet appareil.'));
render();


function applySettings(){if(!transition)audio.volume=settings.volume;audio.loop=settings.repeat === 'one' || settings.repeat === true;if(!settings.autoplay || audio.loop)stopFade();document.documentElement.dataset.theme=settings.theme;document.documentElement.dataset.motion=String(settings.motion);document.documentElement.style.setProperty('--accent',settings.accentEnabled ? settings.accent : 'var(--neutral-accent)');$('volume').value=$('settings-volume').value=settings.volume;$('autoplay').checked=settings.autoplay;$('accent').value=settings.accent;$('accent').disabled=!settings.accentEnabled;$('accent-enabled').checked=settings.accentEnabled;for(const k of ['shuffle','repeat'])$(k).setAttribute('aria-pressed',String(settings[k]));$('repeat').title=settings.repeat==='all'?'Répéter la collection':audio.loop?'Répéter le titre':'Sans répétition';$('repeat').textContent=audio.loop?'↻¹':settings.repeat==='all'?'↻∞':'↻';save('settings',settings);}
$('shuffle').onclick=()=>{settings.shuffle=!settings.shuffle;applySettings();};
$('repeat').onclick=()=>{settings.repeat=audio.loop?'all':settings.repeat==='all'?false:'one';applySettings();};
for(const k of ['volume','settings-volume'])$(k).oninput=()=>{settings.volume=Number($(k).value);applySettings();};
$('autoplay').onchange=()=>{settings.autoplay=$('autoplay').checked;applySettings();};$('accent-enabled').onchange=()=>{settings.accentEnabled=$('accent-enabled').checked;applySettings();};$('accent').onchange=()=>{settings.accent=$('accent').value;applySettings();};
$('settings').onclick=async()=>{$('settings-dialog').showModal();try{const e=await navigator.storage.estimate();$('storage-info').textContent='Stockage utilisé : '+Math.round(e.usage/1048576)+' Mo';}catch{$('storage-info').textContent='Estimation indisponible.';}};
$('close-settings').onclick=()=>$('settings-dialog').close();$('settings-install').onclick=()=>{$('settings-dialog').close();showInstallPanel(true);};
for (const dialog of [$('settings-dialog'),$('recap')]) {
  const outside = event => {
    const {left,top,right,bottom} = dialog.getBoundingClientRect();
    return event.target === dialog &&
      (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom);
  };
  let backdropPointer = null;
  dialog.addEventListener('pointerdown', event => {
    backdropPointer = event.button === 0 && outside(event) ? event.pointerId : null;
  });
  dialog.addEventListener('pointerup', event => {
    const close = event.pointerId === backdropPointer && outside(event);
    backdropPointer = null;
    if (close) dialog.close();
  });
  for (const event of ['pointercancel','close']) {
    dialog.addEventListener(event,() => { backdropPointer = null; });
  }
}
$('clear-history').onclick=async()=>{
  if (!confirm('Effacer l’historique et le récap d’écoute ?')) return;
  try {
    if (window.privateApiReady) await api('/api/history',{method:'DELETE'});
    history=[];listeningCounts.clear();deviceCounts={};
    save('history',history);save('device-listens',deviceCounts);
    window.dispatchEvent(new Event('spicify:clear-history'));
    render();
  } catch (error) { notice(error.message); }
};
applySettings();renderPlaylists();


// Connexion privée et synchronisation avec le serveur personnel.
const api = async (url, options={}) => {
  const response = await fetch(url, {credentials:'same-origin', ...options, headers:{'Content-Type':'application/json','X-Spicify-Local':'1','X-Spicify-Profile':profileId, ...(options.headers||{})}});
  if (response.status === 401) throw new Error('Session expirée. Reconnecte-toi.');
  if (!response.ok) { let detail='Erreur serveur'; try { detail=(await response.json()).error || detail; } catch {} throw new Error(detail); }
  return response.status === 204 ? null : response.json();
};
async function loadPrivateLibrary() {
  const [serverTracks, serverFavorites, serverPlaylists, serverHistory] = await Promise.all([
    api('/api/tracks'), api('/api/favorites'), api('/api/playlists'), api('/api/history')
  ]);
  catalogue = serverTracks;
  listeningCounts = new Map();
  for (const {track_id} of serverHistory) listeningCounts.set(track_id,(listeningCounts.get(track_id) || 0) + 1);
  favorites = new Set([...serverFavorites, ...[...favorites].filter(id=>id.startsWith('local-') || id.startsWith('offline-'))]);
  playlists = [...serverPlaylists, ...playlists.filter(item=>item.id.startsWith('playlist-'))];
  history = [...new Set([...serverHistory.map(item=>item.track_id), ...history.filter(id=>id.startsWith('local-') || id.startsWith('offline-'))])];
  save('playlists',playlists); save('history',history); save('favorites',[...favorites]);
  renderPlaylists(); render();
}
function switchProfile(id) {
  try {
    localStorage.setItem(profileKey,id);
    location.reload();
  } catch { notice('Le navigateur ne peut pas mémoriser le profil.'); }
}
async function checkPrivateSession() {
  const selector = $('profile-select');
  try {
    const health = await api('/api/health');
    if (health.publicCatalogue) {
      catalogue = await api('/api/tracks');
      $('app-version').textContent = 'Spicify V5.45 · Catalogue public';
      document.body.classList.add('public-catalogue','authenticated');
      renderPlaylists();
      render();
      return;
    }
    const profiles = await api('/api/profiles');
    if (!profiles.some(profile=>profile.id===profileId)) {
      switchProfile('principal');
      return;
    }
    for (const profile of profiles) selector.add(new Option(profile.name,profile.id));
    selector.value = profileId;
    selector.onchange = () => switchProfile(selector.value);
    await loadPrivateLibrary();
    window.privateApiReady = true;
    render();
    document.body.classList.add('authenticated');
    save('offline-allowed',true);
  } catch (error) {
    $('login-error').textContent = 'Impossible de charger Spicify. Vérifie que le serveur V5 est démarré.';
    if (error instanceof TypeError && read('offline-allowed',false)) $('offline-entry').hidden=false;
  }
}
$('new-profile').onclick=async()=>{
  if (!window.privateApiReady) { notice('Démarre le serveur local pour créer un profil.'); return; }
  const name=prompt('Nom du nouveau profil')?.trim();
  if (!name) return;
  try {
    const profile=await api('/api/profiles',{method:'POST',body:JSON.stringify({name})});
    switchProfile(profile.id);
  } catch(error) { alert(error.message); }
};
checkPrivateSession();
$('offline-entry').onclick=()=>{
  catalogue=[]; view='local'; document.body.classList.add('authenticated'); render();
};

const refreshLibraryButton=document.getElementById('refresh-library'); if(refreshLibraryButton) refreshLibraryButton.onclick=async()=>{refreshLibraryButton.disabled=true;try{await api('/api/library/scan',{method:'POST'});await loadPrivateLibrary();notice('Bibliothèque actualisée.');}catch(e){notice(e.message);}finally{refreshLibraryButton.disabled=false;}};

function choosePlaylist(track) {
  const dialog = $('playlist-destination');
  const choices = $('playlist-destination-list');
  const status = $('playlist-destination-status');
  const create = $('playlist-destination-new');
  $('playlist-destination-track').textContent = track.title;
  choices.replaceChildren();
  status.textContent = '';
  create.disabled = false;
  const compatible = playlists.filter(list => list.id.startsWith('playlist-') || (!track.local && window.privateApiReady));
  for (const list of compatible) {
    const button = element('button','playlist-choice','');
    button.type = 'button';
    const image = element('img','','');
    image.src = playlistCover(list);
    image.alt = '';
    button.append(image,element('span','',list.name));
    const included = list.ids.includes(track.id);
    button.disabled = included;
    if (included) button.append(element('small','','Déjà ajouté'));
    button.onclick = async () => {
      const buttons = [...choices.querySelectorAll('button')].filter(item=>!item.disabled);
      for (const item of [...buttons,create]) item.disabled = true;
      status.textContent = '';
      try {
        await savePlaylist(list,list.name,[...list.ids,track.id]);
        dialog.close();
        notice('Ajouté à ' + list.name);
      } catch (error) {
        status.textContent = error.message;
        for (const item of [...buttons,create]) item.disabled = false;
      }
    };
    choices.append(button);
  }
  create.onclick = () => {
    dialog.close();
    window.dispatchEvent(new CustomEvent('spicify:create-playlist-for-track',{detail:track.id}));
  };
  dialog.showModal();
}
async function savePlaylist(list, name, ids) {
  if (!list.id.startsWith('playlist-')) {
    if (!window.privateApiReady) throw new Error('Démarre le serveur local pour modifier cette playlist.');
    if (ids.length > 500) throw new Error('Une playlist peut contenir jusqu’à 500 titres.');
    await api('/api/playlists/' + encodeURIComponent(list.id), {method:'PUT',body:JSON.stringify({name,ids})});
  }
  Object.assign(list,{name,ids});
  save('playlists',playlists);
  renderPlaylists();
  render();
}
$('surprise').onclick = () => {
  const library = (navigator.onLine ? tracks() : personal);
  const candidates = library.filter(track => track.id !== current);
  if (!candidates.length && !library.length) { notice('Ajoute des morceaux pour lancer une surprise.'); return; }
  const recency = track => { const index = history.indexOf(track.id); return index < 0 ? Infinity : index; };
  candidates.sort((a,b) => recency(a) === recency(b) ? 0 : recency(a) > recency(b) ? -1 : 1);
  const pool = candidates.slice(0,12);
  const first = pool[Math.floor(Math.random() * pool.length)] || library[0];
  const artist = normalize(first.artist);
  const album = normalize(first.album || '');
  const affinity = track => {
    const sameArtist = artist && artist !== 'artiste inconnu' && normalize(track.artist) === artist;
    if (sameArtist && album && normalize(track.album || '') === album) return 2;
    return sameArtist ? 1 : 0;
  };
  const following = library.filter(track => track.id !== first.id);
  following.sort((a,b) => affinity(b) - affinity(a) || candidates.indexOf(a) - candidates.indexOf(b));
  const ids = [first.id,...following.slice(0,19).map(track=>track.id)];
  selectedMix = {title:'Surprise',ids,surprise:true};
  view='mix';
  $('search').value='';
  render();
  playTrack(first);
};
$('rename-list').onclick = async () => {
  const list = activePlaylist();
  const name = prompt('Nom de la playlist',list.name)?.trim();
  if (!name) return;
  try { await savePlaylist(list,name.slice(0,80),list.ids); } catch(error) { notice(error.message); }
};
$('delete-list').onclick = async () => {
  const list = activePlaylist();
  if (!confirm('Supprimer la playlist « ' + list.name + ' » ?')) return;
  try {
    if (window.privateApiReady && !list.id.startsWith('playlist-')) await api('/api/playlists/' + encodeURIComponent(list.id),{method:'DELETE'});
    playlists = playlists.filter(item=>item.id!==list.id);
    save('playlists',playlists);view='all';renderPlaylists();render();
  } catch(error) { notice(error.message); }
};
function renderQueue() {
  $('queue-items').replaceChildren();
  if (!queue.length) $('queue-items').append(element('li','queue-item','La file est vide.'));
  for(const [index,id] of queue.entries()) {
    const row=element('li','queue-item',tracks().find(track=>track.id===id)?.title || 'Titre indisponible');
    const button = element('button','','×');
    button.setAttribute('aria-label','Retirer de la file');
    button.onclick = () => { queue.splice(index,1); renderQueue(); notice('Titre retiré de la file d’attente'); };
    row.append(' ',button);
    $('queue-items').append(row);
  }
}
$('queue-open').onclick=()=>{renderQueue();$('queue-dialog').showModal();};
$('queue-close').onclick=()=>$('queue-dialog').close();
const taskbarBridge = new URLSearchParams(location.search).has('desktop') && window.chrome?.webview;
if (taskbarBridge) {
  function currentTaskbarTrack() { return tracks().find(track => track.id === current); }
  let previousState;
  function publishTaskbarState() {
    const track = currentTaskbarTrack();
    const state = 'taskbar:' + (track ? 1 : 0) + (audio.paused ? 0 : 1) +
      (track && favorites.has(track.id) ? 1 : 0);
    if (state !== previousState) {
      previousState = state;
      taskbarBridge.postMessage(state);
    }
  }
  window.addEventListener('spicify:mini-update',publishTaskbarState);
  taskbarBridge.addEventListener('message',event => {
    switch (event.data) {
      case 'taskbar-prev': $('prev').click(); break;
      case 'taskbar-play': $('play').click(); break;
      case 'taskbar-next': $('next').click(); break;
      case 'taskbar-favorite': {
        const track = currentTaskbarTrack();
        if (track) toggleFavorite(track);
        break;
      }
    }
  });
  publishTaskbarState();
}
const stage = $('player-stage');
let paletteRequest = 0;
function updateStageArtwork(track) {
  const request = ++paletteRequest;
  const cover = $('stage-cover');
  cover.src = track?.artwork || './spicify-black-512.png';
  $('stage-title').textContent = track?.title || 'Choisis un morceau';
  $('stage-artist').textContent = track ? [track.artist, track.album].filter(Boolean).join(' · ') : '';
  $('lyrics-cover').src = cover.src;
  document.documentElement.style.removeProperty('--album-color');
  const image = new Image();
  image.onload = () => {
    if (request !== paletteRequest) return;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 12;
    const context = canvas.getContext('2d');
    if (!context) return;
    try {
      context.drawImage(image, 0, 0, 12, 12);
      const pixels = context.getImageData(0, 0, 12, 12).data;
      const sums = [0,0,0];
      let total = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        const colors = [pixels[index],pixels[index+1],pixels[index+2]];
        const weight = (Math.max(...colors) - Math.min(...colors) + 32) * pixels[index+3];
        colors.forEach((value, channel) => { sums[channel] += value * weight; });
        total += weight;
      }
      if (total) document.documentElement.style.setProperty('--album-color','rgb(' + sums.map(sum => Math.round(sum / total * 0.62)).join(' ') + ')');
    } catch {}
  };
  image.src = cover.src;
}
$('crossfade').value = settings.crossfade;
$('crossfade-value').textContent = settings.crossfade ? settings.crossfade + ' s' : 'Désactivé';
$('crossfade').oninput = () => {
  stopFade();
  settings.crossfade = Number($('crossfade').value);
  $('crossfade-value').textContent = settings.crossfade ? settings.crossfade + ' s' : 'Désactivé';
  fadeAttempted = -1;
  save('settings',settings);
};
$('fullscreen').onclick = async () => {
  stage.showModal();
  updateControls();
  $('stage-play').disabled = $('play').disabled;
  try { await stage.requestFullscreen?.(); } catch {}
};
$('stage-close').onclick = () => stage.close();
stage.addEventListener('close', () => {
  if (document.fullscreenElement === stage) document.exitFullscreen().catch(() => {});
});
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement === stage) stage.dataset.native = 'true';
  else if (stage.dataset.native) { delete stage.dataset.native; if (stage.open) stage.close(); }
});
for (const name of ['prev','play','next']) $('stage-' + name).onclick = () => $(name).click();
document.addEventListener('keydown',event=>{
  if (!window.privateApiReady || event.altKey || event.ctrlKey || event.metaKey || document.querySelector('dialog[open]') || event.target.closest('input,select,textarea,button,a,[contenteditable]')) return;
  if (event.code==='Space'){event.preventDefault();$('play').click();}
  if (event.code==='ArrowRight'){event.preventDefault();step(1);}
  if (event.code==='ArrowLeft'){event.preventDefault();step(-1);}
});
function rememberPosition() {
  if (!current || pendingResume === playbackRequest || !audio.readyState || !Number.isFinite(audio.currentTime) || audio.ended) return;
  const previous = lastPosition?.id;
  lastPosition={id:current,seconds:audio.currentTime};save('position',lastPosition);
  lastSavedAt=Date.now();
  if (view !== 'home') return;
  if (previous !== current) { renderHome(); return; }
  const detail = $('resume-detail');
  const track = tracks().find(item => item.id === current);
  if (detail && track) detail.textContent = resumeDetail(track);
}
for (const deck of [audio, spareAudio]) {
  deck.addEventListener('timeupdate',()=>{if (deck === audio && !audio.paused && Date.now()-lastSavedAt >= 5000) rememberPosition();});
  deck.addEventListener('pause',()=>{
    if (deck !== audio) return;
    if (!deck.ended) stopFade();
    rememberPosition();
    if(view==='home')renderHome();
  });
}
window.addEventListener('pagehide',rememberPosition);
$('sort').value=settings.sort;
$('sort').onchange=()=>{
  if (activePlaylist() || view === 'favorites') playlistSort=$('sort').value;
  else { settings.sort=$('sort').value;applySettings(); }
  render();
};
$('theme').value=settings.theme;$('motion').checked=settings.motion;
$('theme').onchange=()=>{settings.theme=$('theme').value;applySettings();};
$('motion').onchange=()=>{settings.motion=$('motion').checked;applySettings();};
$('backup').onclick=async()=>{try{const result=await api('/api/backup',{method:'POST'});alert('Sauvegarde créée dans server/data/backups/' + result.name);}catch(error){alert(error.message);}};
for (const [id,label,action] of [
  ['duplicates','Rechercher les doublons exacts',async()=>{
    const groups=await api('/api/library/duplicates');
    const labels=groups.map(ids=>ids.map(id=>catalogue.find(track=>track.id===id)?.title || id).join(' / '));
    alert(labels.length ? labels.join('\n') : 'Aucun doublon exact trouvé.');
  }],
]) {
  const button=element('button','',label);
  button.id=id;
  button.onclick=async()=>{try{await action();}catch(error){alert(error.message);}};
  $('backup').parentElement.append(' ',button);
}
