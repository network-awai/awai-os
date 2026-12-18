#!/usr/bin/env python3
"""Release-only rule for medical use of Murakumo (PHI rule, item 5).

A debug build turns on WebView devtools (CDP, wry main_pipe.rs:254, cfg(debug_assertions)) and copies
console.* into logcat (wry RustWebChromeClient.kt:462 through Logger, gated by BuildConfig.DEBUG). Only a
release build may be handed to karute or any other medical caller.

  check-release.py --source                       the release configuration in this checkout
  check-release.py --apk APK                       a built APK: not debuggable, not testOnly, no devtools
                                                   code in the Rust library, native libraries as pinned
  check-release.py --desktop-apk APK               the inference release APK for ARM64 and x86_64,
                                                   with both ABI libraries and a Store size/SHA receipt
  check-release.py --no-internet APK               the inference app's merged manifest (any build type)
                                                   requests no INTERNET
  check-release.py --merged-manifest XML           the same on Gradle's merged AndroidManifest.xml
  check-release.py --catalog RAW [--assets DIR]    a Store catalog: every medical package it lists must
                                                   point at an APK that passes --apk (DIR holds the assets)

Exit status 1 on any failure. Nothing is installed, signed or published.
"""
import hashlib,json,pathlib,re,struct,subprocess,sys,zipfile
app=pathlib.Path(__file__).resolve().parents[1]
NET_PACKAGE='network.awai.murakumo.net'
net_app=app.parent/'murakumo-net'
# Release-only in a Store catalog: the medical caller, the inference app and Murakumo Net (Dev review #430).
MEDICAL={'network.awai.murakumo','network.itonami.karute',NET_PACKAGE}
REVIEWED={'tauri':'3.0.0-alpha.6','wry':'0.57.2','tauri-runtime-wry':'3.0.0-alpha.6'}
DEBUGGABLE,TEST_ONLY,ALLOW_BACKUP,NAME=0x0101000f,0x01010272,0x01010280,0x01010003
# The inference app (prompts, possibly PHI) must not hold these: Android then refuses its sockets.
INFERENCE_PACKAGE='network.awai.murakumo'
NETWORK_PERMISSIONS={'android.permission.INTERNET'}
DESKTOP_ABI_MACHINES={'arm64-v8a':183,'x86_64':62}
INFERENCE_LIBRARY='libmurakumo_app_lib.so'
MAX_STORE_APK_BYTES=64 * 1024 * 1024
EXPECTED_MURAKUMO_DESCRIPTOR={
 'schema':'kotoba.app.client-runtime.v1',
 'target':'browser',
 'profile':'trusted-page-v1',
 'entry':'index.html',
 'local-state':{'adapter':'memory','schema':'awai.murakumo.view.v1','version':1},
 'workers':[],
 'operations':[],
}
EXPECTED_BROKER_OPS={'MODELS_LIST':'inference.models.list','LOADED_MODELS_LIST':'inference.models.loaded','MODEL_UNLOAD':'inference.model.unload','GENERATE':'inference.generate'}
EXPECTED_PLUGIN_ACTIONS={'cancel','catalog','generate','generate-via-broker','import','load','open-net','release','status','usage'}
VM_META_KEY_RE=re.compile(r'^(?:vm|vm[-_]|broker|vulkan|ollama|accelerator|uds|binder|runtime[-_]backend)',re.I)

def _strip_c_comments(text:str)->str:
 return re.sub(r'//[^\n]*','',re.sub(r'/\*[\s\S]*?\*/','',text))

def _vm_meta_keys(value,prefix=''):
 hits=[]
 if isinstance(value,dict):
  for k,v in value.items():
   p=f'{prefix}.{k}' if prefix else k
   if VM_META_KEY_RE.match(k):hits.append(p)
   hits.extend(_vm_meta_keys(v,p))
 elif isinstance(value,list):
  for i,item in enumerate(value):hits.extend(_vm_meta_keys(item,f'{prefix}[{i}]'))
 return hits

