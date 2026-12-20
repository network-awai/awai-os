import zipfile,sys,re
z=zipfile.ZipFile(sys.argv[1])
for n in z.namelist():
    if n.endswith('.rc') and 'recovery' not in n.lower():
        t=z.read(n).decode(errors='replace')
        for x in re.split(r'\n(?=on |service )',t):
            if re.search(r'start adbd|insecure_adb|sys\.usb\.configfs|persist\.sys\.usb\.config',x): print('##',n,'|',' ; '.join(x.strip().splitlines()[:6])[:230])
for n in z.namelist():
    if n.endswith('build.prop') or n.endswith('default.prop'):
        for l in z.read(n).decode(errors='replace').splitlines():
            if re.search(r'usb\.config|adb',l) and not l.startswith('#'): print(n,l)
