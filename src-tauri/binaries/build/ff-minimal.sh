#!/bin/bash
# Build a MINIMAL static ffmpeg.exe inside BtbN's win64-gpl deps image.
# Keeps ALL built-in components (ddagrab, gfxcapture, gdigrab, lavfi, every
# filter/muxer/demuxer/decoder) and adds ONLY the external bits Recapture uses:
#   libx264 (software H.264 fallback), QSV (libvpl), NVENC (ffnvcodec), AMF, MediaFoundation.
# Everything else BtbN enables (AV1/x265/vpx/vulkan/bluray/dvd/ass/...) is dropped.
set -xe
cd /ffbuild
rm -rf ffmpeg prefix

git clone --depth 1 --branch release/8.1 https://github.com/FFmpeg/FFmpeg.git ffmpeg
cd ffmpeg

./configure \
    --prefix=/ffbuild/prefix \
    --pkg-config-flags="--static" \
    $FFBUILD_TARGET_FLAGS \
    --disable-doc --disable-htmlpages --disable-manpages --disable-podpages --disable-txtpages \
    --disable-debug \
    --enable-gpl --enable-version3 \
    --enable-d3d11va --enable-dxva2 \
    --enable-mediafoundation --enable-amf --enable-ffnvcodec --enable-libvpl \
    --enable-libx264 \
    --extra-cflags="$FF_CFLAGS" --extra-cxxflags="$FF_CXXFLAGS" --extra-libs="$FF_LIBS" \
    --extra-ldflags="$FF_LDFLAGS" --extra-ldexeflags="$FF_LDEXEFLAGS" \
    --cc="$CC" --cxx="$CXX" --ar="$AR" --ranlib="$RANLIB" --nm="$NM" \
    || { echo "=== CONFIG.LOG TAIL ==="; tail -40 ffbuild/config.log; exit 1; }

make -j"$(nproc)"
make install

ls -la /ffbuild/prefix/bin/
cp /ffbuild/prefix/bin/ffmpeg.exe /out/ffmpeg-min.exe
echo "DONE: $(du -h /out/ffmpeg-min.exe | cut -f1)"
