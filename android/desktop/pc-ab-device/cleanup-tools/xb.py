import sys,struct,subprocess,os,hashlib
iso,out=sys.argv[1:3]; os.makedirs(out,exist_ok=True)
b=subprocess.Popen(['bsdtar','-xOf',iso,'awai/awai-pc-install.img.zst'],stdout=subprocess.PIPE)
s=subprocess.Popen(['zstd','-q','-dc'],stdin=b.stdout,stdout=subprocess.PIPE).stdout
h=b''
while len(h)<2<<20: h+=s.read((2<<20)-len(h))
n,sz=struct.unpack('<II',h[592:600]); st=struct.unpack('<Q',h[584:592])[0]; P={}
for i in range(n):
    e=h[st*512+i*sz:st*512+i*sz+sz]
    if len(e)>=128 and any(e[:16]): P[e[56:128].decode('utf-16le').rstrip('\0')]=struct.unpack('<QQ',e[32:48])
pos=len(h)
for k,(a,z) in sorted(((k,v) for k,v in P.items() if k in('persist','vendor_boot_a','boot_a')),key=lambda x:x[1]):
    a*=512; L=(z+1)*512-a
    while pos<a:
        c=s.read(min(8<<20,a-pos)); pos+=len(c)
    d=b''
    while len(d)<L:
        c=s.read(min(8<<20,L-len(d)))
        if not c: break
        d+=c
    pos+=len(d); open(f'{out}/{k}.img','wb').write(d); print(k,len(d),hashlib.sha256(d).hexdigest()[:12])
B=open(f'{out}/boot_a.img','rb').read(); assert B[:8]==b'ANDROID!'
ks,rs,osv,hs=struct.unpack('<4I',B[8:24]); hv=struct.unpack('<I',B[40:44])[0]; cmd=B[44:44+1536].split(b'\0')[0]
up=lambda x:(x+4095)//4096*4096
K=B[4096:4096+ks]; R=B[4096+up(ks):4096+up(ks)+rs]
print('boot v',hv,'kernel',ks,'ramdisk',rs,'cmd',cmd)
open(f'{out}/kernel','wb').write(K); open(f'{out}/ramdisk.img','wb').write(R)
V=open(f'{out}/vendor_boot_a.img','rb').read(); assert V[:8]==b'VNDRBOOT'
vv,ps,ka,ra,vrs=struct.unpack('<5I',V[8:28]); vc=V[28:28+2048].split(b'\0')[0]; ta,=struct.unpack('<I',V[2076:2080]); name=V[2080:2096].split(b'\0')[0]; hsz,dsz=struct.unpack('<II',V[2096:2104]); da=struct.unpack('<Q',V[2104:2112])[0]
tsz,tn,tes,bcs=struct.unpack('<4I',V[2112:2128])
u=lambda x:(x+ps-1)//ps*ps
ro=u(hsz); dto=ro+u(vrs); to=dto+u(dsz); bo=to+u(tsz)
print('vendor v',vv,'page',ps,'ramdisks',vrs,'cmd',vc,'entries',tn,'bootconfig',bcs,V[bo:bo+bcs][:600])
for i in range(tn):
    e=V[to+i*tes:to+(i+1)*tes]; rs2,off,typ=struct.unpack('<3I',e[:12]); nm=e[12:44].split(b'\0')[0].decode()
    open(f'{out}/vr{i}-{typ}-{nm or "none"}.img','wb').write(V[ro+off:ro+off+rs2]); print(' frag',i,'type',typ,nm,rs2,V[ro+off:ro+off+4].hex())
