import sys,zipfile,io
for p in sys.argv[1:]:
    z=zipfile.ZipFile(p); bp=z.read('SYSTEM/build.prop').decode()
    inc=[l for l in bp.splitlines() if l.startswith('ro.build.version.incremental')]
    n=[x for x in z.namelist() if x.endswith('LineageSetupWizard.apk') and 'priv-app' in x]
    r=''
    for x in n:
        a=zipfile.ZipFile(io.BytesIO(z.read(x))); names=a.namelist()
        ars=a.read('resources.arsc'); dex=b''.join(a.read(d) for d in names if d.endswith('.dex'))
        f=lambda s:(s.encode() in ars or s.encode('utf-16le') in ars)
        r+=f"awai_welcome={f('awai_welcome') or any('awai_welcome' in k for k in names)} 'Welcome to'={f('Welcome to')} 'LineageOS'={f('LineageOS')} 'Awai OS'={f('Awai OS')}"
    sel=[x for x in z.namelist() if 'selinux' in x.lower() and x.endswith('vendor_sepolicy.cil')]
    print(p.split('/')[-2],inc,r)
