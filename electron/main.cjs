const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const https = require('node:https');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const initSqlJs = require('sql.js');
const { createClient } = require('@supabase/supabase-js');
const { autoUpdater } = require('electron-updater');
const electronLog = require('electron-log');
const runtimeEnvPath = app.isPackaged
  ? path.join(process.resourcesPath, 'store.env')
  : path.join(__dirname, '../.env');
require('dotenv').config({ path: runtimeEnvPath });

// ── Auto-updater logging ──────────────────────────────────────────────────────
autoUpdater.logger = electronLog;
autoUpdater.logger.transports.file.level = 'info';
autoUpdater.autoDownload = true;
autoUpdater.autoInstallOnAppQuit = true;

let db, dbFile, activeUser = null, mainWindow = null, cloudClient = null, cloudUserId = null, cloudConnected = false, cloudError = '', cloudSyncTimer = null, cloudSyncRunning = false, networkOnline = null, networkCheckRunning = false;
const ticketWindows = new Set();
function hashPassword(password) { const salt=crypto.randomBytes(16).toString('hex'); return `${salt}:${crypto.scryptSync(password,salt,64).toString('hex')}`; }
function verifyPassword(password,stored) { const [salt,hash]=String(stored).split(':'); if(!salt||!hash)return stored===password; const actual=crypto.scryptSync(password,salt,64); return actual.length===Buffer.from(hash,'hex').length&&crypto.timingSafeEqual(actual,Buffer.from(hash,'hex')); }
function makeDb(SQL, bytes) {
  const raw = new SQL.Database(bytes);
  return {
    raw,
    exec: sql => raw.exec(sql),
    pragma: sql => raw.run(`PRAGMA ${sql}`),
    prepare(sql) { return {
      all(...params) { const st=raw.prepare(sql); try { st.bind(params); const out=[]; while(st.step()) out.push(st.getAsObject()); return out; } finally { st.free(); } },
      get(...params) { const st=raw.prepare(sql); try { st.bind(params); return st.step()?st.getAsObject():undefined; } finally { st.free(); } },
      run(...params) { raw.run(sql,params); const changes=raw.getRowsModified(); const row=raw.exec('SELECT last_insert_rowid() AS id'); return {lastInsertRowid:row[0]?.values[0][0]||0,changes}; }
    }; },
    transaction(fn) { return (...args) => { raw.run('BEGIN'); try { const r=fn(...args); raw.run('COMMIT'); return r; } catch(e) { raw.run('ROLLBACK'); throw e; } }; },
    persist() { fs.writeFileSync(dbFile, Buffer.from(raw.export())); },
    close() { raw.close(); }
  };
}
async function initDb() {
  const SQL = await initSqlJs({locateFile: file => path.join(__dirname,'../node_modules/sql.js/dist',file)});
  fs.mkdirSync(app.getPath('userData'),{recursive:true});
  dbFile = path.join(app.getPath('userData'), 'atelier-pos.sqlite');
  db = makeDb(SQL, fs.existsSync(dbFile)?new Uint8Array(fs.readFileSync(dbFile)):undefined);
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY, cloud_id TEXT UNIQUE, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, name TEXT NOT NULL, sku TEXT UNIQUE, barcode TEXT UNIQUE, barcode_format TEXT DEFAULT 'CODE128', category TEXT DEFAULT 'General', cost REAL DEFAULT 0, price REAL NOT NULL, stock INTEGER DEFAULT 0, min_stock INTEGER DEFAULT 0, brand TEXT DEFAULT '', description TEXT DEFAULT '', image TEXT DEFAULT '', variants TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE IF NOT EXISTS sales(id INTEGER PRIMARY KEY, receipt TEXT UNIQUE, created_at TEXT DEFAULT CURRENT_TIMESTAMP, subtotal REAL, discount REAL, tax REAL, total REAL, payment TEXT, received REAL, change_due REAL, status TEXT DEFAULT 'completed');
  CREATE TABLE IF NOT EXISTS sale_items(id INTEGER PRIMARY KEY, sale_id INTEGER REFERENCES sales(id), product_id INTEGER, name TEXT, qty INTEGER, price REAL, cost REAL);
  CREATE TABLE IF NOT EXISTS movements(id INTEGER PRIMARY KEY, product_id INTEGER, name TEXT, delta INTEGER, reason TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE, password TEXT, role TEXT);
  CREATE TABLE IF NOT EXISTS actions(id INTEGER PRIMARY KEY, username TEXT, action TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE IF NOT EXISTS label_prints(id INTEGER PRIMARY KEY, product_id INTEGER, product_name TEXT NOT NULL, barcode TEXT NOT NULL, barcode_format TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  INSERT OR IGNORE INTO settings VALUES ('store','CABALLERO'),('address',''),('phone',''),('tax','0'),('currency','DA'),('theme','light'),('receipt_width','80');
  `);
  db.exec("CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, image TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)");
  db.exec("INSERT OR IGNORE INTO categories(name) SELECT DISTINCT TRIM(category) FROM products WHERE TRIM(COALESCE(category,''))<>''");
  const categoryColumns=db.prepare('PRAGMA table_info(categories)').all().map(c=>c.name);
  if(!categoryColumns.includes('image'))db.exec('ALTER TABLE categories ADD COLUMN image TEXT');
  if(!categoryColumns.includes('cloud_id'))db.exec('ALTER TABLE categories ADD COLUMN cloud_id TEXT');
  if(!categoryColumns.includes('updated_at')){db.exec('ALTER TABLE categories ADD COLUMN updated_at TEXT');db.exec("UPDATE categories SET updated_at=CURRENT_TIMESTAMP WHERE updated_at IS NULL");}
  const productColumns=db.prepare('PRAGMA table_info(products)').all().map(c=>c.name);
  if(!productColumns.includes('cloud_id'))db.exec('ALTER TABLE products ADD COLUMN cloud_id TEXT');
  if(!productColumns.includes('barcode_format'))db.exec("ALTER TABLE products ADD COLUMN barcode_format TEXT DEFAULT 'CODE128'");
  if(!productColumns.includes('updated_at')){db.exec('ALTER TABLE products ADD COLUMN updated_at TEXT');db.exec("UPDATE products SET updated_at=CURRENT_TIMESTAMP WHERE updated_at IS NULL");}
  const saleColumns=db.prepare('PRAGMA table_info(sales)').all().map(c=>c.name);
  if(!saleColumns.includes('cloud_id'))db.exec('ALTER TABLE sales ADD COLUMN cloud_id TEXT');
  if(!saleColumns.includes('updated_at')){db.exec('ALTER TABLE sales ADD COLUMN updated_at TEXT');db.exec("UPDATE sales SET updated_at=CURRENT_TIMESTAMP WHERE updated_at IS NULL");}
  for(const tbl of ['movements','actions','label_prints']){
    const cols=db.prepare(`PRAGMA table_info(${tbl})`).all().map(c=>c.name);
    if(!cols.includes('cloud_id'))db.exec(`ALTER TABLE ${tbl} ADD COLUMN cloud_id TEXT`);
  }
  db.exec('CREATE TABLE IF NOT EXISTS sync_queue(id INTEGER PRIMARY KEY, entity TEXT NOT NULL, record_id TEXT NOT NULL, operation TEXT NOT NULL, payload TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(entity,record_id))');
  for(const p of db.prepare('SELECT id FROM products WHERE cloud_id IS NULL').all()){db.prepare('UPDATE products SET cloud_id=? WHERE id=?').run(crypto.randomUUID(),p.id);queueProduct(p.id);}
  for(const c of db.prepare('SELECT id FROM categories WHERE cloud_id IS NULL').all()){db.prepare('UPDATE categories SET cloud_id=? WHERE id=?').run(crypto.randomUUID(),c.id);queueCategory(c.id);}
  for(const s of db.prepare('SELECT id FROM sales WHERE cloud_id IS NULL').all()){db.prepare('UPDATE sales SET cloud_id=? WHERE id=?').run(crypto.randomUUID(),s.id);queueSale(s.id);}
  for(const m of db.prepare('SELECT id FROM movements WHERE cloud_id IS NULL').all()){db.prepare('UPDATE movements SET cloud_id=? WHERE id=?').run(crypto.randomUUID(),m.id);queueMovement(m.id);}
  for(const a of db.prepare('SELECT id FROM actions WHERE cloud_id IS NULL').all()){db.prepare('UPDATE actions SET cloud_id=? WHERE id=?').run(crypto.randomUUID(),a.id);queueAction(a.id);}
  for(const l of db.prepare('SELECT id FROM label_prints WHERE cloud_id IS NULL').all()){db.prepare('UPDATE label_prints SET cloud_id=? WHERE id=?').run(crypto.randomUUID(),l.id);queueLabelPrint(l.id);}
  for(const p of db.prepare('SELECT id,barcode,barcode_format,variants FROM products').all()){
    const format=p.barcode_format||barcodeFormatFor(p.barcode);
    const code=p.barcode||generateUniqueBarcode('CODE128',p.id);
    const used=new Set(code?[code]:[]);
    const variants=readVariants(p.variants).map(v=>{const barcode=v.barcode||generateUniqueBarcode('CODE128',p.id,used);used.add(barcode);return {...v,barcode,barcode_format:v.barcode_format||barcodeFormatFor(barcode)};});
    if(code!==p.barcode||format!==p.barcode_format||JSON.stringify(variants)!==JSON.stringify(readVariants(p.variants))){db.prepare('UPDATE products SET barcode=?,barcode_format=?,variants=? WHERE id=?').run(code,format,JSON.stringify(variants),p.id);queueProduct(p.id);}
  }
  const saleItemColumns=db.prepare('PRAGMA table_info(sale_items)').all().map(c=>c.name);
  if(!saleItemColumns.includes('variant_id'))db.exec('ALTER TABLE sale_items ADD COLUMN variant_id TEXT');
  db.prepare('INSERT OR IGNORE INTO users(username,password,role) VALUES(?,?,?)').run('admin',hashPassword('admin123'),'Administrateur');
  for(const u of db.prepare('SELECT id,password FROM users').all()) if(!String(u.password).includes(':')) db.prepare('UPDATE users SET password=? WHERE id=?').run(hashPassword(u.password),u.id);
  db.prepare("UPDATE settings SET value='CABALLERO' WHERE key='store' AND value='Atelier POS'").run();
  const designVersion=db.prepare("SELECT value FROM settings WHERE key='ui_design_version'").get()?.value;
  if(designVersion!=='professional-light-v1'){db.prepare("UPDATE settings SET value='light' WHERE key='theme'").run();db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('ui_design_version','professional-light-v1')").run();}
  db.persist();
}
function setting(key) { return db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value; }
function log(action, user='admin') {
  const r=db.prepare('INSERT INTO actions(cloud_id,username,action) VALUES (?,?,?)').run(crypto.randomUUID(),user, action);
  queueAction(r.lastInsertRowid);
}
function readVariants(raw) { try { const value=Array.isArray(raw)?raw:JSON.parse(raw||'[]'); return Array.isArray(value)?value:[]; } catch { return []; } }
function normalizeBarcodeFormat(value){const format=String(value||'CODE128').toUpperCase().replace(/[- ]/g,'');return ['EAN13','EAN8','CODE128'].includes(format)?format:'CODE128';}
function barcodeFormatFor(code){const value=String(code||'');if(/^\d{13}$/.test(value))return 'EAN13';if(/^\d{8}$/.test(value))return 'EAN8';return 'CODE128';}
function eanCheckDigit(digits){let sum=0;for(let i=digits.length-1,weight=3;i>=0;i--,weight=weight===3?1:3)sum+=Number(digits[i])*weight;return String((10-sum%10)%10);}
function barcodeUsed(code,excludeProductId,reserved){if(!code)return false;if(reserved?.has(code))return true;for(const p of db.prepare('SELECT id,barcode,variants FROM products').all()){if(Number(p.id)===Number(excludeProductId))continue;if(p.barcode===code||readVariants(p.variants).some(v=>v.barcode===code))return true;}return false;}
function generateUniqueBarcode(format='CODE128',excludeProductId,reserved=new Set()){format=normalizeBarcodeFormat(format);for(let attempt=0;attempt<100;attempt++){let code;if(format==='EAN13'||format==='EAN8'){const length=format==='EAN13'?12:7;let body='';for(let i=0;i<length;i++)body+=crypto.randomInt(i===0?1:0,10);code=body+eanCheckDigit(body);}else code='POS'+crypto.randomBytes(6).toString('hex').toUpperCase();if(!barcodeUsed(code,excludeProductId,reserved))return code;}throw Error('Impossible de générer un code-barres unique.');}
function enqueueSync(entity, recordId, operation, payload) {
  db.prepare('INSERT INTO sync_queue(entity,record_id,operation,payload) VALUES(?,?,?,?) ON CONFLICT(entity,record_id) DO UPDATE SET operation=excluded.operation,payload=excluded.payload,created_at=CURRENT_TIMESTAMP').run(entity,String(recordId),operation,operation==='delete'?null:JSON.stringify(payload));
}
function queueProduct(productId, operation='upsert') {
  const product=db.prepare('SELECT * FROM products WHERE id=?').get(productId); if(!product)return;
  const payload={id:product.cloud_id,owner_id:cloudUserId||null,local_id:product.id,name:product.name,sku:product.sku,barcode:product.barcode,barcode_format:product.barcode_format||'CODE128',category:product.category,cost:product.cost,price:product.price,stock:product.stock,min_stock:product.min_stock,brand:product.brand,description:product.description,image:product.image||'',variants:readVariants(product.variants),updated_at:new Date().toISOString()};
  db.prepare('UPDATE products SET updated_at=? WHERE id=?').run(payload.updated_at,product.id);
  enqueueSync('pos_products',product.cloud_id,operation,payload);
}
function queueCategory(categoryId, operation='upsert') {
  const cat=db.prepare('SELECT * FROM categories WHERE id=?').get(categoryId); if(!cat)return;
  const now=new Date().toISOString();
  db.prepare('UPDATE categories SET updated_at=? WHERE id=?').run(now,cat.id);
  enqueueSync('pos_categories',cat.cloud_id,operation,{id:cat.cloud_id,owner_id:cloudUserId||null,local_id:cat.id,name:cat.name,image:cat.image||'',created_at:cat.created_at||now,updated_at:now});
}
function queueSale(saleId, operation='upsert') {
  const sale=db.prepare('SELECT * FROM sales WHERE id=?').get(saleId); if(!sale)return;
  const items=db.prepare('SELECT product_id,variant_id,name,qty,price,cost FROM sale_items WHERE sale_id=?').all(sale.id);
  const now=new Date().toISOString();
  db.prepare('UPDATE sales SET updated_at=? WHERE id=?').run(now,sale.id);
  enqueueSync('pos_sales',sale.cloud_id,operation,{id:sale.cloud_id,owner_id:cloudUserId||null,local_id:sale.id,receipt:sale.receipt,created_at:sale.created_at||now,subtotal:sale.subtotal,discount:sale.discount,tax:sale.tax,total:sale.total,payment:sale.payment,received:sale.received,change_due:sale.change_due,status:sale.status,items,updated_at:now});
}
function queueMovement(movementId) {
  const m=db.prepare('SELECT * FROM movements WHERE id=?').get(movementId); if(!m)return;
  enqueueSync('pos_movements',m.cloud_id,'upsert',{id:m.cloud_id,owner_id:cloudUserId||null,local_id:m.id,product_id:m.product_id,name:m.name,delta:m.delta,reason:m.reason,created_at:m.created_at||new Date().toISOString()});
}
function queueSetting(key, value) {
  enqueueSync('pos_settings',key,'upsert',{id:crypto.randomUUID(),owner_id:cloudUserId||null,key,value:String(value??''),updated_at:new Date().toISOString()});
}
function queueAction(actionId) {
  const a=db.prepare('SELECT * FROM actions WHERE id=?').get(actionId); if(!a)return;
  enqueueSync('pos_actions',a.cloud_id,'upsert',{id:a.cloud_id,owner_id:cloudUserId||null,local_id:a.id,username:a.username,action:a.action,created_at:a.created_at||new Date().toISOString()});
}
function queueLabelPrint(labelId) {
  const l=db.prepare('SELECT * FROM label_prints WHERE id=?').get(labelId); if(!l)return;
  let parsed={}; try{parsed=JSON.parse(l.payload||'{}');}catch{}
  enqueueSync('pos_label_prints',l.cloud_id,'upsert',{id:l.cloud_id,owner_id:cloudUserId||null,local_id:l.id,product_id:l.product_id,product_name:l.product_name,barcode:l.barcode,barcode_format:l.barcode_format,payload:parsed,created_at:l.created_at||new Date().toISOString()});
}
async function initCloud() {
  const url=process.env.SUPABASE_URL, key=process.env.SUPABASE_PUBLISHABLE_KEY;
  if(!url||!key){cloudError='Supabase non configuré.';return false;}
  const WebSocket=require('ws');
  if(!globalThis.WebSocket)globalThis.WebSocket=WebSocket;
  const authFile=path.join(app.getPath('userData'),'supabase-auth.json');
  const storage={getItem:async k=>{try{return JSON.parse(fs.readFileSync(authFile,'utf8'))[k]||null}catch{return null}},setItem:async(k,v)=>{let all={};try{all=JSON.parse(fs.readFileSync(authFile,'utf8'))}catch{}all[k]=v;fs.writeFileSync(authFile,JSON.stringify(all))},removeItem:async k=>{let all={};try{all=JSON.parse(fs.readFileSync(authFile,'utf8'))}catch{}delete all[k];fs.writeFileSync(authFile,JSON.stringify(all))}};
  cloudClient=createClient(url,key,{auth:{storage,autoRefreshToken:true,persistSession:true,detectSessionInUrl:false},realtime:{transport:WebSocket}});
  let {data,error}=await cloudClient.auth.getSession();
  if(error)throw error;
  if(!data.session){const signed=await cloudClient.auth.signInAnonymously();if(signed.error)throw signed.error;data={session:signed.data.session};}
  cloudUserId=data.session.user.id;cloudError='';await syncCloudProducts();return true;
}
function probeSupabaseAvailability() {
  if(!process.env.SUPABASE_URL)return Promise.resolve(null);
  let endpoint;
  try{endpoint=new URL('/auth/v1/health',process.env.SUPABASE_URL);}catch{return Promise.resolve(null);}
  if(endpoint.protocol!=='https:')return Promise.resolve(null);
  return new Promise(resolve=>{
    let settled=false;
    const finish=online=>{if(settled)return;settled=true;resolve(online);};
    const request=https.get(endpoint,{timeout:5000},response=>{response.resume();finish(true);});
    request.setTimeout(5000,()=>request.destroy(Error('Connexion Supabase expirée.')));
    request.on('error',()=>finish(false));
  });
}
function setNetworkStatus(online) {
  if(networkOnline===online)return;
  networkOnline=online;
  if(!online)cloudConnected=false;
  if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('pos:network-status',{online});
}
async function refreshNetworkStatus() {
  if(networkCheckRunning)return networkOnline;
  networkCheckRunning=true;
  try{
    const previous=networkOnline,online=await probeSupabaseAvailability();
    setNetworkStatus(online);
    if(previous===false&&online===true){cloudError='';scheduleCloudSync();}
    return online;
  }finally{networkCheckRunning=false;}
}
function isNetworkFailure(error) {
  return /ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|socket hang up|network error|failed to fetch|fetcherror/i.test(String(error?.message||error));
}
function handleCloudFailure(error) {
  cloudConnected=false;
  if(isNetworkFailure(error)){
    setNetworkStatus(false);
    cloudError='Supabase est inaccessible. Les modifications restent enregistrées sur cet appareil.';
    return;
  }
  cloudError=String(error?.message||error);
}
async function syncCloudProducts(onProgress) {
  if(!cloudClient||!cloudUserId)throw Error('Supabase non connecté. Vérifie la configuration et active les connexions anonymes dans Supabase Auth.');
  let pushed=0,pulled=0,phaseStartedAt=Date.now(),lastPhase='';
  const report=progress=>{
    if(progress.phase!==lastPhase){lastPhase=progress.phase;phaseStartedAt=Date.now();}
    onProgress?.({...progress,phaseStartedAt,timestamp:Date.now()});
  };
  const jobs=db.prepare('SELECT * FROM sync_queue ORDER BY id').all();
  report({phase:'upload',completed:0,total:jobs.length,pushed,pulled});
  for(const job of jobs){
    let response;
    if(job.operation==='delete'){
      response=await cloudClient.from(job.entity).delete().eq('id',job.record_id).eq('owner_id',cloudUserId);
    }else if(job.entity==='pos_settings'){
      const payload=JSON.parse(job.payload);payload.owner_id=cloudUserId;
      response=await cloudClient.from('pos_settings').upsert(payload,{onConflict:'owner_id,key'});
    }else{
      const payload=JSON.parse(job.payload);payload.owner_id=cloudUserId;
      response=await cloudClient.from(job.entity).upsert(payload,{onConflict:'id'});
    }
    if(response.error)throw response.error;
    db.prepare('DELETE FROM sync_queue WHERE id=? AND operation=? AND COALESCE(payload,\'\')=COALESCE(?,\'\')').run(job.id,job.operation,job.payload);
    pushed++;
    report({phase:'upload',completed:pushed,total:jobs.length,pushed,pulled,current:job.entity});
  }
  report({phase:'products-fetch',completed:0,total:0,pushed,pulled});
  const response=await cloudClient.from('pos_products').select('*').order('updated_at',{ascending:true});if(response.error)throw response.error;
  const remoteProducts=response.data||[];let productsProcessed=0;
  report({phase:'products',completed:0,total:remoteProducts.length,pushed,pulled});
  for(const remote of remoteProducts){const local=db.prepare('SELECT * FROM products WHERE cloud_id=?').get(remote.id);const pending=db.prepare('SELECT id FROM sync_queue WHERE entity=? AND record_id=?').get('pos_products',remote.id);if(pending){productsProcessed++;report({phase:'products',completed:productsProcessed,total:remoteProducts.length,pushed,pulled});continue;}
    const values=[remote.name,remote.sku,remote.barcode,remote.barcode_format||barcodeFormatFor(remote.barcode),remote.category,remote.cost,remote.price,remote.stock,remote.min_stock,remote.brand||'',remote.description||'',remote.image||'',JSON.stringify(remote.variants||[]),remote.updated_at,remote.id];
    if(!local){db.prepare('INSERT INTO products(name,sku,barcode,barcode_format,category,cost,price,stock,min_stock,brand,description,image,variants,updated_at,cloud_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(...values);pulled++;}
    else if(Date.parse(remote.updated_at||0)>Date.parse(local.updated_at||0)){db.prepare('UPDATE products SET name=?,sku=?,barcode=?,barcode_format=?,category=?,cost=?,price=?,stock=?,min_stock=?,brand=?,description=?,image=?,variants=?,updated_at=? WHERE cloud_id=?').run(...values);pulled++;}
    productsProcessed++;report({phase:'products',completed:productsProcessed,total:remoteProducts.length,pushed,pulled});
  }
  report({phase:'categories-fetch',completed:0,total:0,pushed,pulled});
  const catRes=await cloudClient.from('pos_categories').select('*').order('updated_at',{ascending:true});
  if(!catRes.error){
    const remoteCategories=catRes.data||[];let categoriesProcessed=0;
    report({phase:'categories',completed:0,total:remoteCategories.length,pushed,pulled});
    for(const remote of remoteCategories){const local=db.prepare('SELECT * FROM categories WHERE cloud_id=?').get(remote.id);const pending=db.prepare('SELECT id FROM sync_queue WHERE entity=? AND record_id=?').get('pos_categories',remote.id);if(pending){categoriesProcessed++;report({phase:'categories',completed:categoriesProcessed,total:remoteCategories.length,pushed,pulled});continue;}
      if(!local){db.prepare('INSERT OR IGNORE INTO categories(cloud_id,name,image,created_at,updated_at) VALUES(?,?,?,?,?)').run(remote.id,remote.name,remote.image||null,remote.created_at,remote.updated_at);pulled++;}
      else if(Date.parse(remote.updated_at||0)>Date.parse(local.updated_at||0)){db.prepare('UPDATE categories SET name=?,image=?,updated_at=? WHERE cloud_id=?').run(remote.name,remote.image||null,remote.updated_at,remote.id);pulled++;}
      categoriesProcessed++;report({phase:'categories',completed:categoriesProcessed,total:remoteCategories.length,pushed,pulled});
    }
  }
  db.persist();
  const result={pushed,pulled,pending:db.prepare('SELECT COUNT(*) n FROM sync_queue').get().n};
  cloudConnected=true;
  if(result.pending===0)sendAppNotification({action:'resolve',key:'cloud-pending',type:'success',title:'Synchronisation terminée',message:'Tous les changements locaux ont été envoyés dans le cloud.'});
  report({phase:'complete',completed:jobs.length,total:jobs.length,...result});
  return result;
}
function scheduleCloudSync(){
  if(networkOnline===false||cloudSyncTimer||cloudSyncRunning)return;
  cloudSyncTimer=setTimeout(async()=>{
    cloudSyncTimer=null;if(cloudSyncRunning)return;cloudSyncRunning=true;
    try{
      if(!cloudClient||!cloudUserId)await initCloud();
      else await syncCloudProducts();
      cloudError='';
    }catch(error){
      handleCloudFailure(error);
      if(networkOnline!==false)sendAppNotification({key:`cloud-error:${error.message}`,section:'settings',settingsTab:'cloud',type:'error',title:'Problème de synchronisation cloud',message:error.message});
    }
    finally{cloudSyncRunning=false;}
  },350);
}
function tsplText(value){return String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^\x20-\x7E]/g,' ').replace(/["\\]/g,' ').replace(/\s+/g,' ').trim().slice(0,32);}
function makeTsplLabel(options){
  const width=Number(options.width),height=Number(options.height),gap=Number(options.gap)||0,copies=Number(options.copies)||1,dpi=Number(options.dpi)||203,scale=dpi/25.4,marginX=Number(options.marginX)||0,marginY=Number(options.marginY)||0,barcode=tsplText(options.barcode),format=normalizeBarcodeFormat(options.barcodeFormat);
  if(!barcode||!Number.isFinite(width)||width<20||width>82||!Number.isFinite(height)||height<10||height>200||gap<0||gap>20||marginX<0||marginY<0||marginX*2>=width||marginY*2>=height||![203,300,600].includes(dpi)||!Number.isInteger(copies)||copies<1||copies>500)throw Error('Format d’étiquette ou code-barres invalide.');
  if(format==='EAN13'&&(!/^\d{13}$/.test(barcode)||eanCheckDigit(barcode.slice(0,12))!==barcode.slice(-1))||format==='EAN8'&&(!/^\d{8}$/.test(barcode)||eanCheckDigit(barcode.slice(0,7))!==barcode.slice(-1)))throw Error('Le code ne correspond pas au format sélectionné.');
  const lines=[];
  const x=Math.round(marginX*scale),top=Math.round(marginY*scale),dotsH=Math.round((height-marginY*2)*scale),printableWidth=Math.max(1,Math.round((width-marginX*2)*scale));
  if(options.template==='caballero'){
    const price=tsplText(`${options.price} DA`),variant=tsplText(options.variantLabel);
    const rows=[variant,price].filter(Boolean),maxLength=Math.max(1,...rows.map(text=>text.length));
    const minBarcodeHeight=Math.min(24,Math.max(14,Math.floor(dotsH*.24)));
    const scaleX=Math.floor(printableWidth/(maxLength*8));
    const scaleY=rows.length?Math.floor((dotsH-minBarcodeHeight-4)/(rows.length*12)):4;
    const textScale=Math.max(1,Math.min(2,scaleX,scaleY));
    let y=top;
    for(const text of rows){const textX=x+Math.max(0,Math.floor((printableWidth-text.length*8*textScale)/2));lines.push(`TEXT ${textX},${y},"1",0,${textScale},${textScale},"${text}"`);y+=12*textScale;}
    const barcodeY=rows.length?y+2:top+Math.floor((dotsH-Math.floor(dotsH*.72))/2);
    const barcodeHeight=rows.length?Math.max(minBarcodeHeight,dotsH-(barcodeY-top)):Math.floor(dotsH*.72);
    const barcodeType=format==='EAN13'?'EAN13':format==='EAN8'?'EAN8':'128';
    const modules=format==='EAN13'?95:format==='EAN8'?67:barcode.length*11+35,narrow=Math.max(1,Math.min(4,Math.floor(printableWidth/modules))),barcodeWidth=modules*narrow,barcodeX=x+Math.max(0,Math.floor((printableWidth-barcodeWidth)/2));
    lines.push(`BARCODE ${barcodeX},${barcodeY},"${barcodeType}",${barcodeHeight},0,0,${narrow},${narrow*2},"${barcode}"`);
  } else {
    const barcodeHeight=Math.floor(dotsH*.78),barcodeY=top+Math.max(0,Math.round((dotsH-barcodeHeight)/2));
    const barcodeType=format==='EAN13'?'EAN13':format==='EAN8'?'EAN8':'128';
    const modules=format==='EAN13'?95:format==='EAN8'?67:barcode.length*11+35,narrow=Math.max(1,Math.min(4,Math.floor(printableWidth/modules))),barcodeWidth=modules*narrow,barcodeX=x+Math.max(0,Math.floor((printableWidth-barcodeWidth)/2));
    lines.push(`BARCODE ${barcodeX},${barcodeY},"${barcodeType}",${barcodeHeight},0,0,${narrow},${narrow*2},"${barcode}"`);
  }
  return Buffer.from(`SIZE ${width} mm,${height} mm\r\nGAP ${gap} mm,0 mm\r\nDIRECTION 0\r\nCLS\r\n${lines.join('\r\n')}\r\nPRINT ${copies},1\r\n`, 'ascii');
}
function sendRawLabel(printer, bytes){
  return new Promise((resolve,reject)=>{
    const tempDir=fs.mkdtempSync(path.join(app.getPath('temp'),'atelier-label-'));
    const dataFile=path.join(tempDir,'label.prn'),script=app.isPackaged?path.join(process.resourcesPath,'print-raw.ps1'):path.join(__dirname,'print-raw.ps1');
    fs.writeFileSync(dataFile,bytes);
    execFile('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,printer,dataFile],{windowsHide:true,timeout:30000,maxBuffer:1024*1024},(error,stdout,stderr)=>{
      try{fs.rmSync(tempDir,{recursive:true,force:true});}catch{}
      if(error)reject(Error(String(stderr||error.message).trim()));else resolve(true);
    });
  });
}
function api(channel, data={}) {
  const adminOnly=['saveSettings','users','saveUser','deleteUser','actions','backup','restore','cloudSync','resetMonthlyData'];
  const managerOnly=['saveProduct','deleteProduct','saveCategory','deleteCategory','stock','movements','cancelSale','import','ensureBarcode','ensureVariantBarcode'];
  if(channel!=='login' && !activeUser) throw Error('Veuillez vous connecter.');
  if((adminOnly.includes(channel) && !(channel==='saveSettings' && Object.keys(data||{}).every(k=>k==='theme'))) && activeUser?.role!=='Administrateur') throw Error('Administrator only.');
  if(managerOnly.includes(channel) && !['Administrateur','Gestionnaire'].includes(activeUser?.role)) throw Error('Permission insuffisante.');
  switch(channel) {
    case 'dashboard': {
      const today = new Date().toISOString().slice(0,10);
      return { revenue: db.prepare("SELECT COALESCE(SUM(total),0) n FROM sales WHERE date(created_at)=? AND status='completed'").get(today).n, sales: db.prepare("SELECT COUNT(*) n FROM sales WHERE date(created_at)=? AND status='completed'").get(today).n, products: db.prepare('SELECT COUNT(*) n FROM products').get().n, stock: db.prepare('SELECT COALESCE(SUM(stock),0) n FROM products').get().n, low: db.prepare('SELECT COUNT(*) n FROM products WHERE stock<=min_stock').get().n, profit: db.prepare("SELECT COALESCE(SUM((si.price-si.cost)*si.qty),0) n FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE date(s.created_at)=? AND s.status='completed'").get(today).n, recent: db.prepare('SELECT * FROM sales ORDER BY id DESC LIMIT 6').all(), chart: db.prepare("SELECT date(created_at) day, SUM(total) total FROM sales WHERE created_at>=date('now','-6 days') AND status='completed' GROUP BY date(created_at) ORDER BY day").all() };
    }
    case 'categories': return db.prepare('SELECT c.id,c.name,c.image,c.created_at,COUNT(p.id) product_count FROM categories c LEFT JOIN products p ON TRIM(p.category)=c.name GROUP BY c.id ORDER BY c.name COLLATE NOCASE').all();
    case 'saveCategory': {const name=String(data.name||'').trim(),image=String(data.image||'');if(!name)throw Error('Le nom de la catégorie est obligatoire.');if(name.length>60)throw Error('Le nom de catégorie est limité à 60 caractères.');if(image.length>5*1024*1024)throw Error('La photo est trop volumineuse (5 Mo maximum).');if(image&&!/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(image))throw Error('Format photo invalide.');const duplicate=db.prepare('SELECT id FROM categories WHERE name=? AND id<>?').get(name,Number(data.id)||-1);if(duplicate)throw Error('Cette catégorie existe déjà.');if(data.id){const old=db.prepare('SELECT name FROM categories WHERE id=?').get(data.id);if(!old)throw Error('Catégorie introuvable.');db.prepare('UPDATE categories SET name=?,image=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(name,image||null,data.id);queueCategory(data.id);for(const p of db.prepare('SELECT id FROM products WHERE TRIM(category)=?').all(old.name)){db.prepare('UPDATE products SET category=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(name,p.id);queueProduct(p.id);}log('Catégorie modifiée : '+old.name+' / '+name);return true;}const catCloudId=crypto.randomUUID(),r=db.prepare('INSERT INTO categories(cloud_id,name,image) VALUES(?,?,?)').run(catCloudId,name,image||null);queueCategory(r.lastInsertRowid);log('Catégorie créée : '+name);return true;}
    case 'deleteCategory': {const category=db.prepare('SELECT cloud_id,name FROM categories WHERE id=?').get(data.id);if(!category)throw Error('Catégorie introuvable.');const used=db.prepare('SELECT COUNT(*) n FROM products WHERE TRIM(category)=?').get(category.name).n;if(used)throw Error('Cette catégorie est utilisée par '+used+' produit(s). Modifie leur catégorie avant de la supprimer.');if(category.cloud_id)enqueueSync('pos_categories',category.cloud_id,'delete',null);db.prepare('DELETE FROM categories WHERE id=?').run(data.id);log('Catégorie supprimée : '+category.name);return true;}
    case 'products': return db.prepare('SELECT * FROM products ORDER BY name').all();
    case 'scanBarcode': {let code=String(data.code||'').replace(/[\x00-\x1F\x7F]/g,'').trim();code=code.replace(/^\](?:C0|C1|E0|E4|A0)/i,'');if(!code)return null;let p=db.prepare('SELECT * FROM products WHERE barcode=? OR sku=?').get(code,code);if(p)return p;for(const product of db.prepare('SELECT * FROM products ORDER BY id').all()){const variant=readVariants(product.variants).find(v=>String(v.barcode||'').trim()===code);if(variant)return {...product,variantId:variant.id,size:variant.size,color:variant.color,stock:Number(variant.stock)||0,price:Number.isFinite(+variant.price)?+variant.price:product.price,displayName:[product.name,variant.size,variant.color].filter(Boolean).join(' / ')};}return null;}
    case 'ensureBarcode': { const p=db.prepare('SELECT id,barcode,barcode_format,variants FROM products WHERE id=?').get(data.id); if(!p)throw Error('Produit introuvable.'); const format=normalizeBarcodeFormat(data.format||p.barcode_format||'CODE128'),valid=format==='CODE128'?!!p.barcode:format==='EAN13'?/^\d{13}$/.test(p.barcode||'')&&eanCheckDigit(p.barcode.slice(0,12))===p.barcode.slice(-1):/^\d{8}$/.test(p.barcode||'')&&eanCheckDigit(p.barcode.slice(0,7))===p.barcode.slice(-1); const code=valid?p.barcode:generateUniqueBarcode(format,p.id,new Set(readVariants(p.variants).map(v=>v.barcode).filter(Boolean))); if(code!==p.barcode||format!==p.barcode_format){db.prepare('UPDATE products SET barcode=?,barcode_format=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(code,format,p.id);queueProduct(p.id);log('Code-barres '+format+' cree pour produit #'+p.id);}return code; }
    case 'ensureVariantBarcode': { const p=db.prepare('SELECT * FROM products WHERE id=?').get(data.productId); if(!p)throw Error('Produit introuvable.'); const variants=readVariants(p.variants),v=variants.find(x=>String(x.id)===String(data.variantId)); if(!v)throw Error('Variante introuvable.'); const format=normalizeBarcodeFormat(data.format||v.barcode_format||'CODE128'),valid=format==='CODE128'?!!v.barcode:format==='EAN13'?/^\d{13}$/.test(v.barcode||'')&&eanCheckDigit(v.barcode.slice(0,12))===v.barcode.slice(-1):/^\d{8}$/.test(v.barcode||'')&&eanCheckDigit(v.barcode.slice(0,7))===v.barcode.slice(-1);const code=valid?v.barcode:generateUniqueBarcode(format,p.id,new Set([p.barcode,...variants.filter(x=>x.id!==v.id).map(x=>x.barcode)].filter(Boolean)));v.barcode=code;v.barcode_format=format;db.prepare('UPDATE products SET variants=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(JSON.stringify(variants),p.id);queueProduct(p.id);return code; }
    case 'labelHistory': return db.prepare('SELECT id,product_name,barcode,barcode_format,payload,created_at FROM label_prints ORDER BY id DESC LIMIT 30').all();
    case 'cloudStatus': return {configured:!!(process.env.SUPABASE_URL&&process.env.SUPABASE_PUBLISHABLE_KEY),online:networkOnline,connected:cloudConnected&&networkOnline===true,error:cloudError,pending:db.prepare('SELECT COUNT(*) n FROM sync_queue').get().n};
    case 'cloudSync': {
      if(cloudSyncRunning)throw Error('Une synchronisation est déjà en cours.');
      cloudSyncRunning=true;
      const sendProgress=progress=>{if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('pos:cloud-sync-progress',progress);};
      return syncCloudProducts(sendProgress).then(result=>{cloudError='';return result}).catch(error=>{handleCloudFailure(error);throw error}).finally(()=>{cloudSyncRunning=false});
    }
    case 'resetMonthlyData': {
      const archiveDir=path.join(app.getPath('userData'),'archives');
      const timestamp=new Date().toISOString().replace(/[:.]/g,'-');
      const archivePath=path.join(archiveDir,`atelier-pos-archive-${timestamp}.sqlite`);
      fs.mkdirSync(archiveDir,{recursive:true});
      db.persist();
      fs.copyFileSync(dbFile,archivePath,fs.constants.COPYFILE_EXCL);
      const sales=db.prepare('SELECT cloud_id FROM sales').all();
      const movements=db.prepare('SELECT cloud_id FROM movements').all();
      const reset=db.transaction(()=>{
        for(const sale of sales)if(sale.cloud_id)enqueueSync('pos_sales',sale.cloud_id,'delete',null);
        for(const movement of movements)if(movement.cloud_id)enqueueSync('pos_movements',movement.cloud_id,'delete',null);
        const deletedSaleItems=db.prepare('DELETE FROM sale_items').run().changes;
        const deletedSales=db.prepare('DELETE FROM sales').run().changes;
        const deletedMovements=db.prepare('DELETE FROM movements').run().changes;
        log('Réinitialisation des ventes et mouvements après archivage');
        return {deletedSaleItems,deletedSales,deletedMovements};
      });
      return {...reset(),archivePath};
    }
    case 'saveProduct': {
      const p=data, requestedStock=Number(p.stock)||0, min=Number(p.min_stock)||0, price=Number(p.price), cost=Number(p.cost)||0;
      const old=p.id?db.prepare('SELECT barcode,barcode_format FROM products WHERE id=?').get(p.id):null;
      const format=normalizeBarcodeFormat(p.barcode_format||old?.barcode_format||'CODE128');
      let barcode=String(p.barcode||old?.barcode||'').trim();
      const used=new Set(barcode?[barcode]:[]);
      const variants=readVariants(p.variants).map(v=>{const variantFormat=normalizeBarcodeFormat(v.barcode_format||'CODE128');let variantBarcode=String(v.barcode||'').trim();if(!variantBarcode)variantBarcode=generateUniqueBarcode(variantFormat,p.id,used);if(used.has(variantBarcode)||barcodeUsed(variantBarcode,p.id))throw Error('Code-barres dupliqué : '+variantBarcode);used.add(variantBarcode);return {...v,id:String(v.id||('v-'+crypto.randomUUID())),size:String(v.size||'').trim(),color:String(v.color||'').trim(),barcode:variantBarcode,barcode_format:variantFormat,stock:Number(v.stock)||0};});
      if(barcode&&barcodeUsed(barcode,p.id))throw Error('Ce code-barres est déjà utilisé.');
      if(!p.name?.trim() || !Number.isFinite(price) || price<0 || !Number.isInteger(requestedStock) || requestedStock<0 || !Number.isInteger(min) || min<0 || !Number.isFinite(cost) || cost<0 || variants.some(v=>!v.size||!v.color||!Number.isInteger(v.stock)||v.stock<0)) throw Error('Verifiez le nom, les prix et les variantes.');
      const stock=variants.length?variants.reduce((n,v)=>n+v.stock,0):requestedStock;
      const savedVariants=JSON.stringify(variants);
      if(p.id) { const before=db.prepare('SELECT stock FROM products WHERE id=?').get(p.id);if(!barcode)barcode=generateUniqueBarcode(format,p.id,used);db.prepare('UPDATE products SET name=?,sku=?,barcode=?,barcode_format=?,category=?,cost=?,price=?,stock=?,min_stock=?,brand=?,description=?,image=?,variants=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(p.name,p.sku||null,barcode,format,p.category||'General',cost,price,stock,min,p.brand||'',p.description||'',p.image||'',savedVariants,p.id); if(before&&stock!==before.stock){const mv=db.prepare('INSERT INTO movements(cloud_id,product_id,name,delta,reason) VALUES(?,?,?,?,?)').run(crypto.randomUUID(),p.id,p.name,stock-before.stock,'Ajustement depuis la fiche produit');queueMovement(mv.lastInsertRowid);} queueProduct(p.id); }
      else { const cloudId=crypto.randomUUID(),r=db.prepare('INSERT INTO products(cloud_id,name,sku,barcode,barcode_format,category,cost,price,stock,min_stock,brand,description,image,variants) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(cloudId,p.name,p.sku||null,barcode||null,format,p.category||'General',cost,price,stock,min,p.brand||'',p.description||'',p.image||'',savedVariants); if(!barcode){barcode=generateUniqueBarcode(format,r.lastInsertRowid,new Set(variants.map(v=>v.barcode)));db.prepare('UPDATE products SET barcode=? WHERE id=?').run(barcode,r.lastInsertRowid);}if(stock){const mv=db.prepare('INSERT INTO movements(cloud_id,product_id,name,delta,reason) VALUES(?,?,?,?,?)').run(crypto.randomUUID(),r.lastInsertRowid,p.name,stock,'Stock initial');queueMovement(mv.lastInsertRowid);}queueProduct(r.lastInsertRowid); }
      log((p.id?'Modification':'Creation')+' produit: '+p.name); return true;
    }
    case 'deleteProduct': {const p=db.prepare('SELECT cloud_id FROM products WHERE id=?').get(data.id);if(p?.cloud_id)db.prepare("INSERT INTO sync_queue(entity,record_id,operation) VALUES('pos_products',?,'delete') ON CONFLICT(entity,record_id) DO UPDATE SET operation='delete',payload=NULL").run(p.cloud_id);db.prepare('DELETE FROM products WHERE id=?').run(data.id);log('Suppression produit #'+data.id);return true;}
    case 'stock': { const p=db.prepare('SELECT * FROM products WHERE id=?').get(data.id); if(!p) throw Error('Produit introuvable.'); const delta=Number(data.delta);if(!Number.isInteger(delta)||delta===0)throw Error('Quantite invalide.');const variants=readVariants(p.variants);let movementName=p.name;if(data.variantId){const variant=variants.find(item=>String(item.id)===String(data.variantId));if(!variant)throw Error('Variante introuvable.');const current=Number(variant.stock)||0;if(current+delta<0)throw Error('La quantité ne peut pas être négative.');movementName=[p.name,variant.size,variant.color].filter(Boolean).join(' · ');const updated=variants.map(item=>String(item.id)===String(data.variantId)?{...item,stock:current+delta}:item);db.prepare('UPDATE products SET stock=stock+?,variants=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(delta,JSON.stringify(updated),p.id);}else{if(variants.length)throw Error('Choisis une variante pour ajuster son stock.');if(p.stock+delta<0)throw Error('La quantité ne peut pas être négative.');db.prepare('UPDATE products SET stock=stock+?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(delta,p.id);}queueProduct(p.id);const mv=db.prepare('INSERT INTO movements(cloud_id,product_id,name,delta,reason) VALUES(?,?,?,?,?)').run(crypto.randomUUID(),p.id,movementName,delta,data.reason||'Ajustement manuel');queueMovement(mv.lastInsertRowid);log('Mouvement stock: '+movementName);return true; }
    case 'movements': return db.prepare('SELECT * FROM movements ORDER BY id DESC LIMIT 200').all();
    case 'sales': return db.prepare("SELECT s.*, COALESCE((SELECT SUM(qty) FROM sale_items si WHERE si.sale_id=s.id),0) AS item_count FROM sales s ORDER BY s.id DESC LIMIT 500").all();
    case 'saleItems': return db.prepare('SELECT * FROM sale_items WHERE sale_id=?').all(data.id);
    case 'checkout': {
      const tx=db.transaction(({items,discount,tax,payment,received})=>{
        if(!items?.length) throw Error('Le panier est vide.'); let subtotal=0; const priced=[];
        for(const i of items){ const p=db.prepare('SELECT * FROM products WHERE id=?').get(i.id); if(!p) throw Error('Produit introuvable: '+i.name); if(!Number.isInteger(+i.qty)||i.qty<1||p.stock<i.qty) throw Error('Stock insuffisant pour '+p.name); const variants=readVariants(p.variants); const variant=i.variantId?variants.find(v=>String(v.id)===String(i.variantId)):null; if(i.variantId&&!variant)throw Error('Variante introuvable pour '+p.name); if(variant&&Number(variant.stock)<i.qty)throw Error('Stock insuffisant pour '+p.name+' ('+variant.size+' / '+variant.color+').'); const requestedPrice=Number(i.price); const unitPrice=Number.isFinite(requestedPrice)&&requestedPrice>=0?requestedPrice:(variant&&Number.isFinite(+variant.price)?+variant.price:p.price); const label=variant?[p.name,variant.size,variant.color].filter(Boolean).join(' · '):p.name; subtotal+=unitPrice*i.qty; priced.push({item:i,product:p,variant,variants,unitPrice,label}); }
        const off=Math.max(0,Math.min(+discount||0,subtotal)); const taxable=subtotal-off; const taxRate=Number(setting('tax'))||0; const vat=taxable*taxRate/100; const total=taxable+vat; if(!['Espèces','Especes','Carte','Mixte'].includes(payment))throw Error('Mode de paiement invalide.'); if((payment==='Espèces'||payment==='Especes')&&received<total) throw Error('Montant recu insuffisant.');
        const receipt='T-'+Date.now().toString().slice(-10); const s=db.prepare('INSERT INTO sales(cloud_id,receipt,subtotal,discount,tax,total,payment,received,change_due) VALUES(?,?,?,?,?,?,?,?,?)').run(crypto.randomUUID(),receipt,subtotal,off,vat,total,payment,received||total,Math.max(0,(received||total)-total));
        for(const entry of priced){const {item:i,product:p,variant,variants,unitPrice,label}=entry;if(variant){const updated=variants.map(v=>String(v.id)===String(variant.id)?{...v,stock:Number(v.stock)-i.qty}:v);db.prepare('UPDATE products SET stock=stock-?,variants=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(i.qty,JSON.stringify(updated),p.id);}else db.prepare('UPDATE products SET stock=stock-?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(i.qty,p.id);queueProduct(p.id);db.prepare('INSERT INTO sale_items(sale_id,product_id,variant_id,name,qty,price,cost) VALUES(?,?,?,?,?,?,?)').run(s.lastInsertRowid,p.id,variant?.id||null,label,i.qty,unitPrice,p.cost);const mv=db.prepare('INSERT INTO movements(cloud_id,product_id,name,delta,reason) VALUES(?,?,?,?,?)').run(crypto.randomUUID(),p.id,label,-i.qty,'Vente '+receipt);queueMovement(mv.lastInsertRowid);}
        queueSale(s.lastInsertRowid);
        log('Vente '+receipt); return {id:s.lastInsertRowid,receipt,total,change:Math.max(0,(received||total)-total)};
      }); return tx(data);
    }
    case 'cancelSale': { const tx=db.transaction(id=>{const s=db.prepare('SELECT * FROM sales WHERE id=?').get(id); if(!s||s.status!=='completed') throw Error('Vente introuvable ou deja annulee.'); for(const i of db.prepare('SELECT * FROM sale_items WHERE sale_id=?').all(id)){if(i.variant_id){const p=db.prepare('SELECT variants FROM products WHERE id=?').get(i.product_id);const variants=readVariants(p?.variants).map(v=>String(v.id)===String(i.variant_id)?{...v,stock:Number(v.stock)+i.qty}:v);db.prepare('UPDATE products SET stock=stock+?,variants=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(i.qty,JSON.stringify(variants),i.product_id);}else db.prepare('UPDATE products SET stock=stock+?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(i.qty,i.product_id);queueProduct(i.product_id);const mv=db.prepare('INSERT INTO movements(cloud_id,product_id,name,delta,reason) VALUES(?,?,?,?,?)').run(crypto.randomUUID(),i.product_id,i.name,i.qty,'Annulation '+s.receipt);queueMovement(mv.lastInsertRowid);} db.prepare("UPDATE sales SET status='cancelled',updated_at=CURRENT_TIMESTAMP WHERE id=?").run(id); queueSale(id); log('Annulation '+s.receipt); return true;}); return tx(data.id); }
    case 'settings': return Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(x=>[x.key,x.value]));
    case 'saveSettings': {const st=db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'); for(const [k,v] of Object.entries(data)){st.run(k,String(v));queueSetting(k,String(v));} log('Mise e jour des parametres'); return true;}
    case 'login': {const u=db.prepare('SELECT id,username,password,role FROM users WHERE username=?').get(data.username); if(!u||!verifyPassword(data.password,u.password)) throw Error('Identifiant ou mot de passe incorrect.'); activeUser={username:u.username,role:u.role}; log('Connexion',u.username); return activeUser;}
    case 'users': return db.prepare('SELECT id,username,role FROM users').all();
    case 'saveUser': {if(!data.username||(!data.password&&!data.id)) throw Error('Identifiant et mot de passe requis.'); if(data.id){if(data.password)db.prepare('UPDATE users SET username=?,password=?,role=? WHERE id=?').run(data.username,hashPassword(data.password),data.role,data.id);else db.prepare('UPDATE users SET username=?,role=? WHERE id=?').run(data.username,data.role,data.id);}else db.prepare('INSERT INTO users(username,password,role) VALUES(?,?,?)').run(data.username,hashPassword(data.password),data.role); log('Gestion utilisateur: '+data.username); return true;}
    case 'deleteUser': if(data.id===1) throw Error('Le compte administrateur principal ne peut pas etre supprime.'); db.prepare('DELETE FROM users WHERE id=?').run(data.id); return true;
    case 'actions': return db.prepare('SELECT * FROM actions ORDER BY id DESC LIMIT 100').all();
    case 'import': {let n=0; const insert=db.prepare('INSERT INTO products(cloud_id,name,sku,barcode,barcode_format,category,cost,price,stock,min_stock,brand,description,variants) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)'); const tx=db.transaction(rows=>{for(const p of rows){if(!p.name||isNaN(+p.price))continue;const format=normalizeBarcodeFormat(p.barcode_format||barcodeFormatFor(p.barcode)),code=String(p.barcode||'').trim();if(code&&barcodeUsed(code,null))throw Error('Code-barres déjà utilisé : '+code);const r=insert.run(crypto.randomUUID(),p.name,p.sku||null,code||null,format,p.category||'General',+p.cost||0,+p.price,+p.stock||0,+p.min_stock||0,p.brand||'',p.description||'','[]');if(!code)db.prepare('UPDATE products SET barcode=? WHERE id=?').run(generateUniqueBarcode(format,r.lastInsertRowid),r.lastInsertRowid);n++;}}); tx(data.rows);for(const p of db.prepare('SELECT id FROM products WHERE cloud_id IS NOT NULL').all())queueProduct(p.id);log('Import de '+n+' produits');return n;}
    default: throw Error('Action inconnue.');
  }
}
function sendUpdateStatus(status, data) {
  mainWindow?.webContents.send('pos:update-status', { status, data });
}
function describeUpdateError(error) {
  const message = String(error?.message || error || '');
  if (/\b404\b/i.test(message) && /github\.com/i.test(message)) {
    return 'Le dépôt GitHub des mises à jour est privé ou ne contient aucune version publiée.';
  }
  if (/ENOTFOUND|ECONN|ETIMEDOUT|network|offline/i.test(message)) {
    return 'Impossible de joindre le service de mises à jour. Vérifie la connexion Internet.';
  }
  return 'La vérification des mises à jour a échoué. Vérifie l’accès au dépôt GitHub puis réessaie.';
}
function sendAppNotification(notification) {
  if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('pos:app-notification',notification);
}
function notifyLowStock(productId) {
  const product=db.prepare('SELECT id,name,stock,min_stock FROM products WHERE id=?').get(productId);
  if(!product)return;
  if(Number(product.stock)>Number(product.min_stock)){
    sendAppNotification({action:'resolve',key:`low-stock:${product.id}`,type:'success',title:'Stock réapprovisionné',message:`${product.name} est repassé au-dessus du seuil minimum.`});
    return;
  }
  sendAppNotification({
    key:`low-stock:${product.id}`,
    section:'stock',
    type:'warning',
    title:Number(product.stock)<=0?'Produit en rupture':'Stock faible',
    message:`${product.name} : ${product.stock} en stock (seuil minimum : ${product.min_stock}).`
  });
}
function createWindow(){Menu.setApplicationMenu(null);mainWindow=new BrowserWindow({width:1600,height:1000,minWidth:1050,minHeight:700,backgroundColor:'#070708',title:'CABALLERO',icon:path.join(__dirname,'icon.png'),autoHideMenuBar:true,titleBarStyle:'hidden',titleBarOverlay:{color:'#0a0a0c',symbolColor:'#fafafa',height:34},webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}}); if(!app.isPackaged)mainWindow.loadURL('http://127.0.0.1:5173');else mainWindow.loadFile(path.join(__dirname,'../dist/index.html'));mainWindow.maximize();mainWindow.webContents.setZoomFactor(1);mainWindow.on('closed',()=>{mainWindow=null;});

  // ── Auto-updater events ────────────────────────────────────────────────────
  autoUpdater.on('checking-for-update', () => sendUpdateStatus('checking'));
  autoUpdater.on('update-available', (info) => sendUpdateStatus('available', info));
  autoUpdater.on('update-not-available', (info) => sendUpdateStatus('up-to-date', info));
  autoUpdater.on('download-progress', (p) => sendUpdateStatus('progress', p));
  autoUpdater.on('update-downloaded', (info) => sendUpdateStatus('downloaded', info));
  autoUpdater.on('error', (err) => sendUpdateStatus('error', { message: describeUpdateError(err) }));

  // Check on startup (delay 15s to let UI load first)
  if (app.isPackaged) {
    setTimeout(() => autoUpdater.checkForUpdates(), 15000);
    // Check every 4 hours
    setInterval(() => autoUpdater.checkForUpdates(), 4 * 60 * 60 * 1000);
  }
}
app.whenReady().then(async()=>{await initDb();createWindow();refreshNetworkStatus().catch(error=>console.error('Connection status check:',error.message));setInterval(()=>refreshNetworkStatus().catch(error=>console.error('Connection status check:',error.message)),10000);initCloud().catch(error=>{handleCloudFailure(error);console.error('Supabase connection:',error.message);});setInterval(()=>{if(cloudSyncRunning)return;const pending=db?.prepare('SELECT COUNT(*) n FROM sync_queue').get()?.n||0;if(pending>0||!cloudUserId)scheduleCloudSync();},60000);app.on('activate',()=>{if(!BrowserWindow.getAllWindows().length)createWindow();});}).catch(error=>{console.error('POS startup failed:',error);app.quit();});
app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit();});
ipcMain.handle('pos:invoke',async(_e,channel,data)=>{
  try{
    if(channel==='logout'){activeUser=null;return {ok:true,data:true}}
    if(channel==='setTitleBarTheme'){mainWindow?.setTitleBarOverlay?.({color:data?.dark?'#0a0a0c':'#ffffff',symbolColor:data?.dark?'#fafafa':'#09090b',height:34});return {ok:true,data:true}}
    const result=await api(channel,data);
    db.persist();
    if(['saveProduct','deleteProduct','saveCategory','deleteCategory','stock','checkout','cancelSale','saveSettings','ensureBarcode','ensureVariantBarcode','import','login','saveUser','resetMonthlyData'].includes(channel))scheduleCloudSync();

    if(channel==='stock'){
      const product=db.prepare('SELECT id,name,stock FROM products WHERE id=?').get(data.id);
      if(product){
        sendAppNotification({key:`stock-adjust:${product.id}:${Date.now()}`,section:'stock',type:'stock',title:'Stock mis à jour',message:`${product.name} : ${data.delta>0?'+':''}${data.delta} (${product.stock} en stock).`});
        notifyLowStock(product.id);
      }
    }else if(channel==='checkout'){
      const quantity=(data.items||[]).reduce((total,item)=>total+(Number(item.qty)||0),0);
      sendAppNotification({key:`sale:${result.id}`,section:'sales',type:'success',title:'Vente enregistrée',message:`Ticket ${result.receipt} · ${quantity} article(s) vendu(s).`});
      sendAppNotification({key:`sale-stock:${result.id}`,section:'stock',type:'stock',title:'Stock mis à jour par une vente',message:`${quantity} article(s) retiré(s) du stock pour le ticket ${result.receipt}.`});
      for(const productId of new Set((data.items||[]).map(item=>Number(item.id)).filter(Number.isInteger)))notifyLowStock(productId);
    }else if(channel==='cancelSale'){
      sendAppNotification({key:`sale-cancelled:${data.id}:${Date.now()}`,section:'sales',type:'warning',title:'Vente annulée',message:'Le stock des produits vendus a été restauré.'});
      sendAppNotification({key:`sale-cancel-stock:${data.id}:${Date.now()}`,section:'stock',type:'stock',title:'Stock restauré',message:'Le stock a été remis à jour après l’annulation de la vente.'});
      for(const row of db.prepare('SELECT DISTINCT product_id FROM sale_items WHERE sale_id=?').all(data.id))notifyLowStock(row.product_id);
    }else if(channel==='saveProduct'){
      const productId=Number(data.id)||db.prepare('SELECT id FROM products ORDER BY id DESC LIMIT 1').get()?.id;
      const product=productId&&db.prepare('SELECT id,name FROM products WHERE id=?').get(productId);
      if(product){
        sendAppNotification({key:`product-saved:${product.id}:${Date.now()}`,section:'products',type:'info',title:'Produit enregistré',message:`${product.name} a été enregistré dans le catalogue.`});
        notifyLowStock(product.id);
      }
    }else if(channel==='deleteProduct'){
      sendAppNotification({key:`product-deleted:${data.id}:${Date.now()}`,section:'products',type:'info',title:'Produit supprimé',message:'Le produit a été retiré du catalogue.'});
    }else if(channel==='saveCategory'){
      sendAppNotification({key:`category-saved:${Date.now()}`,section:'categories',type:'info',title:'Catégorie enregistrée',message:`${data.name} a été enregistrée.`});
    }else if(channel==='deleteCategory'){
      sendAppNotification({key:`category-deleted:${data.id}:${Date.now()}`,section:'categories',type:'info',title:'Catégorie supprimée',message:'La catégorie a été retirée du catalogue.'});
    }else if(channel==='import'&&result>0){
      sendAppNotification({key:`products-import:${Date.now()}`,section:'products',type:'success',title:'Import terminé',message:`${result} produit(s) importé(s).`});
    }

    return {ok:true,data:result};
  }catch(error){
    const errorSections={saveProduct:'products',deleteProduct:'products',saveCategory:'categories',deleteCategory:'categories',stock:'stock',checkout:'sales',cancelSale:'sales',saveSettings:'settings',saveUser:'settings',deleteUser:'settings',import:'products',ensureBarcode:'products',ensureVariantBarcode:'products',resetMonthlyData:'settings'};
    const section=errorSections[channel];
    const sectionLabels={products:'les produits',categories:'les catégories',stock:'le stock',sales:'les ventes',settings:'les paramètres'};
    if(section)sendAppNotification({key:`operation-error:${channel}:${error.message}`,section,type:'error',title:'Problème avec '+sectionLabels[section],message:error.message});
    return {ok:false,error:error.message};
  }
});
ipcMain.handle('pos:backup',async()=>{
  try{
    if(activeUser?.role!=='Administrateur')throw Error('Administrator only.');
    const {filePath}=await dialog.showSaveDialog({defaultPath:'atelier-pos-backup.sqlite',filters:[{name:'SQLite',extensions:['sqlite']}]});
    if(!filePath)return false;
    db.persist();fs.copyFileSync(dbFile,filePath);return true;
  }catch(error){
    sendAppNotification({key:`backup-error:${error.message}`,section:'settings',settingsTab:'backup',type:'error',title:'Problème de sauvegarde',message:error.message});
    throw error;
  }
});
ipcMain.handle('pos:restore',async()=>{
  try{
    if(activeUser?.role!=='Administrateur')throw Error('Administrator only.');
    const {filePaths}=await dialog.showOpenDialog({properties:['openFile'],filters:[{name:'SQLite',extensions:['sqlite','db']}]});
    if(!filePaths[0])return false;
    db.close();fs.copyFileSync(filePaths[0],dbFile);await initDb();return true;
  }catch(error){
    sendAppNotification({key:`restore-error:${error.message}`,section:'settings',settingsTab:'backup',type:'error',title:'Problème de restauration',message:error.message});
    throw error;
  }
});
ipcMain.handle('pos:print',async(_e,html,options={})=>{
  if(options?.silent){
    const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});
    try{
      await w.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(String(html)));
      const printSettings={silent:true,printBackground:true,margins:{marginType:'none'}};
      if(options.printer){
        const printers=await w.webContents.getPrintersAsync();
        if(!printers.some(p=>p.name===options.printer))throw Error('Imprimante ticket introuvable : '+options.printer);
        printSettings.deviceName=options.printer;
      }
      return await new Promise((resolve,reject)=>w.webContents.print(printSettings,(success,reason)=>success?resolve(true):reject(Error(reason||'Impression échouée.'))));
    }finally{if(!w.isDestroyed())w.close();}
  }
  const w=new BrowserWindow({width:520,height:650,autoHideMenuBar:true,show:false,icon:path.join(__dirname,'icon.png'),webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});ticketWindows.add(w);w.setTitle('Ticket — CABALLERO');w.on('closed',()=>ticketWindows.delete(w));const preview=String(html).replace('</body>','<button class="print-control" onclick="window.print()">Imprimer le ticket</button><style>.print-control{position:fixed;top:12px;right:12px;padding:10px 16px;border:0;border-radius:6px;background:#247c67;color:#fff;font:bold 13px Arial;cursor:pointer}@media print{.print-control{display:none}}</style></body>');await w.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(preview));w.show();w.focus();return true;
});
ipcMain.handle('pos:printers',async(event)=>{
  if(!activeUser)throw Error('Veuillez vous connecter.');
  return (await event.sender.getPrintersAsync()).map(p=>({name:p.name,isDefault:p.isDefault,status:p.status}));
});
ipcMain.handle('pos:print-labels',async(_event,options)=>{
  if(!['Administrateur','Gestionnaire'].includes(activeUser?.role))throw Error('Permission insuffisante.');
  const {html,printer,copies=1,width=40,height=15,gap=2}=options||{};
  if(!html||!Number.isInteger(+copies)||copies<1||copies>500)throw Error('Nombre de copies invalide.');
  const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});
  try{
    let sent;
    if(process.platform==='win32'&&printer){
      const available=(await _event.sender.getPrintersAsync()).some(item=>item.name===printer);
      if(!available)throw Error('Imprimante introuvable. Actualise la liste.');
      sent=await sendRawLabel(printer,makeTsplLabel(options));
    } else {
    await w.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
    const settings={silent:!!printer,printBackground:true,copies:+copies,pageSize:{width:Math.round(+width*1000),height:Math.round((+height+(+gap||0))*1000)},margins:{marginType:'none'}};
    if(printer){const printers=await w.webContents.getPrintersAsync();if(!printers.some(p=>p.name===printer))throw Error('Imprimante introuvable. Actualisez la liste.');settings.deviceName=printer;}
    sent=await new Promise((resolve,reject)=>w.webContents.print(settings,(success,reason)=>success?resolve(true):reject(Error(reason||'Impression échouée.'))));
    }
    if(options.productId){const lp=db.prepare('INSERT INTO label_prints(cloud_id,product_id,product_name,barcode,barcode_format,payload) VALUES(?,?,?,?,?,?)').run(crypto.randomUUID(),options.productId,options.productName||'Produit',options.barcode,normalizeBarcodeFormat(options.barcodeFormat),JSON.stringify(options));queueLabelPrint(lp.lastInsertRowid);db.persist();scheduleCloudSync();}
    return sent;
  }finally{if(!w.isDestroyed())w.close();}
});

// ── Auto-updater IPC handlers ─────────────────────────────────────────────────
ipcMain.handle('pos:app-version', () => app.getVersion());

ipcMain.handle('pos:check-update', async () => {
  if (!app.isPackaged) return { status: 'dev', message: 'Non disponible en mode développement.' };
  try {
    await autoUpdater.checkForUpdates();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: describeUpdateError(err) };
  }
});

ipcMain.handle('pos:install-update', (_e, opts) => {
  const force = opts?.force ?? true;
  // isSilent=false shows a dialog, isForceRunAfter=true relaunches after install
  autoUpdater.quitAndInstall(false, true);
});
