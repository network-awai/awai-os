import sys,struct,hashlib,subprocess,glob,os
E=sys.argv[1]; isos=sys.argv[2:]
want={'EFI':'p1','super':'p2','persist':'p4','firmware':'p6','vendor_boot_a':'p7','vendor_boot_b':'p8','boot_a':'p9','boot_b':'p10'}
nv={k:open(f'{E}/nvme0n1{v}.sig','rb').read(131072) for k,v in want.items()}
for k,v in nv.items(): print('NVME',k,hashlib.sha256(v).hexdigest()[:16],'zero' if not any(v) else v[:8])
for x in ('p3','p5','p11'):
    d=open(f'{E}/nvme0n1{x}.sig','rb').read(); print('NVME',x,'zero' if not any(d) else d[:8])
for iso in isos:
    off=None
    bt=subprocess.Popen(['bsdtar','-xOf',iso,'awai/awai-pc-install.img.zst'],stdout=subprocess.PIPE)
    z=subprocess.Popen(['zstd','-q','-dc'],stdin=bt.stdout,stdout=subprocess.PIPE)
    f=z.stdout
    def rd(n):
        b=b''
        while len(b)<n:
            c=f.read(n-len(b))
            if not c: break
            b+=c
        return b
    pos=0; hd=rd(34*512); pos=len(hd)
    n=struct.unpack('<I',hd[512+80:512+84])[0]; sz=struct.unpack('<I',hd[512+84:512+88])[0]; st=struct.unpack('<Q',hd[512+72:512+80])[0]
    P={}
    for i in range(n):
        e=hd[st*512+i*sz:st*512+i*sz+sz]
        if len(e)<128 or not any(e[:16]): continue
        P[e[56:128].decode('utf-16le').rstrip('\0')]=struct.unpack('<QQ',e[32:48])
    todo=sorted((P[k][0]*512,k) for k in want if k in P)
    res=[]
    for o,k in todo:
        while pos<o:
            c=f.read(min(8<<20,o-pos))
            if not c: break
            pos+=len(c)
        b=rd(131072); pos+=len(b)
        res.append(f"{k}={'SAME' if b==nv[k] else 'diff'}")
    z.kill(); bt.kill()
    print(os.path.basename(iso),' '.join(res),flush=True)
