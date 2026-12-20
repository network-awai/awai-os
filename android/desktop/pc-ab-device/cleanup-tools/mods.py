import zipfile,sys,re
for p in sys.argv[1:]:
    z=zipfile.ZipFile(p); N=z.namelist()
    print(p.split('/')[-2])
    print(' nic ko',[n for n in N if re.search(r'/(r8169|r8125|realtek|igc|e1000e?)\.ko$',n)])
    print(' nic fw',len([n for n in N if 'rtl_nic' in n]),[n.split('/')[-1] for n in N if re.search('rtl8125|rtl8168h',n)][:8])
    print(' amdgpu',[n for n in N if n.endswith('/amdgpu.ko')],len([n for n in N if '/amdgpu/' in n]),sorted({re.match(r'[a-z_]+\d*(_\d+)*',n.split('/')[-1])[0] for n in N if '/amdgpu/yellow' in n or '/amdgpu/gc_10_3' in n or '/amdgpu/dcn_3_1' in n})[:12])
    print(' nvme',[n for n in N if n.endswith('/nvme.ko')])
    for n in N:
        if n.endswith('modules.load') : 
            t=z.read(n).decode(); print(' ',n,len(t.split()),[m for m in t.split() if re.search('r8169|realtek|amdgpu|nvme',m)])
        if n.endswith('modules.blocklist') or n.endswith('modules.softdep'): print(' ',n,z.read(n).decode()[:300])