def descriptor_scope_failures(base=app,repo_root=None)->list:
 """Fail-closed AWAI-4309 §2 check: git-tracked app-descriptor.json, dist bundle,
 host IPC operations, and packages/awai-inference-broker operation scopes."""
 f=[]
 desc_path=base/'app-descriptor.json'
 if not desc_path.is_file():
  return ['app-descriptor.json: missing canonical git-tracked descriptor (G1 FAIL)']
 try:desc=json.loads(desc_path.read_text(encoding='utf-8'))
 except Exception as exc:return [f'app-descriptor.json: invalid JSON ({exc})']
 if not isinstance(desc,dict):
  return ['app-descriptor.json: root must be a JSON object']
 vm_keys=_vm_meta_keys(desc)
 if vm_keys:f.append(f'app-descriptor.json: VM metadata forbidden in closed client-runtime.v1 ({", ".join(vm_keys)})')
 if desc!=EXPECTED_MURAKUMO_DESCRIPTOR:
  f.append('app-descriptor.json: drifted from closed-world offline kotoba.app.client-runtime.v1 contract (operations: [])')
 dist_dir=base/'dist'
 if dist_dir.is_dir():
  for name in ('app-descriptor.json','descriptor.json'):
   p=dist_dir/name
   if not p.is_file():f.append(f'dist/{name}: missing from shipping bundle')
   else:
    try:
     if json.loads(p.read_text(encoding='utf-8'))!=desc:f.append(f'dist/{name}: drifted from apps/murakumo/app-descriptor.json')
    except Exception as exc:f.append(f'dist/{name}: invalid JSON ({exc})')
 plugin_path=base/'src-tauri/gen/android/app/src/main/java/network/awai/murakumo/InferencePlugin.kt'
 if plugin_path.is_file():
  clean=_strip_c_comments(plugin_path.read_text(encoding='utf-8'))
  actions=set(re.findall(r'action\s*==\s*"([a-z0-9-]+)"',clean))
  m_set=re.search(r'action\s*!in\s*setOf\s*\(([^)]+)\)',clean)
  if m_set:actions.update(re.findall(r'"([a-z0-9-]+)"',m_set.group(1)))
  if actions!=EXPECTED_PLUGIN_ACTIONS:
   f.append(f'InferencePlugin.kt: host operation allowlist drift (got {sorted(actions)})')
 root=repo_root or (base.parents[1] if len(base.parents)>1 and (base.parents[1]/'packages/awai-inference-broker').is_dir() else app.parents[1])
 broker_op_path=root/'packages/awai-inference-broker/android/src/network/awai/inference/broker/InferenceOperation.java'
 bridge_path=base/'src-tauri/gen/android/app/src/main/java/network/awai/murakumo/BinderBrokerBridge.kt'
 if not broker_op_path.is_file():
  f.append('InferenceOperation.java: missing broker operation scope contract')
 else:
  broker_ops=dict(re.findall(r'\b([A-Z][A-Z0-9_]*)\s*\(\s*"([^"]+)"\s*\)',_strip_c_comments(broker_op_path.read_text(encoding='utf-8'))))
  if broker_ops!=EXPECTED_BROKER_OPS:
   f.append(f'InferenceOperation.java: broker operation scope drift (got {broker_ops})')
  if bridge_path.is_file():
   bridge_clean=_strip_c_comments(bridge_path.read_text(encoding='utf-8'))
   bridge_refs=set(re.findall(r'InferenceOperation\.([A-Z][A-Z0-9_]*)\.wireName',bridge_clean))
   if bridge_refs!=set(broker_ops.keys()):
    f.append(f'BinderBrokerBridge.kt: broker operation refs drift (bridge={sorted(bridge_refs)}, broker={sorted(broker_ops.keys())})')
 return f

