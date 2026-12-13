// Optional Linux experiment. Run from the installed Fate UI checkout with a trusted local executable.
// xvfb-run -a node cache-probe.cjs /path/to/fate-ui /path/to/fate-ui 6
// Both arguments name the SAME build. This experiment never changes the app or an existing profile.
const path = require('node:path');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const { performance } = require('node:perf_hooks');
const { setTimeout: pause } = require('node:timers/promises');
const os = require('node:os');
const { _electron: electron, expect } = createRequire(path.resolve('package.json'))('@playwright/test');
const [before, after, count = '6'] = process.argv.slice(2);
if (before!==after || !before || !after || process.platform !== 'linux' || !/^[1-9]\d?$/.test(count)) {
  throw Error('Use Linux and pass the same trusted binary twice, then a number of pairs.');
}
let cache;
async function run(side, executable, iteration) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fate-home-benchmark-'));
  const env = { HOME:root, USERPROFILE:root, APPDATA:root, LOCALAPPDATA:root, TMPDIR:root,
    XDG_CONFIG_HOME:path.join(root,'config'), XDG_DATA_HOME:path.join(root,'share'),
    XDG_CACHE_HOME:path.join(root,'cache'), PI_CODING_AGENT_DIR:path.join(root,'agent'),
    FATE_GUI_DATA_DIR:path.join(root,'data'), FATE_NEW_INSTANCE:'1', PI_OFFLINE:'1',
    VITE_DEV_SERVER_URL:'', GIT_CONFIG_NOSYSTEM:'1' };
  for (const key of ['PATH','SHELL','LANG','DISPLAY','XAUTHORITY']) if (process.env[key]) env[key]=process.env[key];
  if(side!=='before')env.NODE_COMPILE_CACHE=cache;
  const start = performance.now();
  const errors=[];
  let app;
  try {
    app = await electron.launch({
      executablePath:path.resolve(executable),
      args:['--user-data-dir='+path.join(root,'chromium'),'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost','--new-instance'],env
    });
    const p = await app.firstWindow();
    p.on('pageerror',err=>errors.push(err.message));
    await app.evaluate(({session})=>session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true})));
    expect(await app.evaluate(({app}) => app.isPackaged)).toBe(true);
    await expect(p.locator('[data-bridge-status="ready"]')).toBeVisible({timeout:45000});
    await expect(p.locator('#pi-composer')).toBeVisible({timeout:45000});
    await p.evaluate(()=>document.fonts.ready.then(()=>undefined));
    const readyMs=performance.now()-start;
    const report=await app.evaluate(({app})=>{
      const metrics=app.getAppMetrics();
      return {node:process.versions.node, cache:Boolean(process.getBuiltinModule?.('node:module')?.getCompileCacheDir?.()),
        children:metrics.length, cpuMs:metrics.reduce((acc,p)=>acc+p.cpu.cumulativeCPUUsage*1000,0)};
    });
    if(!Number.isFinite(report.cpuMs)||report.cpuMs<=0)throw Error('Missing CPU time');
    if(report.cache!==(side!=='before'))throw Error('Unexpected cache configuration');
    if(report.cache && side !== 'before') await app.evaluate((_,allowed)=>{
      const mod=process.getBuiltinModule('node:module');
      if(!mod.getCompileCacheDir()?.startsWith(allowed+'/')) throw Error('Unexpected cache destination');
      mod.flushCompileCache();
    },cache);
    expect(errors).toEqual([]);
    console.log('FATE_CACHE_TEST',JSON.stringify({side,iteration,readyMs,...report}));
  } finally {
    if (app) await app.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  }
}
(async()=>{
  cache=await fs.mkdtemp(path.join(os.tmpdir(),'fate-electron-experiment-'));
  try {
    await run('initial',after,0);
    const entries=await fs.readdir(cache,{recursive:true,withFileTypes:true});
    const files=entries.filter(f=>f.isFile());
    let bytes=0,allocated=0;
    for(const f of files){
      const stat=await fs.stat(path.join(f.parentPath,f.name));
      bytes+=stat.size;
      allocated+=stat.blocks*512;
    }
    console.log('FATE_COMPILE_FILES',JSON.stringify({files:files.length,bytes,allocated}));
    if(!files.length)return;
    const pairs=[['before',before],['after',after]];
    for (let n=1;n<=Number(count);n++) {
      for (const [side,exe] of pairs) await run(side,exe,n);
      pairs.reverse();
    }
  } finally {
    await fs.rm(cache,{recursive:true,force:true,maxRetries:3});
  }
})().catch(e=>{console.error(e);process.exitCode=1});
