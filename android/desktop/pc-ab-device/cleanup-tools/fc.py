import zipfile,sys,re
for p in sys.argv[1:]:
    z=zipfile.ZipFile(p); N=z.namelist()
    print('==',p.split('/')[-2],[n for n in N if n.endswith('libdrm_upstream_amdgpu.so')])
    for n in N:
        if 'file_contexts' in n and n.startswith(('VENDOR/','ODM/','SYSTEM/etc/selinux','SYSTEM_EXT')):
            for l in z.read(n).decode(errors='replace').splitlines():
                if re.search(r'libdrm|libgallium|mesa|radeon|amdgpu|libLLVM|libelf',l) and not l.startswith('#'): print(' ',n.split('/')[0],l.strip()[:150])
