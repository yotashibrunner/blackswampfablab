# Listing videos + 3D renders

Pure-numpy z-buffer renderer (`zr.py`, no GPU) used for Etsy listing videos and assembled-product photos.

- `flatvid.py <template> ...` : 6 s rocking video of a flat 2/3-color piece. Expects `/tmp/vid/<template>.zip`
  (output of `makeZip`, unzipped to `/tmp/vid/<template>/`) and `/tmp/vid/meta.json` ({template: {id, colors}}).
  Writes `/tmp/vid/out/<template>.mp4`. Pieces that print face-down (bag_charm, gi_ornament) are filmed from behind.
- `turn.py` : 360 degree turntable of the assembled phone stand (`stand_meshes` + `turntable`).
- `asm2.py` : still render of the assembled phone stand.

Needs: trimesh, numpy, pillow, matplotlib (colors only), ffmpeg. ~30 s per video.
Upload: listing editor -> file input inside [data-testid=empty-video-thumbnail], then click "Publish changes" until it redirects.
