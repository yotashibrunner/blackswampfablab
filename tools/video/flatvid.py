import sys, json, zipfile, glob, os, numpy as np, trimesh, subprocess, math
sys.path.insert(0,'/tmp/np2'); import zr
from PIL import Image
import matplotlib.colors as mc
meta=json.load(open('/tmp/vid/meta.json'))
def adj(h):
    r,g,b=mc.to_rgb(h); return mc.to_hex((max(r,.16),max(g,.16),max(b,.16))) if max(r,g,b)<.2 else h
def vid(k, n=90, size=900, fps=15):
    names=[x for x in zipfile.ZipFile(f'/tmp/vid/{k}.zip').namelist() if x.endswith('.stl') and not any(s in x for s in ['_stand.stl','_backer_cap.stl'])]
    cols=meta[k]['colors']; ms=[]
    for i,nm in enumerate(names):
        m=trimesh.load(f'/tmp/vid/{k}/{nm}'); v=m.vertices; m=m.copy(); m.vertices=np.c_[v[:,0],-v[:,2],v[:,1]]
        ms.append((m,adj(cols[min(i,len(cols)-1)])))
    allv=np.vstack([m.vertices for m,_ in ms]); c=(allv.min(0)+allv.max(0))/2
    ext=max(np.ptp(allv[:,0]),np.ptp(allv[:,2]))*1.18
    os.makedirs('/tmp/np2/fr',exist_ok=True)
    for f in glob.glob('/tmp/np2/fr/*.png'): os.remove(f)
    for i in range(n):
        a=(90 if k in ('bag_charm','gi_ornament') else -90)+32*math.sin(2*math.pi*i/n); e=8+6*math.sin(2*math.pi*i/n+1.2)
        zr.render(ms,'/tmp/np2/fr/t.png',size=size,elev=e,azim=a,ss=1,fixed=(c,ext))
        im=Image.open('/tmp/np2/fr/t.png'); bg=Image.new('RGB',(size,size),(241,237,230)); bg.paste(im,(0,0),im); bg.save(f'/tmp/np2/fr/{i:03d}.png')
    subprocess.run(['ffmpeg','-y','-loglevel','error','-framerate',str(fps),'-i','/tmp/np2/fr/%03d.png','-c:v','libx264','-preset','veryfast','-crf','20','-pix_fmt','yuv420p',f'/tmp/vid/out/{k}.mp4'],check=True)
os.makedirs('/tmp/vid/out',exist_ok=True)
for k in sys.argv[1:]: vid(k); print('done',k,flush=True)
