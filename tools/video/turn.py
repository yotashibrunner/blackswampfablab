import sys, numpy as np, trimesh, glob, os, subprocess
sys.path.insert(0,'/tmp/np2')
import zr
from PIL import Image
def stand_meshes(d, cb, cn, phone=True):
    st=trimesh.load(glob.glob(d+'/*_stand.stl')[0]); nm=trimesh.load(glob.glob(d+'/*_name.stl')[0])
    parts=st.split(only_watertight=False)
    legs=sorted([p for p in parts if p.bounds[1][1]<-5],key=lambda m:m.bounds[0][0]); plate=trimesh.util.concatenate([p for p in parts if p.bounds[1][1]>=-5])
    def Mp(m): m=m.copy(); v=m.vertices; m.vertices=np.c_[v[:,0],10.15-v[:,2],v[:,1]]; return m
    def Ml(m,X): m=m.copy(); v=m.vertices; m.vertices=np.c_[X-2.5+v[:,2],v[:,0]-m.bounds[0][0],v[:,1]-m.bounds[0][1]]; return m
    ms=[(Mp(plate),cb),(Ml(legs[0],-30),cb),(Ml(legs[1],30),cb),(Mp(nm),cn)]
    if phone:
        ph=trimesh.creation.box((74,9,150)); ph.apply_translation([0,4.5,75])
        ph.apply_transform(trimesh.transformations.rotation_matrix(np.radians(-20),[1,0,0])); ph.apply_translation([0,15,27]); ms.insert(0,(ph,'#3b3f47'))
    return ms
def turntable(ms, out, n=90, size=900, elev=14, a0=-90, sweep=360, fps=15):
    os.makedirs('/tmp/np2/fr',exist_ok=True)
    for f in glob.glob('/tmp/np2/fr/*.png'): os.remove(f)
    # fixed framing: compute extent over all angles by using bounding sphere
    allv=np.vstack([m.vertices for m,_ in ms]); c=(allv.min(0)+allv.max(0))/2; R=np.linalg.norm(allv-c,axis=1).max()
    for i in range(n):
        a=a0+sweep*i/n
        zr.render(ms,'/tmp/np2/fr/t.png',size=size,elev=elev,azim=a,ss=1,fixed=(c,2*R*1.04))
        im=Image.open('/tmp/np2/fr/t.png'); # cropped RGBA; place on fixed canvas scaled by fixed extent
        # rerender scale differs per angle since zr fits extent; acceptable small jitter -> compose centered on bg
        bg=Image.new('RGB',(size,size),(241,237,230)); s=min(size*0.86/im.width,size*0.86/im.height,1.0)
        bg.paste(im,(0,0),im); bg.save(f'/tmp/np2/fr/{i:03d}.png')
    subprocess.run(['ffmpeg','-y','-loglevel','error','-framerate',str(fps),'-i','/tmp/np2/fr/%03d.png','-c:v','libx264','-preset','veryfast','-crf','20','-pix_fmt','yuv420p','-vf','scale=900:900',out],check=True)
