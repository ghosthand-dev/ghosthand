---
title: Send photos and videos for upload in apps
description: How to get a photo or video from the Mac into the iPhone's Photos library with ghosthand, so TikTok, Instagram and other apps can upload it.
---

# Send photos and videos for upload in apps

TikTok and Instagram normally show the **Photos** library when you select media. A file in the Files app won't appear in that picker.

## Cloud iPhone: send directly to Photos

Unlock the cloud iPhone. Use the lease from `ghosthand acquire`:

```bash
ghosthand file push -l cloud:42 clip.mp4 /clip.mp4
ghosthand file push -l cloud:42 cover.jpg /cover.jpg
```

If prompted, allow the phone's App Store to **add photos**, then repeat the command.
The first request only asks for permission. It doesn't read your library.
Wait for `saved … to Photos`, then open the app's picker. If the app has limited Photos access,
include the new items in its selection.

Keep the extension in the destination name. JPG, JPEG, PNG, HEIC, HEIF, GIF, WebP, MP4, MOV and M4V
go to Photos. Other files go to Files. The CLI accepts up to 2 GB and creates no public link.

## Physical iPhone: send a link

Use `ghosthand upload`, then save the photo or video in Safari:

```
ghosthand upload clip.mp4 ──daemon──> ghosthand.dev (R2, 1 day) ──> https://ghosthand.dev/u/<id>
iPhone Safari ──open link, tap Save──> iOS share sheet ──Save Video / Save Image──> Photos
                                                                                     │
                                                     Photos ──Share > TikTok──> draft or post
```

| File | Way | Why |
| --- | --- | --- |
| Photo or video, up to 2 GB | `ghosthand upload`, Safari **Save** > **Save Video** | One command, no install, no server on the Mac |
| Offline, or over 2 GB | USB copy into VLC, then Files **Save Video** | No network; needs VLC |
| Text with emoji (a caption) | `ghosthand upload caption.txt`, Safari **Copy**, `key cmd+v` | `type` has no key for emoji |

## Upload, then save from Safari

### 1. Upload the file

```bash
ghosthand upload clip.mp4
# https://ghosthand.dev/u/3fK9xQ2mZr7T
# clip.mp4 (5234112 bytes), expires 11 Oct 2026 at 16:34. ...
```

