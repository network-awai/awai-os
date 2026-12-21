import struct,os
d=os.path.expanduser('~/awai-x-20261124/nvboot/'); s=os.path.expanduser('~/awai-x-20261124/serve/')
R=open(d+'ramdisk.img','rb').read(); P=open(d+'vr0-1-none.img','rb').read()
V=open(d+'vendor_boot_a.img','rb').read(); ps=2048
vrs=struct.unpack('<I',V[24:28])[0]; hsz,dsz=struct.unpack('<II',V[2096:2104]); tsz,tn,tes,bcs=struct.unpack('<4I',V[2112:2128]); u=lambda x:(x+ps-1)//ps*ps
bo=u(hsz)+u(vrs)+u(dsz)+u(tsz); bc=V[bo:bo+bcs]
body=R+P
pad=(-(len(body)+len(bc)+8+12))%4; bc+=b'\0'*pad
ini=body+bc+struct.pack('<II',len(bc),sum(bc)&0xffffffff)+b'#BOOTCONFIG\n'
assert len(ini)%4==0
open(s+'.i','wb').write(ini); os.replace(s+'.i',s+'initrd-nvdbg')
open(s+'.k','wb').write(open(d+'kernel','rb').read()); os.chmod(s+'.k',0o444); os.replace(s+'.k',s+'kernel-nv')
vc='binder.devices=binder,hwbinder,vndbinder binder.impl=rust firmware_class.path=/vendor/firmware/ log_buf_len=4M loop.max_part=7 printk.devkmsg=on rw acpi=nospcr androidboot.verifiedbootstate=orange console=tty0 8250.nr_uarts=1 bootconfig'
dyn='androidboot.theme=0 androidboot.slot_suffix=_a androidboot.force_normal_boot=1 androidboot.console=tty0 console=ttyS0 console=tty0 loglevel=6'
amd='virtio_gpu.modeset=0 androidboot.gpu=amdgpu androidboot.graphics=mesa'
cmd=f'{vc} {dyn} {amd} androidboot.insecure_adb=1'
open(d+'cmd','w').write(cmd)
print(len(ini),cmd)
