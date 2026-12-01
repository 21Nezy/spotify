require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const Database = require('better-sqlite3');
const mm = require('music-metadata');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const publicMode = process.env.SPICIFY_PUBLIC === '1' && process.env.SPICIFY_DESKTOP !== '1';
const HOST = publicMode ? (process.env.SPICIFY_PUBLIC_HOST || '0.0.0.0') : '127.0.0.1';
const DATA_DIR = path.resolve(publicMode ? (process.env.SPICIFY_PUBLIC_DATA || './public-data') : (process.env.DATA_DIR || './data'));
const MUSIC_DIR = path.resolve(publicMode ? (process.env.SPICIFY_PUBLIC_MUSIC || './public-music') : (process.env.MUSIC_DIR || '../music'));
const WEB_DIR = path.resolve(__dirname, '../../dist');
const AUDIO_EXT = new Set(['.mp3','.m4a','.mp4','.aac','.wav','.ogg','.oga','.opus','.flac','.aiff','.aif','.wma']);

for (const dir of [DATA_DIR, MUSIC_DIR, path.join(DATA_DIR, 'artwork')]) fs.mkdirSync(dir, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'library.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS tracks (
 id TEXT PRIMARY KEY, file_path TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
 artist TEXT NOT NULL, album TEXT NOT NULL DEFAULT '', duration REAL NOT NULL DEFAULT 0,
 mime TEXT NOT NULL DEFAULT 'audio/mpeg', mtime INTEGER NOT NULL, size INTEGER NOT NULL,
 artwork TEXT, added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS playlists (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS playlist_tracks (
 playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
 track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
 position INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (playlist_id, track_id)
);
CREATE TABLE IF NOT EXISTS favorites (track_id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS history (
 id INTEGER PRIMARY KEY AUTOINCREMENT, track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
 played_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);
db.exec(`
 CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE);
 INSERT OR IGNORE INTO profiles VALUES('principal','Principal');
 CREATE TABLE IF NOT EXISTS profile_favorites (
  profile_id TEXT NOT NULL REFERENCES profiles(id), track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  PRIMARY KEY(profile_id,track_id)
 );
`);
db.transaction(() => {
 if (!db.pragma('table_info(playlists)').some(column=>column.name==='cover')) db.exec('ALTER TABLE playlists ADD COLUMN cover TEXT');
 for (const table of ['playlists','history']) {
  if (!db.pragma('table_info(' + table + ')').some(column=>column.name==='profile_id')) {
   db.exec("ALTER TABLE " + table + " ADD COLUMN profile_id TEXT NOT NULL DEFAULT 'principal'");
  }
 }
 db.exec(`
  CREATE TABLE IF NOT EXISTS profile_migrations (name TEXT PRIMARY KEY);
  INSERT OR IGNORE INTO profile_favorites
    SELECT 'principal',track_id FROM favorites WHERE NOT EXISTS(SELECT 1 FROM profile_migrations WHERE name='favorites');
  INSERT OR IGNORE INTO profile_migrations VALUES('favorites');
  CREATE INDEX IF NOT EXISTS history_profile ON history(profile_id,id);
 `);
})();
const migrationMarker = path.join(DATA_DIR, 'original-library.json');
if (fs.existsSync(migrationMarker)) {
 const original = JSON.parse(fs.readFileSync(migrationMarker, 'utf8'));
 const tracks = db.prepare('SELECT id,file_path,artwork FROM tracks').all();
 const update = db.prepare('UPDATE tracks SET file_path=?, artwork=? WHERE id=?');
 const migrate = db.transaction(() => {
  for (const track of tracks) {
   const relative = path.relative(original.music, track.file_path);
   if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue;
   const file = path.join(MUSIC_DIR, relative);
   if (!fs.existsSync(file)) continue;
   const artwork = track.artwork ? path.join(DATA_DIR,'artwork',path.basename(track.artwork)) : null;
   update.run(file, artwork, track.id);
  }
 });
 migrate();
 fs.unlinkSync(migrationMarker);
}

function publicTrack(row) {
 return { id: row.id, title: row.title, artist: row.artist, album: row.album,
   duration: row.duration, size: row.size, addedAt: row.added_at, filename: path.basename(row.file_path), local: false, url: `/api/tracks/${encodeURIComponent(row.id)}/stream`,
   artwork: row.artwork ? `/api/tracks/${encodeURIComponent(row.id)}/artwork` : null };
}
function trackId(filePath) { return crypto.createHash('sha256').update(filePath).digest('hex').slice(0, 24); }
function mimeFor(file) {
 return ({'.mp3':'audio/mpeg','.m4a':'audio/mp4','.mp4':'audio/mp4','.aac':'audio/aac','.wav':'audio/wav','.ogg':'audio/ogg','.oga':'audio/ogg','.opus':'audio/ogg','.flac':'audio/flac','.aiff':'audio/aiff','.aif':'audio/aiff','.wma':'audio/x-ms-wma'})[path.extname(file).toLowerCase()] || 'application/octet-stream';
}
let scanInProgress;
function scanLibrary() {
 if (!scanInProgress) scanInProgress = indexLibrary().finally(() => { scanInProgress = null; });
 return scanInProgress;
}
async function indexLibrary() {
 const found = [];
 let complete = true;
 async function walk(dir) {
  let entries; try { entries = await fs.promises.readdir(dir, {withFileTypes:true}); } catch (e) { complete = false; console.error('Lecture du dossier impossible:', dir, e.message); return; }
  for (const entry of entries) {
   const full = path.join(dir, entry.name);
   if (entry.isSymbolicLink()) continue;
   if (entry.isDirectory()) await walk(full);
   else if (entry.isFile() && AUDIO_EXT.has(path.extname(entry.name).toLowerCase())) found.push(full);
  }
 }
 await walk(MUSIC_DIR);
 const upsert = db.prepare(`INSERT INTO tracks(id,file_path,title,artist,album,duration,mime,mtime,size,artwork)
 VALUES(@id,@file_path,@title,@artist,@album,@duration,@mime,@mtime,@size,@artwork)
 ON CONFLICT(file_path) DO UPDATE SET title=excluded.title,artist=excluded.artist,album=excluded.album,duration=excluded.duration,mime=excluded.mime,mtime=excluded.mtime,size=excluded.size,artwork=COALESCE(excluded.artwork,tracks.artwork)`);
 for (const file of found) {
  try {
   const stat = await fs.promises.stat(file); const id = trackId(file);
   const old = db.prepare('SELECT mtime,size,artwork FROM tracks WHERE file_path=?').get(file);
   let title = path.basename(file, path.extname(file)), artist = 'Artiste inconnu', album = '', duration = 0, artwork = old?.artwork || null;
   if (!old || old.mtime !== Math.trunc(stat.mtimeMs) || old.size !== stat.size) {
    try {
     const meta = await mm.parseFile(file, {duration:true, skipCovers:false});
     title = meta.common.title || title; artist = meta.common.artist || meta.common.albumartist || artist;
     album = meta.common.album || ''; duration = meta.format.duration || 0;
     const pic = meta.common.picture?.[0];
     if (pic?.data?.length && pic.data.length < 12 * 1024 * 1024) {
      const ext = (pic.format || 'image/jpeg').includes('png') ? '.png' : '.jpg';
      const target = path.join(DATA_DIR,'artwork',id+ext); await fs.promises.writeFile(target,pic.data); artwork = target;
     }
    } catch (e) { console.warn('Métadonnées ignorées pour', path.basename(file), e.message); }
   } else {
    const prior = db.prepare('SELECT title,artist,album,duration FROM tracks WHERE file_path=?').get(file);
    if (prior) ({title,artist,album,duration} = prior);
   }
   upsert.run({id,file_path:file,title,artist,album,duration,mime:mimeFor(file),mtime:Math.trunc(stat.mtimeMs),size:stat.size,artwork});
  } catch (e) { console.warn('Fichier ignoré:', file, e.message); }
 }
 // Keep playlist and history references if a file is moved or temporarily missing.
 if (!complete) console.warn('Analyse partielle : les entrées déjà indexées sont conservées.');
 console.log(`Bibliothèque analysée : ${found.length} fichier(s) audio.`);
}

function sendPrivateFile(res, filename, directory, headers) {
 let file, root;
 try { file = fs.realpathSync(filename); root = fs.realpathSync(directory); }
 catch { return res.sendStatus(404); }
 const relative = path.relative(root, file);
 if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return res.sendStatus(403);
 return res.sendFile(file, {headers}, error => {
  if (error && !res.headersSent) res.sendStatus(error.statusCode || 404);
 });
}

app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: { directives: { upgradeInsecureRequests:null, defaultSrc:["'self'"], scriptSrc:["'self'"], styleSrc:["'self'","'unsafe-inline'"], imgSrc:["'self'","data:","blob:"], mediaSrc:["'self'","blob:"], connectSrc:["'self'"], objectSrc:["'none'"], baseUri:["'self'"], frameAncestors:["'none'"] } }, crossOriginResourcePolicy:{policy:'same-origin'} }));
app.use('/api', (req,res,next) => {
 res.set('Cache-Control', 'no-store');
 if (publicMode) {
  const readable = ['/health','/tracks','/lyrics/search'].includes(req.path) ||
   /^\/tracks\/[^/]+\/(stream|lyrics|artwork)$/.test(req.path);
  if (!readable || !['GET','HEAD'].includes(req.method)) return res.sendStatus(403);
  return next();
 }
 const port = req.socket.localPort;
 const hosts = ['127.0.0.1:' + port, 'localhost:' + port];
 const origin = req.get('origin');
 if (!hosts.includes(req.get('host')) || (origin && !hosts.some(host=>origin==='http://' + host))) return res.sendStatus(403);
 if (!['GET','HEAD'].includes(req.method) && req.get('x-spicify-local') !== '1') return res.sendStatus(403);
 next();
});
app.use(express.json({limit:'64kb'}));
app.get('/api/profiles',(req,res)=>res.json(db.prepare("SELECT id,name FROM profiles ORDER BY id='principal' DESC,name COLLATE NOCASE").all()));
app.post('/api/profiles',(req,res)=>{
 const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
 if (!name || name.length > 40) return res.status(400).json({error:'Choisis un nom de 1 à 40 caractères.'});
 const id=crypto.randomUUID();
 const result=db.prepare('INSERT OR IGNORE INTO profiles(id,name) VALUES(?,?)').run(id,name);
 if (!result.changes) return res.status(409).json({error:'Ce nom est déjà utilisé.'});
 res.status(201).json({id,name});
});
app.use('/api',(req,res,next)=>{
 if (publicMode) return next();
 const id=req.get('x-spicify-profile') || 'principal';
 if (!db.prepare('SELECT 1 FROM profiles WHERE id=?').get(id)) return res.status(404).json({error:'Profil introuvable.'});
 req.profileId=id;
 next();
});
app.get('/api/library/duplicates', async (req,res,next) => {
 try {
  const candidates = db.prepare('SELECT id,file_path FROM tracks WHERE size IN (SELECT size FROM tracks GROUP BY size HAVING count(*) > 1)').all();
  const groups = new Map();
  const root = await fs.promises.realpath(MUSIC_DIR);
  for (const track of candidates) {
   try {
    const filename = await fs.promises.realpath(track.file_path);
    const relative = path.relative(root,filename);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue;
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(filename)) hash.update(chunk);
    const digest = hash.digest('hex');
    if (!groups.has(digest)) groups.set(digest,[]);
    groups.get(digest).push(track.id);
   } catch (error) {
    if (!['ENOENT','EACCES','EPERM'].includes(error.code)) throw error;
   }
  }
  res.json([...groups.values()].filter(group => group.length > 1));
 } catch (error) { next(error); }
});

