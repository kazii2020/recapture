# Minimal FFmpeg sidecar

`binaries/ffmpeg-x86_64-pc-windows-msvc.exe` is a **custom minimal static build** of
FFmpeg, not a stock download. The stock BtbN "win64-gpl" build is ~157 MB because it
bundles AV1/x265/VP9/Vulkan/libass/Blu-ray/DVD/… that Recapture never uses. This build
keeps only what Recapture actually calls, cutting it to ~37 MB (installer 50 → ~18 MB).

## What's kept

- **Capture** (built-in Windows filters/devices): `ddagrab`, `gfxcapture`, `gdigrab`, `lavfi`
- **Encoders**: `h264_qsv` (QSV via libvpl), `h264_nvenc`, `h264_amf`, `h264_mf`, `libx264`, `aac`, `mjpeg`
- **Decoders** (built-in): h264, hevc, vp8, vp9, av1, aac, opus, vorbis, mjpeg, png — for
  thumbnailing arbitrary user videos and decoding the camera `.webm` (h264/vp8).
- **Filters**: overlay, scale, format, crop, fps, tpad, trim, atempo, blackdetect,
  volumedetect, hwupload/hwdownload, pad, hflip, color, sine, volume (all built-in).
- **Muxers**: mp4, mpegts, segment, image2, null. **Demuxers**: concat, matroska, mov,
  mpegts, f32le, lavfi, gdigrab. **Protocols**: tcp (audio mixer), file, pipe.

External libs are therefore just: libx264, zlib, iconv, mediafoundation, schannel.
Hardware accel: amf, qsv/libvpl, nvenc, d3d11va, dxva2.

## How to rebuild (needs Docker)

```sh
docker pull ghcr.io/btbn/ffmpeg-builds/win64-gpl:latest   # deps-ready image (~9 GB)
mkdir -p ffwork ffout
docker run --rm \
  -v "$PWD/ffwork":/ffbuild \
  -v "$PWD/ff-minimal.sh":/build.sh:ro \
  -v "$PWD/ffout":/out \
  ghcr.io/btbn/ffmpeg-builds/win64-gpl:latest bash /build.sh
# ffout/ffmpeg-min.exe  ->  ../ffmpeg-x86_64-pc-windows-msvc.exe
```

`ff-minimal.sh` runs FFmpeg's own `./configure` inside that image with only the enable
flags above, so all the prebuilt deps that aren't enabled are simply not linked.

## After rebuilding — verify before shipping

Run the real app and record once (screen + camera), save at 1.5×, open the library — or at
minimum confirm the binary has every component and that QSV encodes on the target machine:

```sh
ffmpeg-min.exe -f lavfi -i testsrc2=s=1280x720:r=30:d=2 -vf format=nv12 -c:v h264_qsv -global_quality 25 out.mp4
```
