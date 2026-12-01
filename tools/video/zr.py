import numpy as np, trimesh, matplotlib.colors as mc
from PIL import Image, ImageFilter
def render(meshes, out, size=1600, elev=18, azim=-58, bg=(241,237,230), ss=2, fixed=None):
    S=size*ss
    a=np.radians(azim); e=np.radians(elev)
    # camera looks from direction d (from target toward camera)
    d=np.array([np.cos(e)*np.cos(a), np.cos(e)*np.sin(a), np.sin(e)])
    up=np.array([0,0,1.]); r=np.cross(up,d); r/=np.linalg.norm(r); u=np.cross(d,r)
    allv=np.vstack([m.vertices for m,_ in meshes]); c=(allv.min(0)+allv.max(0))/2
    P=lambda v: np.c_[(v-c)@r,(v-c)@u,(v-c)@d]
    pv=P(allv); ext=max(np.ptp(pv[:,0]),np.ptp(pv[:,1]))*1.12
    if fixed: c=fixed[0]; ext=fixed[1]
    sc=S/ext
    img=np.zeros((S,S,3)); img[:]=np.array(bg)/255; zb=np.full((S,S),-1e9)
    L=np.array([-0.35,-0.75,0.65]); L/=np.linalg.norm(L)
    for m,col in meshes:
        base=np.array(mc.to_rgb(col)); V=P(m.vertices); F=m.faces; N=m.face_normals
        sh=0.38+0.62*np.clip(N@L,0,1)+0.12*np.clip(N@d,0,1)
        X=V[:,0]*sc+S/2; Y=S/2-V[:,1]*sc; Z=V[:,2]
        for i,(f) in enumerate(F):
            if N[i]@d<=0: continue
            x=X[f];y=Y[f];z=Z[f]
            x0=max(int(np.floor(x.min())),0);x1=min(int(np.ceil(x.max())),S-1);y0=max(int(np.floor(y.min())),0);y1=min(int(np.ceil(y.max())),S-1)
            if x1<x0 or y1<y0: continue
            gx,gy=np.meshgrid(np.arange(x0,x1+1)+0.5,np.arange(y0,y1+1)+0.5)
            den=(y[1]-y[2])*(x[0]-x[2])+(x[2]-x[1])*(y[0]-y[2])
            if abs(den)<1e-12: continue
            w0=((y[1]-y[2])*(gx-x[2])+(x[2]-x[1])*(gy-y[2]))/den; w1=((y[2]-y[0])*(gx-x[2])+(x[0]-x[2])*(gy-y[2]))/den; w2=1-w0-w1
            ins=(w0>=-1e-6)&(w1>=-1e-6)&(w2>=-1e-6)
            if not ins.any(): continue
            zz=w0*z[0]+w1*z[1]+w2*z[2]
            sub=zb[y0:y1+1,x0:x1+1]; upd=ins&(zz>sub)
            sub[upd]=zz[upd]; img[y0:y1+1,x0:x1+1][upd]=np.clip(base*sh[i]+0.05,0,1)
    # soft ground shadow-less; downsample
    A=((zb>-1e9)*255).astype(np.uint8)
    im=Image.fromarray(np.dstack([(img*255).astype(np.uint8),A]),'RGBA').resize((size,size),Image.LANCZOS)
    if not fixed: im=im.crop(im.getbbox())
    im.save(out)
