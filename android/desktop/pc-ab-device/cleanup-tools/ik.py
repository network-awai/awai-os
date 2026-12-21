import subprocess,gzip,zlib,sys,os,re
d=open(os.path.expanduser('~/awai-x-20261124/nvboot/kernel'),'rb').read(); out=None
for name,mag,cmd in (('gzip',b'\x1f\x8b\x08',['gzip','-dc']),('zstd',b'\x28\xb5\x2f\xfd',['zstd','-dcq']),('lz4',b'\x02\x21\x4c\x18',['lz4','-dcq']),('xz',b'\xfd7zXZ\0',['xz','-dcq'])):
    i=-1
    while (i:=d.find(mag,i+1))>=0:
        try: r=subprocess.run(cmd,input=d[i:],capture_output=True).stdout
        except FileNotFoundError: print('no',name); break
        if len(r)>20<<20: out=r; print(name,i,len(r)); break
    if out: break
if not out: sys.exit('no vmlinux')
k=out.find(b'IKCFG_ST')
if k>=0:
    c=zlib.decompressobj(31).decompress(out[k+8:]).decode()
    for o in ('R8169','R8125','REALTEK_PHY','IGC','E1000E','BLK_DEV_NVME','DRM_AMDGPU','DRM_SIMPLEDRM','FB_EFI','SYSFB_SIMPLEFB','FRAMEBUFFER_CONSOLE','NETCONSOLE','PSTORE_RAM','EFI_VARS_PSTORE','USB_XHCI_PCI','USB_NET_DRIVERS','USB_RTL8152','USB_USBNET','VT_CONSOLE','DRM_FBDEV_EMULATION','PSTORE'):
        m=re.search(r'^(# )?CONFIG_%s[= ].*$'%o,c,re.M); print(m[0] if m else 'CONFIG_%s absent'%o)
else: print('no ikconfig; strings r8169',out.count(b'r8169'),'simpledrm',out.count(b'simpledrm'))
