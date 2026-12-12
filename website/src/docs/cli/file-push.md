---
$schema: https://holocron.so/frontmatter.json
title: "ghosthand file push"
sidebarTitle: "file push"
description: "Copy a file from this Mac to the iPhone over USB, or to a cloud iPhone's Photos or Files app"
---

## Usage

```bash
ghosthand file push <local file> <iphone path>
```

## Options

| Option | Description |
| --- | --- |
| `--app <bundle id>` | Use the Documents folder of this app (only apps with file sharing, see app list) instead of the media folder |

Also takes the [global options](/docs/cli/overview#global-options).

## Details

USB iPhones: &lt;iphone path&gt; is the full path of the new file, with its name. It replaces
a file with that name and makes missing folders. See "USB iPhones only" below.
Cloud iPhones (lease cloud:&lt;n&gt;): &lt;iphone path&gt; is /&lt;file name&gt; only, at most 2 GB.
Files over 8 MiB go in 8 MiB parts (progress on stderr). No folders and no --app.
- The extension of &lt;iphone path&gt; picks the place. Images (.jpg .jpeg .png .heic .heif
  .gif .webp) and videos (.mp4 .mov .m4v) go to Photos, where app pickers (TikTok,
  Instagram) find them. No upload link is needed.
- Photos needs the iPhone unlocked. On the first push to Photos, iOS shows its normal
  add-only prompt for the phone's App Store app. Allow access, then repeat file push.
- Other files go to Files &gt; Browse &gt; On My iPhone. A name that is taken there gets a
  number. The printed line says where the file is.
MCP: send data (base64, up to about 3 MB) and path (the iPhone destination), never source.
Cloud iPhones take the same /&lt;file name&gt; path.
USB iPhones only:
Files go over USB (AFC), no Developer Mode. Paths start with /. The default root is the
iPhone's media folder (/var/mobile/Media):
  /DCIM        Camera Roll: photos, videos, screenshots (IMG_0001.PNG ...). Use the photo commands
  /Downloads   iOS download databases, not the Files app
  /Books, /PublicStaging, /iTunes_Control, /PhotoData (mostly not readable)
- The Files app ("On My iPhone") and app data are not in this folder. --app &lt;bundle id&gt;
  reaches an app's Documents (/Documents/...), only for apps with [file sharing] in app list.
- A file copied to /DCIM does not appear in Photos. To get a photo or video into Photos
  (for TikTok, Instagram): `ghosthand upload <file>`, open the link in Safari, tap Save,
  then Save Video or Save Image (see `upload --help`). Offline: push it to VLC's
  Documents (--app org.videolan.vlc-ios), then Files &gt; Share &gt; Save Video. Steps:
  https://ghosthand.dev/docs/send-media
- Works while the iPhone is locked, after its first unlock since boot.

## Examples

```bash
$ ghosthand file push -l 42 report.pdf /Downloads/report.pdf
$ ghosthand file push -l 42 movie.mp4 /Documents/movie.mp4 --app org.videolan.vlc-ios
$ ghosthand file push -l cloud:42 clip.mp4 /clip.mp4
$ ghosthand file push -l cloud:42 report.pdf /report.pdf
```

## MCP tool

The same command is the MCP tool [`file-push`](/docs/mcp/file-push); flags are arguments.
