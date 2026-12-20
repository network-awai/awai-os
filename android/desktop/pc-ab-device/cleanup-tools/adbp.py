import zipfile,sys,re
z=zipfile.ZipFile(sys.argv[1])
for n in z.namelist():
    if n.endswith('.rc') or n.endswith('.prop') or n.endswith('default.prop'):
        t=z.read(n).decode('utf8','replace').splitlines()
        for i,l in enumerate(t):
            if re.search(r'adb\.tcp|insecure_adb|adb\.secure|persist\.sys\.usb\.config|ro\.debuggable|tcp\.port|insecure_debug',l): print(n,'|',l.strip()[:140])