app.get('/api/tracks', (req,res)=>{
 const rows=db.prepare('SELECT * FROM tracks ORDER BY artist COLLATE NOCASE, album COLLATE NOCASE, title COLLATE NOCASE').all();
 res.json(rows.map(publicTrack));
});
app.post('/api/library/scan',async(req,res,next)=>{try{await scanLibrary();res.json({ok:true,count:db.prepare('SELECT count(*) n FROM tracks').get().n});}catch(error){next(error);}});
app.patch('/api/tracks/:id', (req,res) => {
 const {title,artist,album} = req.body || {};
 if (![title,artist,album].every(value => typeof value === 'string' && value.length <= 200) || !title.trim()) return res.status(400).json({error:'Titre requis et 200 caractères maximum par champ.'});
 const result = db.prepare('UPDATE tracks SET title=?,artist=?,album=? WHERE id=?').run(title.trim(),artist.trim(),album.trim(),req.params.id);
 if (!result.changes) return res.sendStatus(404);
 res.json({ok:true});
});
app.get('/api/tracks/:id/stream',(req,res)=>{
 const row=db.prepare('SELECT file_path,mime FROM tracks WHERE id=?').get(req.params.id);
 if(!row) return res.sendStatus(404);
 res.type(row.mime);
 return sendPrivateFile(res,row.file_path,MUSIC_DIR,{'Cache-Control':'private, no-store'});
});
app.get('/api/lyrics/search',async (req,res)=>{
 const {track_name:title,artist_name:artist} = req.query;
 if (![title,artist].every(value=>typeof value === 'string' && value.trim() && value.length <= 250)) {
  return res.status(400).json({error:'Titre et artiste requis.'});
 }
 const url = new URL('https://lrclib.net/api/search');
 url.search = new URLSearchParams({track_name:title,artist_name:artist});
 try {
  const response = await fetch(url,{
   signal:AbortSignal.timeout(7000),
   headers:{'User-Agent':'Spicify V5.35'},
   redirect:'error',
  });
  if (!response.ok) return res.sendStatus(response.status === 429 ? 429 : 502);
  const items = await response.json();
  if (!Array.isArray(items)) return res.sendStatus(502);
  res.set('Cache-Control','private, no-store');
  res.json(items.filter(item=>item && typeof item.syncedLyrics === 'string').slice(0,20)
   .map(({trackName,artistName,albumName,duration,syncedLyrics})=>({trackName,artistName,albumName,duration,syncedLyrics})));
 } catch {
  res.sendStatus(502);
 }
});
app.get('/api/tracks/:id/lyrics',async (req,res,next)=>{
 const row=db.prepare('SELECT file_path FROM tracks WHERE id=?').get(req.params.id);
 if (!row) return res.sendStatus(404);
 const insideLibrary = (root,file) => {
  const relative = path.relative(root,file);
  return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
 };
 try {
  const root = await fs.promises.realpath(MUSIC_DIR);
  const file = await fs.promises.realpath(row.file_path);
  if (!insideLibrary(root,file)) return res.sendStatus(403);
  const sidecar = row.file_path.slice(0,-path.extname(row.file_path).length) + '.lrc';
  try {
   const lyrics = await fs.promises.realpath(sidecar);
   if (!insideLibrary(root,lyrics)) return res.sendStatus(403);
   const info = await fs.promises.stat(lyrics);
   if (!info.isFile() || info.size > 256 * 1024) return res.status(422).json({error:'Fichier de paroles invalide ou trop volumineux.'});
   return res.json({lrc:await fs.promises.readFile(lyrics,'utf8')});
  } catch (error) {
   if (error.code !== 'ENOENT') throw error;
  }
  const {common} = await mm.parseFile(file,{skipCovers:true});
  for (const tag of common.lyrics || []) {
   if (tag.timeStampFormat === 2 && tag.syncText?.length) {
    return res.json({lines:tag.syncText.slice(0,2000).map(line=>({time:line.timestamp / 1000,text:line.text}))});
   }
   if (typeof tag.text === 'string' && /\[\d+:\d{2}/.test(tag.text)) return res.json({lrc:tag.text.slice(0,256 * 1024)});
  }
  res.sendStatus(404);
 } catch (error) {
  if (error.code === 'ENOENT') return res.sendStatus(404);
  next(error);
 }
});
app.get('/api/tracks/:id/artwork',(req,res)=>{
 const row=db.prepare('SELECT artwork FROM tracks WHERE id=?').get(req.params.id);
 if(!row?.artwork) return res.sendStatus(404);
 return sendPrivateFile(res,row.artwork,path.join(DATA_DIR,'artwork'),{'Cache-Control':'private, no-store'});
});
app.get('/api/favorites',(req,res)=>res.json(db.prepare('SELECT track_id FROM profile_favorites WHERE profile_id=?').all(req.profileId).map(r=>r.track_id)));
app.put('/api/favorites/:id',(req,res)=>{
 if(!db.prepare('SELECT 1 FROM tracks WHERE id=?').get(req.params.id)) return res.sendStatus(404);
 if(req.body?.liked===true) db.prepare('INSERT OR IGNORE INTO profile_favorites(profile_id,track_id) VALUES(?,?)').run(req.profileId,req.params.id);
 else db.prepare('DELETE FROM profile_favorites WHERE profile_id=? AND track_id=?').run(req.profileId,req.params.id);
 res.json({ok:true});
});
app.get('/api/playlists',(req,res)=>{
 const lists=db.prepare('SELECT id,name,created_at,cover FROM playlists WHERE profile_id=? ORDER BY created_at').all(req.profileId);
 res.json(lists.map(p=>({...p,ids:db.prepare('SELECT track_id FROM playlist_tracks WHERE playlist_id=? ORDER BY position').all(p.id).map(x=>x.track_id)})));
});
app.post('/api/playlists',(req,res)=>{
 const name=String(req.body?.name||'').trim().slice(0,80); if(!name) return res.status(400).json({error:'Nom requis.'});
 const requested=req.body?.ids ?? [];
 if (!Array.isArray(requested) || requested.length > 500 || requested.some(id=>typeof id !== 'string')) return res.status(400).json({error:'Liste de morceaux invalide.'});
 const id=crypto.randomUUID();
 const exists=db.prepare('SELECT 1 FROM tracks WHERE id=?');
 const add=db.prepare('INSERT INTO playlist_tracks(playlist_id,track_id,position) VALUES(?,?,?)');
 const create=db.transaction(()=>{
  const ids=[...new Set(requested)].filter(trackId=>exists.get(trackId));
  if(requested.length && !ids.length) return null;
  db.prepare('INSERT INTO playlists(id,name,profile_id) VALUES(?,?,?)').run(id,name,req.profileId);
  ids.forEach((trackId,index)=>add.run(id,trackId,index));
  return ids;
 });
 const ids=create();
 if (!ids) return res.status(400).json({error:'Aucun morceau trouvé dans la bibliothèque.'});
 res.status(201).json({id,name,ids});
});
app.put('/api/playlists/:id',(req,res)=>{
 const p=db.prepare('SELECT id FROM playlists WHERE id=? AND profile_id=?').get(req.params.id,req.profileId); if(!p) return res.sendStatus(404);
 const name=String(req.body?.name||'').trim().slice(0,80); if(!name) return res.status(400).json({error:'Nom requis.'});
 const ids=Array.isArray(req.body?.ids)?req.body.ids.filter(x=>typeof x==='string').slice(0,500):[];
 const tx=db.transaction(()=>{db.prepare('UPDATE playlists SET name=? WHERE id=?').run(name,p.id);db.prepare('DELETE FROM playlist_tracks WHERE playlist_id=?').run(p.id);const ins=db.prepare('INSERT OR IGNORE INTO playlist_tracks(playlist_id,track_id,position) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM tracks WHERE id=?)');ids.forEach((id,i)=>ins.run(p.id,id,i,id));});tx();res.json({ok:true});
});
app.delete('/api/playlists/:id',(req,res)=>{db.prepare('DELETE FROM playlists WHERE id=? AND profile_id=?').run(req.params.id,req.profileId);res.json({ok:true});});
app.put('/api/playlists/:id/cover',(req,res)=>{
 const cover=req.body?.cover;
 if (cover !== null && (typeof cover !== 'string' || cover.length > 56000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(cover))) {
  return res.status(400).json({error:'Pochette JPEG invalide.'});
 }
 const result=db.prepare('UPDATE playlists SET cover=? WHERE id=? AND profile_id=?').run(cover,req.params.id,req.profileId);
 if (!result.changes) return res.sendStatus(404);
 res.json({ok:true});
});
app.get('/api/history',(req,res)=>res.json(db.prepare('SELECT track_id,played_at FROM history WHERE profile_id=? ORDER BY id DESC LIMIT 200').all(req.profileId)));
app.post('/api/history/:id',(req,res)=>{if(!db.prepare('SELECT 1 FROM tracks WHERE id=?').get(req.params.id))return res.sendStatus(404);db.prepare('INSERT INTO history(track_id,profile_id) VALUES(?,?)').run(req.params.id,req.profileId);db.prepare('DELETE FROM history WHERE profile_id=? AND id NOT IN (SELECT id FROM history WHERE profile_id=? ORDER BY id DESC LIMIT 200)').run(req.profileId,req.profileId);res.json({ok:true});});
app.delete('/api/history',(req,res)=>{db.prepare('DELETE FROM history WHERE profile_id=?').run(req.profileId);res.json({ok:true});});
app.get('/api/health',(req,res)=>res.json({ok:true,publicCatalogue:publicMode}));
app.post('/api/backup', async (req,res,next) => {
 try {
  const folder = path.join(DATA_DIR,'backups');
  fs.mkdirSync(folder,{recursive:true});
  const name = 'spicify-' + new Date().toISOString().replace(/[:.]/g,'-') + '.sqlite';
  await db.backup(path.join(folder,name));
  res.json({name});
 } catch (error) { next(error); }
});
app.use('/api', (req,res) => res.status(404).json({error:'Action inconnue.'}));
app.use((error,req,res,next) => {
 if (res.headersSent) return next(error);
 const status = error.status >= 400 && error.status < 500 ? error.status : 500;
 if (status === 500) console.error(error);
 res.status(status).json({error:status === 500 ? 'Erreur du serveur local.' : 'Requête invalide.'});
});

app.use(express.static(WEB_DIR,{index:'index.html',etag:true,maxAge:'1h',setHeaders(res,file){
 const extension = path.extname(file);
 if (extension === '.html') res.setHeader('Cache-Control','no-store');
 else if (['.js','.css','.webmanifest'].includes(extension)) res.setHeader('Cache-Control','no-cache');
}}));
app.get('*',(req,res)=>res.sendFile(path.join(WEB_DIR,'index.html'),{headers:{'Cache-Control':'no-store'}}));
const server = app.listen(PORT,HOST,()=>{
 const address = `http://${HOST}:${server.address().port}`;
 console.log(`Spicify disponible sur ${address}`);
 if (process.platform === 'win32' && process.env.SPICIFY_OPEN_BROWSER === '1') {
  execFile('explorer.exe', [address], error => {
   if (error) console.log(`Ouvre ${address} dans ton navigateur.`);
  });
 }
 const scan = () => scanLibrary().catch(error => console.error('Analyse impossible :',error.message));
 scan();
 if (process.env.AUTO_SCAN !== 'false') setInterval(scan, 60_000).unref();
});
if (process.env.SPICIFY_DESKTOP === '1') {
 process.stdin.resume();
 process.stdin.once('end', () => server.close(() => process.exit(0)));
}
server.on('error', error => {
 if (error.code === 'EADDRINUSE') {
  console.error(`Le port ${PORT} est déjà utilisé. Si Spicify est déjà ouvert, utilise http://${HOST}:${PORT}.`);
  console.error('Sinon, ferme l’ancien serveur ou lance Aide\\DEMARRER-3001.bat pour utiliser le port 3001.');
 } else {
  console.error('Impossible de démarrer Spicify :', error.message);
 }
 db.close();
 process.exitCode = 1;
});
