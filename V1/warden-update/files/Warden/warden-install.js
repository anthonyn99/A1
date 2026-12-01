/* Build the desktop Launcher from one immutable GitHub revision. */
(function (root) {
  'use strict';

  const _crcTable=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=(c&1)?(0xEDB88320^(c>>>1)):(c>>>1);t[n]=c>>>0;}return t;})();
  function _crc32(u8){let c=0xFFFFFFFF;for(let i=0;i<u8.length;i++)c=_crcTable[(c^u8[i])&0xFF]^(c>>>8);return (c^0xFFFFFFFF)>>>0;}

  // Minimal ZIP (no compression). files: [{name, data:Uint8Array}]
  function _buildZip(files){
    const enc=new TextEncoder(), chunks=[], central=[];
    let offset=0;
    const u16=n=>[n&0xFF,(n>>>8)&0xFF];
    const u32=n=>[n&0xFF,(n>>>8)&0xFF,(n>>>16)&0xFF,(n>>>24)&0xFF];
    // Real DOS timestamp — a zeroed one (day 0 / month 0) makes Windows
    // Explorer's built-in "Extract All" balk on some builds.
    const now=new Date();
    const dTime=((now.getHours()&31)<<11)|((now.getMinutes()&63)<<5)|((now.getSeconds()/2)&31);
    const dDate=(((now.getFullYear()-1980)&127)<<9)|(((now.getMonth()+1)&15)<<5)|(now.getDate()&31);
    for(const f of files){
      const name=enc.encode(f.name), data=f.data, crc=_crc32(data), size=data.length;
      const lh=new Uint8Array([].concat(
        u32(0x04034b50),u16(20),u16(0x0800),u16(0),u16(dTime),u16(dDate),
        u32(crc),u32(size),u32(size),u16(name.length),u16(0)));
      chunks.push(lh,name,data);
      central.push(new Uint8Array([].concat(
        u32(0x02014b50),u16(20),u16(20),u16(0x0800),u16(0),u16(dTime),u16(dDate),
        u32(crc),u32(size),u32(size),u16(name.length),u16(0),u16(0),u16(0),u16(0),u32(0),
        u32(offset))), name);
      offset+=lh.length+name.length+data.length;
    }
    const cdStart=offset; let cdSize=0;
    for(const c of central){ chunks.push(c); cdSize+=c.length; }
    chunks.push(new Uint8Array([].concat(
      u32(0x06054b50),u16(0),u16(0),u16(central.length/2),u16(central.length/2),
      u32(cdSize),u32(cdStart),u16(0))));
    return new Blob(chunks,{type:'application/zip'});
  }

  async function get(fetchFile, url) {
    const response = await fetchFile(url, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error('GitHub returned HTTP ' + response.status);
    return response;
  }

  function isRuntimeFile(path) {
    const parts = path.split('/');
    return parts.every(part => part && part[0] !== '.' && !/[\\:\x00-\x1f]/.test(part)) &&
      !['workers', 'tests', 'docs', 'tools', 'node_modules'].includes(parts[0]) && path !== 'warden-install.js' &&
      !/\.test\.[cm]?js$/i.test(path) &&
      !/(^|\/)(?:package(?:-lock)?\.json|[^/]+\.md)$/i.test(path);
  }

  async function packageLauncher({ repo, ref, dir }, fetchFile = fetch) {
    const api = 'https://api.github.com/repos/' + repo;
    const commit = await (await get(fetchFile, api + '/commits/' + encodeURIComponent(ref))).json();
    const sha = commit.sha;
    const treeSha = commit.commit?.tree?.sha;
    if (!/^[0-9a-f]{40}$/.test(sha) || !/^[0-9a-f]{40}$/.test(treeSha)) {
      throw new Error('GitHub did not return a valid revision.');
    }
    const listing = await (await get(fetchFile, api + '/git/trees/' + treeSha + '?recursive=1')).json();
    if (listing.truncated || !Array.isArray(listing.tree)) throw new Error('Incomplete GitHub file list.');
    const prefix = dir + '/';
    const paths = listing.tree
      .filter(entry => entry.type === 'blob' && entry.mode !== '120000' && entry.path.startsWith(prefix))
      .map(entry => entry.path.slice(prefix.length))
      .filter(isRuntimeFile);
    if (!paths.includes('manifest.json')) throw new Error('The selected revision has no extension manifest.');

    const base = 'https://raw.githubusercontent.com/' + repo + '/' + sha + '/';
    const files = [];
    // Limit parallel reads so GitHub does not receive the whole package as a burst.
    for (let i = 0; i < paths.length; i += 8) {
      files.push(...await Promise.all(paths.slice(i, i + 8).map(async path => {
        const name = prefix + path;
        const url = base + name.split('/').map(encodeURIComponent).join('/');
        return { name, data: new Uint8Array(await (await get(fetchFile, url)).arrayBuffer()) };
      })));
    }
    const manifest = JSON.parse(new TextDecoder().decode(files.find(file => file.name === prefix + 'manifest.json').data));
    const required = [
      manifest.background?.service_worker, manifest.action?.default_popup,
      ...Object.values(manifest.icons || {}), ...Object.values(manifest.action?.default_icon || {}),
      ...(manifest.content_scripts || []).flatMap(entry => [...(entry.js || []), ...(entry.css || [])])
    ];
    if (manifest.manifest_version !== 3 || !manifest.version || required.some(path => !paths.includes(path))) {
      throw new Error('The extension manifest or its files are incomplete.');
    }
    return { zip: _buildZip(files), version: manifest.version, sha: sha.slice(0, 8) };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { packageLauncher };
  if (!root.document) return;

  function _vToast(msg){
    const t=document.getElementById('kc-toast'); if(!t)return;
    const orig=t.textContent; t.textContent=msg; t.classList.add('show');
    setTimeout(()=>{t.classList.remove('show'); setTimeout(()=>{t.textContent=orig;},260);},2400);
  }

  function _browserInfo(){
    const ua=navigator.userAgent;
    if (/Android|iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return {name:'this device', url:'', unsupported:true};
    if(navigator.brave) return {name:'Brave', url:'brave://extensions'};
    if(/Edg\//.test(ua)) return {name:'Edge', url:'edge://extensions'};
    if(/OPR\//.test(ua)) return {name:'Opera', url:'opera://extensions'};
    if(/Firefox\//.test(ua)) return {name:'Firefox', url:'', unsupported:true};
    if (/Safari\//.test(ua) && !/Chrome\//.test(ua)) return {name:'Safari', url:'', unsupported:true};
    return {name:'Chrome', url:'chrome://extensions'};
  }

  const el = id => document.getElementById('kc-warden-' + id);
  root.kcOpenWardenSetup = function () {
    const info = _browserInfo();
    el('browser').textContent = info.name;
    el('exturl').textContent = info.url;
    el('ff').style.display = info.unsupported ? 'block' : 'none';
    el('steps').hidden = !!info.unsupported;
    el('setup').style.display = 'flex';
    if (!info.unsupported) root.kcDownloadWarden(el('download'));
  };
  root.kcCloseWardenSetup = function () { el('setup').style.display = 'none'; };
  root.kcCopyExtUrl = function () {
    (navigator.clipboard?.writeText(el('exturl').textContent) || Promise.reject())
      .then(() => _vToast('Copied. Paste it into a new tab.'))
      .catch(() => _vToast('Copy failed. Type the address into a new tab.'));
  };
  root.kcDownloadWarden = async function (button) {
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = 'Preparing download…';
    const status = el('pkg');
    status.style.display = 'block';
    status.textContent = 'Checking GitHub for the latest Warden Launcher.';
    try {
      const { zip, version, sha } = await packageLauncher(root.WARDEN_CONFIG.launcherRepo);
      const url = URL.createObjectURL(zip);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'Warden-Launcher-' + version + '-' + sha + '.zip';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      status.textContent = 'Download ready. Version ' + version + ' · ' + sha;
      button.textContent = 'Download again';
    } catch (error) {
      console.warn('Warden Launcher download failed', error);
      status.textContent = 'The latest files could not be downloaded. Try again.';
      button.textContent = 'Retry download';
    } finally {
      button.disabled = false;
    }
  };
})(globalThis);
