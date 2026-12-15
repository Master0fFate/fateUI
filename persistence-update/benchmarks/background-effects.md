# Wallpaper quality and storage

The same 1,920 × 1,920 JPEG produced a 960 × 960 working image in 3.0.1-beta and a 1,440 × 1,440 working image in 3.0.2-beta. The new image contains 2.25 times as many samples. For this photo, uploading, changing strength once and trying the six other effects submitted **30.40% fewer image bytes** to IndexedDB.

| Operation | 3.0.1-beta | 3.0.2-beta |
|---|---:|---:|
| Upload in Color mode | 2,665,012 B | 8,166,082 B |
| Change strength | 2,665,012 B | 0 B |
| Mono | 2,068,620 B | 2,361,657 B |
| Halftone | 2,789,266 B | 1,902,702 B |
| Diamond | 2,392,224 B | 1,707,381 B |
| ASCII | 2,323,764 B | 1,585,255 B |
| Scanlines | 3,956,752 B | 0 B |
| Original | 3,729,172 B | 0 B |
| Total | **22,589,822 B** | **15,723,077 B** |

The first import used more storage because it saved both the larger source and a rendered image. Switching patterns keeps the source in place. Scanlines uses a CSS mask over that source. An opacity edit writes a number. The displayed texture is static.

During a separate drag check in Electron, the change to Density wrote no images while the pointer was down. Releasing it replaced the rendered image once. A Strength drag wrote just the final value on release. The preview runs in memory and closes with the control.

## Method

One pass through Settings in each packaged Linux x64 build, with a different temporary profile for each. The app ran offline on a 1,920 × 1,080 virtual display. The input was [Taken Under the Wing of the Small Magellanic Cloud](https://images.nasa.gov/details/PIA16884), credited to NASA/CXC/JPL-Caltech/STScI. The input SHA-256 and bitmap measurements are in [the recorded results](background-effects.json).

The harness counts the bytes of distinct image blobs submitted to each background object-store write. Metadata, database overhead and OS writes are outside this measure. Actual device writes and flash wear cannot be inferred from these numbers. The totals depend on the input and the sequence. Someone who sets just one image will use more space for this particular photo.

The [upgrade check](../qa/3.0.2/profile.json) separately compared the active wallpaper files across two cold starts after migration. File identity, size, SHA-256 and modification time stayed the same. Chromium collected the old image files.

## Reproduce

Run from the checkout with frozen dependencies and a trusted Linux executable for each build. Use a standard account and a new output directory.

```sh
curl -fL 'https://images-assets.nasa.gov/image/PIA16884/PIA16884~large.jpg' -o PIA16884-l.jpg
xvfb-run -a -s '-screen 0 2020x1230x24' node persistence-update/benchmarks/background-effects.cjs /path/to/old/fate-ui PIA16884-l.jpg /tmp/fate-images/before
xvfb-run -a -s '-screen 0 2020x1230x24' node persistence-update/benchmarks/background-effects.cjs /path/to/new/fate-ui PIA16884-l.jpg /tmp/fate-images/after
```

[Measured values](background-effects.json) · [Benchmark](background-effects.cjs) · [Full size captures](../qa/3.0.2/README.md#wallpapers)