def source_failures(base=app,inference=True,repo_root=None)->list:
 f=[]
 gradle=(base/'src-tauri/gen/android/app/build.gradle.kts').read_text()
 m=re.search(r'getByName\("release"\)\s*\{(.*?)\n        \}',gradle,re.S)
 if not m:f.append('gradle: no release buildType')
 elif re.search(r'is(?:Jni)?Debuggable\s*=\s*true|isTestOnly|debuggable\s*true',m.group(1)):f.append('gradle: release buildType is debuggable')
 if inference and (not re.search(r'manifestPlaceholders\["usesCleartextTraffic"\]\s*=\s*"false"',gradle) or 'manifestPlaceholders["usesCleartextTraffic"] = "true"' in gradle):
  f.append('gradle: usesCleartextTraffic is not false')
 manifest=(base/'src-tauri/gen/android/app/src/main/AndroidManifest.xml').read_text()
 if re.search(r'android:(?:debuggable|testOnly)\s*=\s*"true"',manifest):f.append('manifest: debuggable or testOnly')
 for p in (NETWORK_PERMISSIONS if inference else ()):
  if re.search(r'<uses-permission(?:-sdk-23)?\s+android:name="%s"'%re.escape(p),manifest):f.append(f'manifest: requests {p} (the inference app must not reach the network)')
 if inference and re.search(r'tools:node="(?:merge|replace)"[^>]*INTERNET|INTERNET[^>]*tools:node',manifest):f.append('manifest: INTERNET through a tools:node rule')
 if inference and not re.search(r'android:allowBackup\s*=\s*"false"',manifest):f.append('manifest: allowBackup is not false (generated images and models must stay out of backup)')
 cargo=(base/'src-tauri/Cargo.toml').read_text()
 if 'devtools' in cargo:f.append('Cargo.toml: devtools feature (keeps CDP on in release)')
 conf=json.loads((base/'src-tauri/tauri.conf.json').read_text())
 if any(w.get('devtools') for w in conf.get('app',{}).get('windows',[])):f.append('tauri.conf.json: devtools window')
 lock=(base/'src-tauri/Cargo.lock').read_text()
 for name,version in REVIEWED.items():
  if not re.search(r'name = "%s"\nversion = "%s"\n'%(re.escape(name),re.escape(version)),lock):
   f.append(f'Cargo.lock: {name} is not the reviewed {version} (re-check its devtools and console gates)')
 java=base/'src-tauri/gen/android/app/src/main/java'
 for p in java.rglob('*'):
  if p.suffix in('.kt','.java') and 'setWebContentsDebuggingEnabled' in p.read_text():f.append(f'{p.name}: enables WebView debugging')
 if inference:
  f+=descriptor_scope_failures(base,repo_root=repo_root)
 return f