- **This Mac must be signed in** to ghosthand.dev with a trial or plan, as for `acquire`. The upload needs no lease, because it does not touch the iPhone.
- **The file can be at most 2 GB.** The link expires after 1 day. Anyone with the link can download the file.
- **Keep the extension** in the file name (`.mp4`, `.jpg`). It tells iOS the file type.
- The MCP `upload` tool takes `path` (a file on the daemon's Mac), or `data` (base64) with `name`.

### 2. Open the link in Safari and save

```bash
ghosthand key -l 42 cmd+space                       # Spotlight, from any app
ghosthand type -l 42 Safari
ghosthand key -l 42 enter
ghosthand key -l 42 cmd+l                           # address bar
ghosthand type -l 42 https://ghosthand.dev/u/3fK9xQ2mZr7T
ghosthand key -l 42 enter
ghosthand tap -l 42 --text Save --screentext        # wait until it says Save, not Loading...
ghosthand tap -l 42 --text "Save Video"             # "Save Image" for photos
ghosthand photo list -l 42 --limit 1
```

**Why a page with a button.** A direct video link only plays in Safari. Neither the player nor the share sheet has **Save Video**. The page downloads the file and wraps it in a `File`. The **Save** tap calls `navigator.share({ files })`, and the share sheet of a file has **Save Video**. `navigator.share` runs only from a tap, so the page needs the button.

## Paste text with emoji

**`ghosthand type` has no key for emoji.** It types accents and symbols like `€` with Option keys, as on a Mac, but a keyboard cannot send 🍕. For a caption like `Città più bella 🍕`, upload a `.txt` file (UTF-8, up to 1 MB). Its page shows the text and a **Copy** button:

```bash
printf 'Città più bella 🍕' > caption.txt
ghosthand upload caption.txt                        # https://ghosthand.dev/u/<id>
# open the link in Safari as above, then:
ghosthand tap -l 42 --text Copy --screentext        # the button says Copied
# open the app, tap the text field, then:
ghosthand key -l 42 cmd+v
```

The text is in the page, so the tap calls `navigator.clipboard.writeText` at once. iOS allows the clipboard only during a tap.

## Offline: USB copy into VLC, then save from Files

### 1. One-time setup: install VLC

**VLC is a free USB drop folder.** It has no account and no ads. Its `Info.plist` has `UIFileSharingEnabled` (so `--app` can write to it) and `LSSupportsOpeningDocumentsInPlace` (so its folder shows in the Files app).

```bash
ghosthand app list -l 42 | grep vlc
# org.videolan.vlc-ios  VLC <version>  [file sharing]  (page 2)
```

If VLC is missing, install it from the App Store with taps. Any other app with `[file sharing]` works too. System apps like Fitness refuse `--app`.

### 2. Copy the file and save it

The USB copy is byte for byte. It needs no Wi-Fi, loses no quality, and works for large videos.

```bash
ghosthand file push -l 42 clip.mp4 /Documents/clip.mp4 --app org.videolan.vlc-ios
ghosthand key -l 42 cmd+space
ghosthand type -l 42 Files
ghosthand key -l 42 enter
ghosthand tap -l 42 --text Browse
ghosthand tap -l 42 --text "On My iPhone"
ghosthand tap -l 42 --text VLC
ghosthand hold -l 42 --text clip --duration 2000 --screentext
ghosthand tap -l 42 --text Share
ghosthand tap -l 42 --text "Save Video"         # "Save Image" for photos
ghosthand photo list -l 42 --limit 1
```

## Upload from the app

**Open the photo in Photos, tap Share, then pick the app.** Tested with TikTok: Share > TikTok > **Photo** > Next > **Drafts**. The draft shows under Profile, ready to post later. The app's own **+** > Upload picker also shows the new item first.

## Why not copy it straight into Photos

**There is no USB way to add to Photos without an app on the iPhone.** We tested these ways on an SE2 (iOS 18.6) and checked how other tools do it:

| Way | Result |
| --- | --- |
| `file push` to `/DCIM` | the file is on disk, but Photos does not import it |
| ImageCaptureCore upload | the iPhone does not offer upload, only delete |
| Finder photo sync, iMazing | read-only "From My Mac" albums; needs iCloud Photos off |
| Delete `PhotoData/Photos.sqlite` to force a rebuild | destroys albums and edits; never do it |
| 3uTools, Tenorshare | they need their own app on the iPhone |

**AirDrop from the Mac** lands the item in Photos, but it is hard to automate from the Mac side.

## Clean up

```bash
ghosthand file remove -l 42 /Documents/clip.mp4 --app org.videolan.vlc-ios
ghosthand photo delete -l 42 IMG_0042.MP4    # name from photo list
```

<details>
<summary>Test status</summary>

- Tested on an SE2, iOS 18.6.2, October 10: `ghosthand upload` (mp4, ghosthand.dev) > Safari > Save > Save Video, and the item showed in `photo list`. Earlier the same day: Mac share page > Save > Save Video (mp4, over a kimaki HTTPS tunnel and over the LAN URL), uguu.se link > Safari > Save to Photos (jpg), and VLC push > Files > Save Video (mp4). Every item showed in `photo list`.
- A direct mp4 link in Safari opened the video player. Neither the player nor the share sheet offered Save Video.
- The TikTok draft was tested on the same phone.
- The VLC file sharing keys come from https://github.com/videolan/vlc-ios/blob/master/Resources/iOS/Info.plist

</details>
