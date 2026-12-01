import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import {join,resolve,sep} from 'node:path';
import {gzipSync} from 'node:zlib';
import {storagePath,resourceFile,validateArchiveEntries,downloadStorage,vaultRecoverySQL,assertStorageCoverage,assertRequiredBackupTables,requiredBackupTables,writeRecoveryConfig} from '../../scripts/backup/resources.mjs';
test('required backup table check verifies auth.users, store header and all 17 authoritative partitions',()=>{
  const complete=requiredBackupTables.map((entry,index)=>`${index+1}; 0 0 TABLE DATA ${entry} postgres`).join('\n');
  assert.doesNotThrow(()=>assertRequiredBackupTables(complete));
  assert.throws(()=>assertRequiredBackupTables('1; 0 0 TABLE DATA auth users postgres\n2; 0 0 TABLE DATA public bon_elagouz_store postgres'),/BACKUP_REQUIRED_TABLES_MISSING/);
  const missingPartition=complete.replace('TABLE DATA bon_erp_private erp_doc_items','TABLE DATA bon_erp_private erp_doc_other');
  assert.throws(()=>assertRequiredBackupTables(missingPartition),/BACKUP_REQUIRED_TABLES_MISSING/);
});
test('unexported advanced Storage data or incomplete multipart uploads refuse a complete-backup claim',()=>{
 assert.doesNotThrow(()=>assertStorageCoverage(query=>query.includes('information_schema')?['buckets','objects','migrations','buckets_vectors','s3_multipart_uploads']:0));
 assert.throws(()=>assertStorageCoverage(query=>query.includes('information_schema')?['buckets','objects','future_versions']:1),/ADVANCED_STORAGE_EXPORT_REQUIRED/);
});
test('downloads encoded binary bytes unchanged and refuses missing, truncated or unsafe object paths',async()=>{
  const root=await mkdtemp(join(os.tmpdir(),'agouz-resource-test-')),bytes=gzipSync(Buffer.from('اختبار\n'.repeat(1000))),id='11111111-1111-4111-8111-111111111111';
  const server=http.createServer((req,res)=>{if(req.url.includes('/missing')){res.writeHead(404);return res.end();}res.writeHead(200,{'Content-Encoding':'gzip'});res.end(bytes);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseURL='http://127.0.0.1:'+server.address().port;
  try{
    const object={id,bucket_id:'private',name:'صور/ملف.gz',metadata:{size:bytes.length}};
    const hashes=await downloadStorage([object],join(root,'good'),{baseURL,token:'synthetic',apikey:'synthetic'});
    assert.equal(Object.keys(hashes).length,1);assert.deepEqual(await readFile(join(root,'good',resourceFile(id))),bytes);
    await assert.rejects(downloadStorage([{...object,name:'missing'}],join(root,'missing'),{baseURL,token:'synthetic'}),/DOWNLOAD_FAILED/);
    await assert.rejects(downloadStorage([{...object,metadata:{size:999}}],join(root,'bad-size'),{baseURL,token:'synthetic'}),/LENGTH_MISMATCH/);
    assert.throws(()=>storagePath('private','../secret'),/NAME_INVALID/);
    assert.throws(()=>resourceFile('../../secret'),/ID_INVALID/);
    assert.throws(()=>validateArchiveEntries(['database.dump','manifest.json','roles.sql','source.tar','../secret']),/ENTRIES_REFUSED/);
  }finally{await new Promise(resolve=>server.close(resolve));if(!resolve(root).startsWith(resolve(os.tmpdir())+sep+'agouz-resource-test-'))throw Error('CLEANUP_REFUSED');await rm(root,{recursive:true,force:true});}
});
test('Vault recovery preserves identifiers and safely quotes a secret while re-encrypting with the destination key',()=>{
  const sql=vaultRecoverySQL([{id:'11111111-1111-4111-8111-111111111111',name:null,description:'test',created_at:'2026-01-01Z',updated_at:'2026-01-01Z',decrypted_secret:"value'; select 1; --\nعربي"}]);
  assert.match(sql,/value''; select 1;/);assert.match(sql,/vault\._crypto_aead_det_encrypt/);assert.match(sql,/additional:=convert_to\(s.id::text/);
  assert.throws(()=>vaultRecoverySQL([{id:'bad',decrypted_secret:'value'}]),/RECORD_INVALID/);
});
test('writeRecoveryConfig omits live connection secrets while preserving storage reader identity',async()=>{
  const root=await mkdtemp(join(os.tmpdir(),'agouz-recovery-cfg-'));
  const prevDb=process.env.AGOUZ_DATABASE_URL,prevReader=process.env.AGOUZ_STORAGE_READER_JSON,prevToken=process.env.AGOUZ_SETTINGS_READ_TOKEN;
  process.env.AGOUZ_DATABASE_URL='postgres://user:super-secret-db-pass@localhost:5432/db';
  process.env.AGOUZ_STORAGE_READER_JSON=JSON.stringify({project:'srinizbfqozvdqsuvvbc',userId:'u1',email:'reader@example.test',password:'super-secret-reader-pass'});
  process.env.AGOUZ_SETTINGS_READ_TOKEN='sbp_fc_super_secret_token';
  try{
    writeRecoveryConfig(root,{testOnly:true});
    const text=await readFile(join(root,'recovery-config.json'),'utf8');
    assert(!text.includes('super-secret-db-pass'));
    assert(!text.includes('super-secret-reader-pass'));
    assert(!text.includes('sbp_fc_super_secret_token'));
    const parsed=JSON.parse(text);
    assert.equal(parsed.backupConnections.credentialsIncluded,false);
    assert.deepEqual(parsed.backupConnections.storageReader,{project:'srinizbfqozvdqsuvvbc',userId:'u1',email:'reader@example.test'});
  }finally{
    if(prevDb===undefined)delete process.env.AGOUZ_DATABASE_URL;else process.env.AGOUZ_DATABASE_URL=prevDb;
    if(prevReader===undefined)delete process.env.AGOUZ_STORAGE_READER_JSON;else process.env.AGOUZ_STORAGE_READER_JSON=prevReader;
    if(prevToken===undefined)delete process.env.AGOUZ_SETTINGS_READ_TOKEN;else process.env.AGOUZ_SETTINGS_READ_TOKEN=prevToken;
    await rm(root,{recursive:true,force:true});
  }
});