def axml_elements(data:bytes):
 """Start elements of a binary AndroidManifest.xml: [(name, {attribute: value})]. An attribute is keyed
 by its Android resource id when it has one, else by its name; a value is its string or (type, data)."""
 strings=[];resmap=[];pos=8;out=[]
 while pos<len(data):
  ctype,hsize,size=struct.unpack_from('<HHI',data,pos)
  if ctype==0x0001:  # string pool
   count,_,flag,sstart,_=struct.unpack_from('<IIIII',data,pos+8);utf8=flag&0x100
   offs=struct.unpack_from('<%dI'%count,data,pos+hsize);base=pos+sstart
   for o in offs:
    p=base+o
    if utf8:
     n=data[p];p+=2 if n&0x80 else 1;n=data[p];p+=1
     if n&0x80:n=((n&0x7f)<<8)|data[p];p+=1
     strings.append(data[p:p+n].decode('utf-8','replace'))
    else:
     n,=struct.unpack_from('<H',data,p);p+=2
     if n&0x8000:n=((n&0x7fff)<<16)|struct.unpack_from('<H',data,p)[0];p+=2
     strings.append(data[p:p+2*n].decode('utf-16le','replace'))
  elif ctype==0x0180:resmap=list(struct.unpack_from('<%dI'%((size-hsize)//4),data,pos+hsize))
  elif ctype==0x0102:
   _,name,astart,asize,acount=struct.unpack_from('<IIHHH',data,pos+16);attrs={}
   for i in range(acount):
    a=pos+16+astart+i*asize;_,aname,raw,_,_,dtype,value=struct.unpack_from('<IIIHBBI',data,a)
    key=resmap[aname] if aname<len(resmap) and resmap[aname] else strings[aname]
    attrs[key]=strings[raw] if raw!=0xffffffff else strings[value] if dtype==0x03 else (dtype,value)
   out.append((strings[name],attrs))
  pos+=size if ctype!=0x0003 else hsize
 return out

def axml_application_flags(data:bytes)->dict:
 """debuggable / testOnly / allowBackup on <application> in a binary AndroidManifest.xml."""
 flags={}
 for name,attrs in axml_elements(data):
  if name!='application':continue
  for rid,key in((DEBUGGABLE,'debuggable'),(TEST_ONLY,'testOnly'),(ALLOW_BACKUP,'allowBackup')):
   v=attrs.get(rid)
   if v is not None:flags[key]=isinstance(v,tuple) and v[0]==0x12 and v[1]!=0
 return flags

def axml_package_and_permissions(data:bytes):
 """The package name and the requested permissions (uses-permission, uses-permission-sdk-23)."""
 package=None;perms=set()
 for name,attrs in axml_elements(data):
  if name=='manifest':package=attrs.get('package')
  if name in('uses-permission','uses-permission-sdk-23') and isinstance(attrs.get(NAME),str):perms.add(attrs[NAME])
 return package,perms

def no_network_failures(manifest:bytes,package=INFERENCE_PACKAGE)->list:
 """The merged manifest of the inference app requests no network permission."""
 pkg,perms=axml_package_and_permissions(manifest)
 if pkg!=package:return []
 bad=sorted(perms&NETWORK_PERMISSIONS)
 return [f'{pkg} requests {p} (the inference app must not reach the network)' for p in bad]

def merged_manifest_failures(xml_path:pathlib.Path)->list:
 """The same check on Gradle's merged manifest (app/build/intermediates/merged_manifest/<variant>/…)."""
 import xml.etree.ElementTree as ET
 A='{http://schemas.android.com/apk/res/android}';root=ET.parse(xml_path).getroot()
 if root.get('package') not in(None,INFERENCE_PACKAGE):return []
 perms={e.get(A+'name') for e in root.iter() if e.tag in('uses-permission','uses-permission-sdk-23')}
 f=[f'merged manifest requests {p} (the inference app must not reach the network)' for p in sorted(perms&NETWORK_PERMISSIONS)]
 app=root.find('application')
 if app is None or app.get(A+'allowBackup')!='false':f.append('merged manifest: allowBackup is not false (generated images and models must stay out of backup)')
 return f

def elf_problem(data, machine):
    """Why these bytes are not a complete 64-bit shared object for the machine, or None.

    The Rust library has no SHA-256 pin, so its structure has to show that it is whole: the program
    and section header tables and all they point at must lie inside the file. The linker writes the
    section header table last, so a file cut at any byte fails.
    """
    if (len(data) < 64 or data[:7] != b'\x7fELF\x02\x01\x01'
            or struct.unpack_from('<H', data, 18)[0] != machine):
        return 'incorrect 64-bit ELF architecture'
    phoff, shoff = struct.unpack_from('<QQ', data, 32)
    ehsize, phentsize, phnum, shentsize, shnum = struct.unpack_from('<HHHHH', data, 52)
    if struct.unpack_from('<H', data, 16)[0] != 3 or (ehsize, phentsize, shentsize) != (64, 56, 64):
        return 'not an ELF shared object'
    if not phnum or not shnum or phoff + phnum * 56 > len(data) or shoff + shnum * 64 > len(data):
        return 'truncated ELF (header tables)'
    executable = False
    for at in range(phoff, phoff + phnum * 56, 56):
        kind, flags, offset, _, _, filesz = struct.unpack_from('<IIQQQQ', data, at)
        if offset + filesz > len(data):
            return 'truncated ELF (segment)'
        executable |= kind == 1 and bool(flags & 1) and filesz > 0
    for at in range(shoff, shoff + shnum * 64, 64):
        kind, _, _, offset, size = struct.unpack_from('<IQQQQ', data, at + 4)
        if kind != 8 and offset + size > len(data):  # SHT_NOBITS has no bytes in the file
            return 'truncated ELF (section)'
    return None if executable else 'no executable load segment'

def desktop_native_failures(apk, archive, libraries):
    failures = []
    if apk.stat().st_size > MAX_STORE_APK_BYTES:
        failures.append('APK exceeds the 64 MiB Store limit')
    if len(libraries) != len(set(libraries)):
        failures.append('APK has duplicate native libraries')
    if {name.split('/')[1] for name in libraries} != set(DESKTOP_ABI_MACHINES):
        failures.append('APK must contain exactly arm64-v8a and x86_64 libraries')
    for abi, machine in DESKTOP_ABI_MACHINES.items():
        if f'lib/{abi}/{INFERENCE_LIBRARY}' not in libraries:
            failures.append(f'{abi}: missing {INFERENCE_LIBRARY}')
        for name in libraries:
            if not name.startswith(f'lib/{abi}/'):
                continue
            problem = elf_problem(archive.read(name), machine)
            if problem:
                failures.append(f'{name}: {problem}')
    return failures

def apk_failures(apk:pathlib.Path,check_pins=True,*,expected_package=None,require_desktop=False)->list:
 f=[]
 with zipfile.ZipFile(apk) as z:
  manifest=z.read('AndroidManifest.xml');flags=axml_application_flags(manifest);pkg,_=axml_package_and_permissions(manifest)
  if expected_package is not None and pkg!=expected_package:f.append(f'APK package {pkg} does not match {expected_package}')
  f+=no_network_failures(manifest)
  libs=[n for n in z.namelist() if re.fullmatch(r'lib/[^/]+/[^/]+\.so',n)]
  if require_desktop:f+=desktop_native_failures(apk,z,libs)
  if pkg==NET_PACKAGE:
   check_pins=False  # no native engine: only its Rust app library
   f+=[f'{n}: Murakumo Net carries no native library but its Rust app library' for n in libs if not n.endswith('/libmurakumo_net_app_lib.so')]
  if flags.get('debuggable'):f.append('APK is debuggable (debug build: devtools and console forwarding on)')
  if flags.get('testOnly'):f.append('APK is testOnly')
  if pkg==INFERENCE_PACKAGE and flags.get('allowBackup') is not False:f.append('APK allows backup (generated images and models must stay out of backup)')
  for n in z.namelist():
   if re.fullmatch(r'lib/[^/]+/libmurakumo(?:_net)?_app_lib\.so',n) and b'setWebContentsDebuggingEnabled' in z.read(n):
    f.append(f'{n}: WebView devtools code is compiled in (debug_assertions or the devtools feature)')
 if check_pins:
  r=subprocess.run([sys.executable,str(app/'scripts/verify-native-pins.py'),'--apk',str(apk)],capture_output=True,text=True)
  if r.returncode:f+=[l[5:] for l in r.stdout.splitlines() if l.startswith('FAIL ')] or ['native pins: verification failed']
 return f

def catalog_failures(raw,assets=None)->list:
 f=[];catalog=json.loads(raw.read_text())
 for entry in catalog.get('apps',[]):
  if entry.get('id') not in MEDICAL:continue
  android=[a for a in entry.get('artifacts',[]) if a.get('platform')=='android' or a.get('kind')=='apk']
  if not android:f.append(f"{entry['id']}: missing Android APK")
  for art in android:
   if art.get('platform')!='android' or art.get('kind')!='apk':
    f.append(f"{entry['id']}: Android artifact must be an APK");continue
   apk=(assets or raw.parent)/art['asset']
   if not apk.is_file():f.append(f"{entry['id']}: {art['asset']} not found, cannot prove it is a release build");continue
   f+=[f"{entry['id']}: {x}" for x in apk_failures(apk,expected_package=entry['id'])]
 return f

def main(argv):
 if argv==['--source']:failures=source_failures()+[f'murakumo-net: {x}' for x in source_failures(net_app,inference=False)]
 elif len(argv)==2 and argv[0]=='--apk':failures=apk_failures(pathlib.Path(argv[1]))
 elif len(argv)==2 and argv[0]=='--desktop-apk':
  apk=pathlib.Path(argv[1])
  failures=apk_failures(apk,expected_package=INFERENCE_PACKAGE,require_desktop=True)
  if not failures:
   print(json.dumps({'package':INFERENCE_PACKAGE,'abis':sorted(DESKTOP_ABI_MACHINES),
                     'bytes':apk.stat().st_size,'sha256':hashlib.sha256(apk.read_bytes()).hexdigest()}))
   return 0
 elif len(argv)==2 and argv[0]=='--no-internet':
  # Any build type (the operator lane builds debug): only the network permission check.
  with zipfile.ZipFile(argv[1]) as z:m=z.read('AndroidManifest.xml')
  pkg,_=axml_package_and_permissions(m);failures=no_network_failures(m) if pkg==INFERENCE_PACKAGE else [f'not the inference app: {pkg}']
 elif len(argv)==2 and argv[0]=='--merged-manifest':failures=merged_manifest_failures(pathlib.Path(argv[1]))
 elif argv[:1]==['--catalog'] and len(argv) in(2,4):failures=catalog_failures(pathlib.Path(argv[1]),pathlib.Path(argv[3]) if len(argv)==4 and argv[2]=='--assets' else None)
 else:raise SystemExit(__doc__)
 for x in failures:print('FAIL',x)
 if not failures:print('release check passed:',' '.join(argv))
 return 1 if failures else 0

if __name__=='__main__':raise SystemExit(main(sys.argv[1:]))
