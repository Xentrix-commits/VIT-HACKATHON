const express = require('express');
const Database = require('better-sqlite3');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'petitions.db');
const STATUSES = ['Not Started', 'In Progress', 'Successfully Completed'];
const db = new Database(DB_FILE);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
app.use(express.json({ limit: '15mb' }));

// Basic API key protection for write endpoints. Set ADMIN_API_KEY before deployment.
function requireAdmin(req, res, next) {
  const key = process.env.ADMIN_API_KEY;
  if (!key) return next(); // local development only; configure a key for deployment
  const supplied = req.get('x-admin-key') || '';
  const a = Buffer.from(supplied), b = Buffer.from(key);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Officer/API authentication required.' });
  next();
}

db.exec(`
CREATE TABLE IF NOT EXISTS petitions (
 id TEXT PRIMARY KEY, data TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Not Started',
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS status_history (
 id INTEGER PRIMARY KEY AUTOINCREMENT, petition_id TEXT NOT NULL,
 old_status TEXT, new_status TEXT NOT NULL, changed_by TEXT NOT NULL,
 note TEXT, changed_at TEXT NOT NULL DEFAULT (datetime('now')),
 FOREIGN KEY (petition_id) REFERENCES petitions(id)
);
`);
const getOne = db.prepare('SELECT * FROM petitions WHERE id = ?');
const listAll = db.prepare('SELECT * FROM petitions ORDER BY updated_at DESC, id');
const put = db.prepare(`INSERT INTO petitions(id,data,status) VALUES(@id,@data,@status)
 ON CONFLICT(id) DO UPDATE SET data=excluded.data`);
const setStatus = db.prepare("UPDATE petitions SET status=?, updated_at=datetime('now') WHERE id=?");
const historyInsert = db.prepare('INSERT INTO status_history(petition_id,old_status,new_status,changed_by,note) VALUES(?,?,?,?,?)');
function publicRow(row) { return row && { ...JSON.parse(row.data), 'Petition ID': row.id, Status: row.status, updatedAt: row.updated_at }; }
function validPetition(p) { return p && typeof p === 'object' && String(p['Petition ID'] || p.id || '').trim(); }

app.get('/api/health', (_req,res) => res.json({ ok:true, service:'Tamil Nadu Petition API' }));
app.get('/api/petitions', (req,res) => {
 let rows=listAll().map(publicRow);
 const {status,district,department,q}=req.query;
 if(status && !STATUSES.includes(status)) return res.status(400).json({error:'Invalid status filter.'});
 if(status) rows=rows.filter(p=>p.Status===status);
 if(district) rows=rows.filter(p=>String(p.District||'').toLowerCase()===String(district).toLowerCase());
 if(department) rows=rows.filter(p=>String(p.Department||'').toLowerCase()===String(department).toLowerCase());
 if(q) rows=rows.filter(p=>JSON.stringify(p).toLowerCase().includes(String(q).toLowerCase()));
 res.json({count:rows.length,petitions:rows});
});
app.post('/api/petitions/bulk', requireAdmin, (req,res) => {
 const items=req.body?.petitions;
 if(!Array.isArray(items)) return res.status(400).json({error:'Body must contain a petitions array.'});
 if(items.length>10000 || items.some(p=>!validPetition(p))) return res.status(400).json({error:'Invalid petition list or missing Petition ID.'});
 const tx=db.transaction(records=>{for(const p of records){const id=String(p['Petition ID']||p.id).trim();const status=STATUSES.includes(p.Status)?p.Status:'Not Started';const data={...p};delete data.Status;delete data.updatedAt;put.run({id,data:JSON.stringify(data),status});}});
 try{tx(items);res.json({imported:items.length});}catch(e){res.status(400).json({error:e.message});}
});
app.post('/api/petitions', requireAdmin, (req,res) => {
 const p=req.body||{};if(!validPetition(p))return res.status(400).json({error:'Petition ID is required.'});
 const id=String(p['Petition ID']||p.id).trim();const status=STATUSES.includes(p.Status)?p.Status:'Not Started';const data={...p};delete data.Status;
 try{put.run({id,data:JSON.stringify(data),status});res.status(201).json({petition:publicRow(getOne.get(id))});}catch(e){res.status(500).json({error:'Could not save petition.'});}
});
app.patch('/api/petitions/:id/status', requireAdmin, (req,res) => {
 const id=String(req.params.id);const {status,changedBy='unspecified',note=null}=req.body||{};
 if(!STATUSES.includes(status))return res.status(400).json({error:`Status must be one of: ${STATUSES.join(', ')}.`});
 const current=getOne.get(id);if(!current)return res.status(404).json({error:'Petition not found.'});
 const tx=db.transaction(()=>{setStatus.run(status,id);if(current.status!==status)historyInsert.run(id,current.status,status,String(changedBy).slice(0,120),note?String(note).slice(0,1000):null);});
 tx();res.json({petition:publicRow(getOne.get(id)),changed:current.status!==status});
});
app.get('/api/petitions/:id/history', (req,res)=>{
 if(!getOne.get(String(req.params.id)))return res.status(404).json({error:'Petition not found.'});
 const history=db.prepare('SELECT old_status AS oldStatus,new_status AS newStatus,changed_by AS changedBy,note,changed_at AS changedAt FROM status_history WHERE petition_id=? ORDER BY id DESC').all(String(req.params.id));
 res.json({petitionId:String(req.params.id),history});
});
app.use(express.static(path.join(__dirname,'public')));
app.get('*',(_req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(PORT,()=>console.log(`Tamil Nadu Petition Dashboard: http://localhost:${PORT}`));
