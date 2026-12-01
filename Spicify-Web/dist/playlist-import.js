(() => {
  const dialog = $('playlist-import-dialog');
  const form = $('playlist-import-form');
  const status = $('playlist-import-status');
  const key = value => String(value || '').normalize('NFD').replace(/\p{M}/gu, '')
    .toLocaleLowerCase('fr').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  function parse(file, text) {
    if (/\.json$/i.test(file.name)) {
      const data = JSON.parse(text);
      if (!Array.isArray(data?.playlists)) throw new Error('Ce fichier JSON ne contient pas de playlists Spotify.');
      return data.playlists.map(list => ({
        name: list.name, rows: (list.items || []).map(item => {
          const track = item.track || item.localTrack;
          return track ? {title:track.trackName || track.name, artist:track.artistName} : {};
        }),
      }));
    }
    let label = '';
    const rows = [];
    for (const line of text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)) {
      if (line.startsWith('#EXTINF:')) { label = line.slice(line.indexOf(',') + 1); continue; }
      if (line.startsWith('#')) continue;
      let fileName = line.split(/[/\\]/).pop();
      try { fileName = decodeURIComponent(fileName); } catch {}
      rows.push({label, fileName:fileName.replace(/\.[^.]+$/, '')});
      label = '';
    }
    return [{name:file.name.replace(/\.[^.]+$/, ''), rows}];
  }

  function match(row) {
    const title = key(row.title), artist = key(row.artist);
    const labels = [key(row.label), key(row.fileName)].filter(Boolean);
    const matches = catalogue.filter(track => {
      const name = key(track.title), performer = key(track.artist);
      if (title) return name === title && (!artist || performer === artist || performer.startsWith(artist + ' '));
      return labels.some(label => [name, name + ' ' + performer, performer + ' ' + name].includes(label));
    });
    return matches.length === 1 ? matches[0].id : null;
  }

  $('import-playlists').onclick = () => { form.reset(); status.textContent = ''; dialog.showModal(); };
  $('close-playlist-import').onclick = () => dialog.close();
  form.onsubmit = async event => {
    event.preventDefault();
    const file = $('playlist-file').files[0];
    if (!file || !window.privateApiReady) {
      status.textContent = 'Connecte-toi à Spicify pour importer une playlist.';
      return;
    }
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    let created = 0, added = 0, skipped = 0, overflow = 0;
    try {
      if (!/\.(json|m3u8?)$/i.test(file.name) || file.size > 8 * 1024 * 1024) throw new Error('Choisis un fichier M3U, M3U8 ou JSON de 8 Mo maximum.');
      status.textContent = 'Recherche des titres dans ta bibliothèque…';
      const lists = parse(file, (await file.text()).replace(/^\uFEFF/, ''));
      for (const list of lists) {
        const ids = new Set();
        for (const row of list.rows) {
          const id = match(row);
          if (!id) skipped++;
          else if (ids.has(id)) continue;
          else if (ids.size < 500) ids.add(id);
          else overflow++;
        }
        if (!ids.size) continue;
        const name = String(list.name || '').trim().slice(0, 80) || 'Playlist importée';
        const result = await api('/api/playlists', {method:'POST',body:JSON.stringify({name,ids:[...ids]})});
        playlists.push(result);
        view = result.id;
        created++;
        added += result.ids.length;
      }
      status.textContent = created + ' playlist(s), ' + added + ' titre(s) ajouté(s). ' + skipped +
        ' entrée(s) introuvable(s) ou ambiguë(s).' + (overflow ? ' ' + overflow + ' titre(s) au-delà de la limite de 500 par playlist.' : '');
    } catch (error) {
      status.textContent = 'Import interrompu. ' + created + ' playlist(s) déjà créée(s). ' + error.message;
    } finally {
      save('playlists', playlists);
      renderPlaylists();
      render();
      submit.disabled = false;
    }
  };
})();
