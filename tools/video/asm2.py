import sys, numpy as np, trimesh
sys.path.insert(0,'/tmp/np2'); from zr import render
def stand(stl_stand, stl_name, cb, cn, out, phone=True, elev=16, azim=-62):
    st=trimesh.load(stl_stand); nm=trimesh.load(stl_name)
    parts=st.split(only_watertight=False)
    legs=sorted([p for p in parts if p.bounds[1][1]<-5],key=lambda m:m.bounds[0][0]); plate=trimesh.util.concatenate([p for p in parts if p.bounds[1][1]>=-5])
    def Mp(m): m=m.copy(); v=m.vertices; m.vertices=np.c_[v[:,0],10.15-v[:,2],v[:,1]]; return m
    def Ml(m,X): m=m.copy(); v=m.vertices; m.vertices=np.c_[X-2.5+v[:,2],v[:,0]-m.bounds[0][0],v[:,1]-m.bounds[0][1]]; return m
    ms=[(Mp(plate),cb),(Ml(legs[0],-30),cb),(Ml(legs[1],30),cb),(Mp(nm),cn)]
    if phone:
        ph=trimesh.creation.box((74,9,150)); ph.apply_translation([0,4.5,75])
        ph.apply_transform(trimesh.transformations.rotation_matrix(np.radians(-20),[1,0,0])); ph.apply_translation([0,15,27]); ms.insert(0,(ph,'#3b3f47'))
    render(ms,out,elev=elev,azim=azim)
if __name__=='__main__': stand(*sys.argv[1:6])
