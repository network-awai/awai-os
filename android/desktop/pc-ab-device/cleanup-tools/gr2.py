import zipfile,sys,re
z=zipfile.ZipFile(sys.argv[1])
for n in z.namelist():
    if n.endswith('.rc') and n.startswith(('VENDOR/','ODM/','PRODUCT/','SYSTEM_EXT/')):
        t=z.read(n).decode(errors='replace')
        for x in re.split(r'\n(?=on |service )',t):
            if re.search(r'amdgpu|ro\.vendor\.graphics=swiftshader|ro\.vendor\.graphics=mesa\b|insecure_adb|ro\.vendor\.graphics\.gpu=amdgpu',x): print('##',n.split('/',1)[1]); print(x.strip()[:700]); print()
