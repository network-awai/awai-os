import subprocess,zlib,re,os
d=open(os.path.expanduser("~/awai-x-20261124/nvboot/kernel"),"rb").read()
o=subprocess.run(["/opt/homebrew/bin/lz4","-dcq"],input=d[17092:],capture_output=True).stdout
k=o.find(b"IKCFG_ST"); c=zlib.decompressobj(31).decompress(o[k+8:]).decode()
for x in ("X86_IOPL_IOPERM","SECURITY_LOCKDOWN_LSM","LOCK_DOWN_KERNEL_FORCE_NONE","DEVPORT","IA32_EMULATION"):
    m=re.search(r"^(# )?CONFIG_%s[= ].*$"%x,c,re.M); print(m[0] if m else "CONFIG_%s absent"%x)
