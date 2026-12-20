import zipfile,sys,re
z=zipfile.ZipFile(sys.argv[1])
for n in z.namelist():
    if n.endswith('.rc') and n.startswith(('VENDOR/','ODM/')):
        t=z.read(n).decode(errors='replace')
        if re.search(r'ro\.boot\.(graphics|gpu|insecure_adb)',t):
            print('##',n)
            b=re.split(r'\n(?=on |service )',t)
            for x in b:
                if re.search(r'ro\.boot\.(graphics|gpu|insecure_adb)',x): print(x.strip()[:420]); print()
