// Run from the Fate UI checkout after installing the frozen dependencies.
// xvfb-run -a node packaged-home.cjs /path/to/old/fate-ui /path/to/new/fate-ui 6
// Append --steady to measure another 24 seconds at rest after the first ten seconds.
// Pass --long in place of --steady for two additional 30-second samples (94 seconds total).
// Only use trusted local Electron executables. The two arguments run as the caller.
const path = require('node:path');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const { performance } = require('node:perf_hooks');
const { setTimeout: pause } = require('node:timers/promises');
const os = require('node:os');
const { _electron: electron, expect } = createRequire(path.resolve('package.json'))('@playwright/test');
const [before, after, count = '6'] = process.argv.slice(2);
if (!before || !after || process.platform !== 'linux' || !/^[1-9]\d?$/.test(count)) {
  throw Error('Use Linux and pass two executable paths plus the number of pairs to measure.');
}
async function sample(app) {
  const stamp = performance.now();
  const metrics = await app.evaluate(({ app }) => app.getAppMetrics());
  const rows = await Promise.all(metrics.map(async x => {
    if (!Number.isSafeInteger(x.pid) || x.pid < 1) throw Error('No process ID');
    const raw = await fs.readFile('/proc/' + x.pid + '/smaps_rollup', 'utf8');
    const readK = key => Number(new RegExp('^' + key + ':\\s+(\\d+) kB','m').exec(raw)?.[1]);
    const pss = readK('Pss') * 1024;
    const uss = (readK('Private_Clean') + readK('Private_Dirty')) * 1024;
    if (![pss, uss, x.cpu.cumulativeCPUUsage].every(Number.isFinite)) throw Error('Missing CPU or memory sample for ' + x.type);
    return { identity: x.pid + '-' + x.creationTime, type: x.type, pss, uss,
      cpu: x.cpu.cumulativeCPUUsage * 1000, wakes: x.cpu.idleWakeupsPerSecond };
  }));
  return { stamp, rows };
}
async function run(side, executable, iteration) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fate-home-benchmark-'));
  const env = { HOME:root, USERPROFILE:root, APPDATA:root, LOCALAPPDATA:root, TMPDIR:root,
    XDG_CONFIG_HOME:path.join(root,'config'), XDG_DATA_HOME:path.join(root,'share'),
    XDG_CACHE_HOME:path.join(root,'cache'), PI_CODING_AGENT_DIR:path.join(root,'agent'),
    FATE_GUI_DATA_DIR:path.join(root,'data'), FATE_NEW_INSTANCE:'1', PI_OFFLINE:'1',
    VITE_DEV_SERVER_URL:'', GIT_CONFIG_NOSYSTEM:'1' };
  for (const key of ['PATH','SHELL','LANG','DISPLAY','XAUTHORITY']) if (process.env[key]) env[key]=process.env[key];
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
    const bounds=await p.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio]);
    await pause(2000);
    const a=await sample(app);
    await pause(8000);
    const b=await sample(app);
    expect(errors).toEqual([]);
    expect(a.rows.map(r=>r.identity).sort()).toEqual(b.rows.map(r=>r.identity).sort());
    const total=(s,k)=>s.rows.reduce((n,x)=>n+x[k],0);
    const idleCpuMs=total(b,'cpu')-total(a,'cpu');
    const idleMs=b.stamp-a.stamp;
    const result={side,iteration,readyMs,bounds,processes:b.rows.length,idleMs,idleCpuMs,
      corePercent:100*idleCpuMs/idleMs,pss:total(b,'pss'),uss:total(b,'uss'),wakeupsPerSec:total(b,'wakes'),
      members:b.rows.map(r=>({type:r.type, cpuMs:r.cpu-a.rows.find(v=>v.identity===r.identity).cpu,pss:r.pss,uss:r.uss}))};
    if (['--steady','--long'].includes(process.argv[5])) {
      await pause(24000);
      const c=await sample(app);
      expect(c.rows.map(r=>r.identity).sort()).toEqual(b.rows.map(r=>r.identity).sort());
      const elapsed=c.stamp-b.stamp, cpu=total(c,'cpu')-total(b,'cpu');
      result.steady={idleMs:elapsed,idleCpuMs:cpu,corePercent:100*cpu/elapsed,
        pss:total(c,'pss'),uss:total(c,'uss'),
        members:c.rows.map(r=>({type:r.type,cpuMs:r.cpu-b.rows.find(v=>v.identity===r.identity).cpu,pss:r.pss,uss:r.uss})),
        screen:await p.evaluate(()=>({focused:document.hasFocus(),composerFocused:document.activeElement?.id==='pi-composer',
          animations:document.getAnimations().filter(a=>a.playState==='running').length}))};
      if (process.argv[5] === '--long') {
        result.followup=[];
        let previous=c;
        for(let j=1;j<=2;j++) {
          await pause(30000);
          const next=await sample(app);
          expect(next.rows.map(r=>r.identity).sort()).toEqual(previous.rows.map(r=>r.identity).sort());
          const idleMs=next.stamp-previous.stamp, idleCpuMs=total(next,'cpu')-total(previous,'cpu');
          result.followup.push({idleMs,idleCpuMs,corePercent:100*idleCpuMs/idleMs,pss:total(next,'pss'),uss:total(next,'uss'),
            members:next.rows.map(r=>({type:r.type,cpuMs:r.cpu-previous.rows.find(v=>v.identity===r.identity).cpu,pss:r.pss,uss:r.uss}))});
          previous=next;
        }
        expect(await p.evaluate(()=>document.hasFocus() && document.activeElement?.id==='pi-composer')).toBe(true);
      }
      expect(errors).toEqual([]);
    }
    console.log('FATE_PACKAGED_HOME',JSON.stringify(result));
  } finally {
    if (app) await app.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  }
}
(async()=>{
  const pairs=[['before',before],['after',after]];
  for (let n=1;n<=Number(count);n++) {
    for (const [side,exe] of pairs) await run(side,exe,n);
    pairs.reverse();
  }
})().catch(e=>{console.error(e);process.exitCode=1});
