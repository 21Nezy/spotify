(() => {
  const launch = $('mini-player');
  const pip = window.documentPictureInPicture;
  let mini;
  let controls;
  let fallback;
  const desktop = new URLSearchParams(location.search).has('desktop');
  const bridge = desktop ? window.chrome?.webview : null;
  bridge?.addEventListener('message', event => {
    if (event.data === 'mini-restored' && fallback) closeFallback(false);
  });
  function refresh() {
    if ((!fallback && (!mini || mini.closed)) || !controls) return;
    controls.cover.src = document.querySelector('.now .cover').src;
    controls.title.textContent = $('playing').textContent;
    controls.artist.textContent = $('artist').textContent;
    controls.play.textContent = audio.paused ? '▶' : 'Ⅱ';
    controls.play.setAttribute('aria-label',audio.paused ? 'Lecture' : 'Pause');
    controls.play.disabled = $('play').disabled;
  }
  function closeFallback(notifyHost = true) {
    if (notifyHost && bridge) bridge.postMessage('close-mini');
    document.body.classList.remove('desktop-mini');
    fallback.remove();
    fallback = null;
    controls = null;
    launch.setAttribute('aria-pressed','false');
    launch.focus();
  }
  function showFallback() {
    fallback = element('section','mini-player-fallback');
    fallback.setAttribute('aria-label','Mini lecteur');
    if (bridge) fallback.addEventListener('pointerdown', event => {
      if (event.button === 0 && !event.target.closest('button')) bridge.postMessage('drag-mini');
    });
    const main = element('main');
    const cover = element('img'); cover.alt = '';
    const info = element('div');
    const title = element('strong');
    const artist = element('small');
    const actions = element('nav');
    for (const [id,icon,label] of [['prev','⏮','Précédent'],['play','▶','Lecture'],['next','⏭','Suivant']]) {
      const button = element('button','',icon);
      button.setAttribute('aria-label',label);
      button.onclick = () => $(id).click();
      actions.append(button);
    }
    const close = element('button','','×');
    close.setAttribute('aria-label','Fermer le mini lecteur');
    close.onclick = () => closeFallback();
    info.append(title,artist,actions);
    main.append(cover,info,close);
    fallback.append(main);
    document.body.append(fallback);
    controls = {cover,title,artist,play:actions.children[1]};
    launch.setAttribute('aria-pressed','true');
    refresh();
    if (bridge) {
      document.body.classList.add('desktop-mini');
      bridge.postMessage('open-mini');
    }
  }
  window.addEventListener('spicify:mini-update',refresh);
  launch.onclick = async () => {
    if (fallback) { closeFallback(); return; }
    if (!pip || desktop) { showFallback(); return; }
    if (mini && !mini.closed) { mini.close(); return; }
    launch.disabled = true;
    try {
      mini = await pip.requestWindow({width:340,height:144});
      const doc = mini.document;
      doc.title = 'Spicify — Mini lecteur';
      const style = doc.createElement('style');
      style.textContent = 'body{margin:0;padding:12px;box-sizing:border-box;font:14px system-ui;color:#f5f6f7;background:#15171b;display:grid;min-height:100vh;align-content:center}main{display:grid;grid-template-columns:66px minmax(0,1fr);gap:12px;align-items:center}img{width:66px;height:66px;border-radius:9px;object-fit:cover}strong,small{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}small{color:#c5c9cf;margin-top:3px}nav{display:flex;gap:8px;margin-top:8px}button{border:0;border-radius:8px;min-width:42px;min-height:34px;background:#30343b;color:white;cursor:pointer}button:disabled{opacity:.55}';
      doc.head.append(style);
      const main = doc.createElement('main');
      const cover = doc.createElement('img'); cover.alt='';
      const info = doc.createElement('div');
      const title = doc.createElement('strong');
      const artist = doc.createElement('small');
      const actions = doc.createElement('nav');
      const buttons = [['prev','⏮','Précédent'],['play','▶','Lecture'],['next','⏭','Suivant']].map(([id,icon,label]) => {
        const button = doc.createElement('button');
        button.textContent = icon;
        button.setAttribute('aria-label',label);
        button.onclick = () => $(id).click();
        actions.append(button);
        return button;
      });
      info.append(title,artist,actions);
      main.append(cover,info);
      doc.body.append(main);
      controls = {cover,title,artist,play:buttons[1]};
      mini.addEventListener('pagehide', () => { mini=null; controls=null; launch.setAttribute('aria-pressed','false'); },{once:true});
      launch.setAttribute('aria-pressed','true');
      refresh();
    } catch { if (mini && !mini.closed) mini.close(); showFallback(); }
    finally { launch.disabled = false; }
  };
})();
