# SpektraWeb

SpektraWeb is an unofficial web port of [SpektraLab](https://github.com/JamesQiu2005/SpektraLab). Develop a photograph with a film stock and a paper profile, refine the print, then export it or lay it out on a light table. The same site works on desktop and mobile in English, Japanese, Simplified Chinese, and Traditional Chinese.

The browser manages the library, editing tools, and final color adjustments. A Cloudflare Worker routes rendering requests to the SpektraLab C++ engine in a Cloudflare Container. The engine uses Vulkan with Mesa's CPU renderer.

**Try a sample first.** Once the app is running, choose [The Bund](public/assets/plain_bund.jpg) in the sample strip and select **Develop sample**. After the renderer starts, you will see a preview followed by the image at full resolution.

[Deploy to Cloudflare](#deploy-to-cloudflare) · [Run locally](#run-locally) · [Photo storage and transfer](#photo-storage-and-transfer) · [Rendering checks](#rendering-checks) · [Differences from the Mac app](#differences-from-the-mac-app)

## Deploy to Cloudflare

You need a Workers Paid account with Containers enabled, Node.js 22.19 or later, and Docker with support for building and running `linux/amd64` images. Worker Assets serves the interface. Photo development also requires the renderer container.

Check Cloudflare's [setup guide](https://developers.cloudflare.com/containers/get-started/), [instance limits](https://developers.cloudflare.com/containers/platform/limits/), and [pricing](https://developers.cloudflare.com/containers/pricing/) before deploying.

```sh
git clone https://github.com/JM-2023/SpektraWeb.git
cd SpektraWeb
npm ci
npx wrangler login
npm run check:worker
npm run deploy
```

The first image build downloads pinned dependencies, compiles the renderer, shaders, and image codecs, and runs pixel comparisons. Open the HTTPS address that Wrangler prints and select **Develop sample**.

The [Worker](worker/index.js) uses a single named `standard-4` instance with 4 vCPUs and 12 GiB of memory. The [deployment configuration](wrangler.jsonc) connects the Worker to the container through a Durable Object. The defaults suit an individual or a small team.

| Resource | Default |
| --- | --- |
| Isolated workspaces per instance | 4 |
| Idle time before the container sleeps | 30 minutes |
| Temporary file storage per workspace | 4 GiB |
| Largest file in a multipart upload | 2 GiB |

The original, negative, and print buffers share memory during a full render. The largest usable image and the time it takes to develop depend on available memory and the effects you enable.

## Run locally

Clone the repository as shown above. In the project directory, build the same image used for deployment and bind the renderer to the loopback address.

```sh
docker build --platform linux/amd64 -t spektraweb .
docker run --rm --platform linux/amd64 -p 127.0.0.1:8080:8080 spektraweb
```

In a second terminal, start the development server from the same directory.

```sh
npm ci
npm run dev
```

Open the address printed by Vite. To use a different local renderer, set `SPEKTRA_API` when starting Vite, for example `SPEKTRA_API=http://127.0.0.1:8081 npm run dev`. To run the Worker and Durable Object locally, use `npm run build` followed by `npx wrangler dev`.

## Photo storage and transfer

The library lives in the browser's IndexedDB storage for the current site. You can copy originals into the library or, in browsers that support directory permissions, select files to reference in place. The browser keeps edits, variants, rolls, albums, ratings, and color labels. **Clearing site data also clears the local library.**

When the engine needs an original for a thumbnail, development, or export, the browser sends the file to the deployment's container in chunks. Importing a catalog snapshot also sends the selected database to the container for reading. Each workspace has its own token, temporary directory, and renderer process. Temporary files expire with the workspace. When the container restarts, the browser can restore originals and edits from local storage.

## Library and catalogs

Import files or folders with the picker or drag them into the library. You can skip duplicates, resize thumbnails, sort photographs, inspect metadata, rate with the keyboard, and move items to the trash. After filtering, pasted adjustments apply only to selected photographs that remain visible.

- **Variants** let you keep several edits of one original. You can delete individual variants as long as one remains. Deleting an album leaves its photographs in the library.
- **Repairing a copy** requires the same filename and matching file contents. Reselect the original to restore the local copy while keeping its variants, edits, and ratings.
- **Catalogs and sessions** open from **Open a catalog…** in the library. Select a SpektraLab or Capture One database, then locate the originals. Supported inputs include `.spkdb`, `.spksession`, `.cocatalogdb`, `.cosessiondb`, and SpektraLab's `library.json`. The importer asks you to resolve missing files and duplicate names.

For a Mac library, select the entire folder containing the database, `library.json`, and `variants.json`. The importer matches ratings from the database to edits in the JSON files by original and variant ID. It reads keywords, undo and redo history, light table layouts, half frames, double exposures, repairs, layers, and watermarks. Include the `Masks` and `Watermarks` folders for their assets.

The library can also import print presets, looks, and color lookup tables (LUTs) from `LUTs`. Repeated imports merge presets by ID and show the names of missing LUTs. To import export recipes and print layouts, select the folder containing `export-recipes.json` and `print-recipes.json`.

## Develop and edit

The stock catalog contains 130 entries backed by film and paper profiles and calibration data. Previews and exports use the same engine.

| Tool | What you can adjust |
| --- | --- |
| Input and camera | Film exposure from −8 to +8 EV, RAW temperature from 2,000 to 10,000 K in 50 K steps, tint in steps of 1, and five decode curves before film exposure. |
| Film and paper | Film format, grain, halation, scatter, enlarger settings, film edges, and the date back. |
| Geometry | Crop, rotate, flip, straighten, and correct perspective with vertical, horizontal, or dual axis guides. **Develop** crops the source. **Edit** crops the finished print separately. |
| Lens correction | Import Adobe rectilinear `.lcp` profiles in Settings or in the photograph's lens panel. Match a profile from metadata or select one manually. |
| Color | Curves, eight HSL color ranges, channel mixing, color wheels, vibrance, external 3D LUTs, and black and white points from −50 to +50. |
| Masks | Stack up to eight scene masks. Linear and radial gradients adjust brightness, temperature, and tint before film exposure. Scene and print masks support brushes, feathering, saved subject and people selections, and operations to add, subtract, or intersect shapes. |
| Repairs and watermarks | Find dust and scratches automatically or mark them by hand. Place watermarks on the negative or the finished print. Drag, rotate, or scale them on the canvas. Switching stages maps the position through the film gate and print crop. |

Use **Edit on canvas** for masks and repairs. DNG and Hasselblad 3FR files with camera crop metadata open at the camera framing. Reset the crop to use the full image. Turning off film simulation lets you edit the decoded image directly. Turning it back on restores the film edge and date back.

Click a history entry once to select it. To restore that version, click the entry twice in quick succession or choose **Go to This Step**. Favorite print presets appear first, ordered by the date you marked them. Other presets follow in order of recent use. Updating a preset keeps its original adjustment groups. The app asks before replacing a preset with another of the same name.

### Half frames and double exposures

Each composition has its own library entry. Its overall film exposure starts at 0 EV and can move by ±8 EV. Each photograph has its own meter reading and an independent adjustment of up to ±5 EV.

| Composition | Starting exposure | Controls |
| --- | --- | --- |
| Half frame | 0 EV per frame | Choose two photographs. Arrange them side by side or vertically. Zoom, pan, rotate, and set the date for each frame. Adjust white balance, print brightness, yellow and magenta filters, and preflash independently. You can link a frame's exposure to the film edge brightness. The spacing is fixed at 1 mm with the film edge on. |
| Double exposure | −1 EV per layer | Start with one or two photographs. Using the same photograph twice initially mirrors the top layer. Under **Second exposure**, swap layers, view one alone, remove a photograph, or fill an empty layer. A composition started from one photograph keeps that photograph in at least one layer. |

The first meter reading uses the picture visible in the gate. Moving, scaling, or rotating a picture keeps that reading. A double exposure stores up to eight readings per photograph for different combinations of decoding, crop, and metering method. When you swap layers, framing and meter readings move with the photograph. Each position keeps its exposure share. Viewing a layer alone leaves history and exports unchanged.

A composition references specific variants. Changing white balance, lens correction, or the source crop updates the corresponding variant's edit record. Other compositions pick up those settings when reopened. The original file stays unchanged.

## Light table and export

The light table uses millimeters. Place, drag, rotate, shuffle, or scatter prints and save the layout. Reopening or exporting the table refreshes edited photographs while keeping their positions and stacking order. Export a contact sheet on white paper, a PNG with transparency outside the table, or a JPEG poster. The file resolution reflects the physical print scale.

Export photographs as JPEG, HEIF, PNG, TIFF at 8 or 16 bits per channel, or a native digital intermediate with its corresponding cube LUT. Standard images support sRGB, Display P3, Adobe RGB (1998), and ProPhoto RGB. Recipes can retain EXIF and GPS data, include variant numbers in filenames, and set physical dimensions and pixels per inch (PPI) for photographs or paper layouts.

The main variant keeps the original name, such as `IMG_042.jpg`. The second becomes `IMG_042-2.jpg`. Preview recipes insert `_preview` before the extension.

Each photograph develops from its original and edit snapshot. Small output recipes scale down the linear source before film processing. Stopping a batch cancels a file still awaiting delivery. If an enabled LUT is missing, the export report names it and the remaining adjustments still apply.

Files go to the browser's downloads folder by default. Browsers with directory access can write to a chosen folder, create subfolders, and handle filename collisions according to the recipe.

### Color and HDR

The browser retains 16 bits per channel in Display P3. It uses a P3 canvas where supported and converts to sRGB on other display paths. The canvas color space affects only the preview.

Without print grading, the engine converts the developed image directly to the recipe's color space. With grading or active local adjustments, the engine supplies a Display P3 image with 16 bits per channel. The browser uses floating point arithmetic to preserve negative values and highlights above 1 until it converts the image to the output color space and bit depth.

High dynamic range (HDR) prints suspend external LUTs. Switching back to standard dynamic range (SDR) restores the saved LUT. The histogram shows pixels above SDR white. On compatible displays, the main canvas and separate preview can show prints with a gain map.

### Shortcuts

| Where | Action | Shortcut |
| --- | --- | --- |
| Library | Invert selection or clear it | ⌘I or ⇧⌘A |
| Light table | Move a print by 1 mm or 10 mm | Arrow keys or Shift + arrow keys |
| Light table | Rotate 90° in either direction | R or ⇧R |
| Light table | Restore removed prints or a cleared table | ⌘Z within six seconds |
| Editor | Make finer or larger adjustments | Hold Option or Shift while dragging |
| HDR | Reset peak brightness to 2 EV | Click the peak value twice in quick succession |

## Rendering checks

The [native source archive, checksums, and patches](native/) use SpektraLab commit `cb4a6ef8c8041dfd54b3993c35f37f46c991ca22`. The repository includes a generator for a 96 × 64 linear TIFF and a synthetic Bayer DNG, plus [reference output from an Apple M4 Max](server/reference/README.md). See the [comparison code](server/verify_native.py) and [renderer notes](native/README.md).

Run `npm test` for browser logic and state tests. Set `SPEKTRALAB_HOST_DIR` and `SPEKTRALAB_TEST_RAW` to include a local native host. The production build, `npm run build`, checks text and placeholders in all four languages, checks TypeScript types, and builds the app. The Docker build compares the Linux host's parameter schema with the fixture and regenerates the pixel comparison report.

With the renderer and Vite running, use the commands below to read the report and run the browser checks. Python 3 generates small RAW fixtures for the darkroom tests. Set `CHROME_PATH` to use an installed Chrome executable.

```sh
docker run --rm --platform linux/amd64 --entrypoint cat spektraweb /opt/spektralab/render-check.txt
npx playwright install chromium
SPEKTRA_URL=http://127.0.0.1:5173 node tests/browser.mjs
SPEKTRA_URL=http://127.0.0.1:5173 node tests/browser-darkroom.mjs
SPEKTRA_URL=http://127.0.0.1:5173 node tests/browser-catalog.mjs
SPEKTRA_URL=http://127.0.0.1:5173 node tests/browser-library.mjs
SPEKTRA_URL=http://127.0.0.1:5173 node tests/scene-masks.mjs
SPEKTRA_URL=http://127.0.0.1:5173 node tests/pair-print.mjs
SPEKTRA_URL=http://127.0.0.1:5173 node tests/double-exposure.mjs
SPEKTRA_URL=http://127.0.0.1:5173 node tests/canvas-gamut.mjs
```

### Recorded results

These measurements come from earlier runs. The latest layer controls, linked source edits, HDR white point marker, and double exposure decode sizing still need a fresh container build and a complete test from import through export. The web marker uses full gain, so its position can differ from the Mac app when the display has limited headroom.

<details>
<summary>Engine, browser, and color comparisons</summary>

A code value is one integer step in a color channel. For a channel with 16 bits, the range is 0 to 65,535.

| Check | Recorded result |
| --- | --- |
| Native protocol and web service on the same platform | Preview RGBA8, full resolution RGBA16, and sRGB TIFF16 matched byte for byte under identical conditions. |
| Apple M4 Max Metal and Linux x86_64 Vulkan | With the same TIFF, Portra 400, Portra Endura, grain off, and glare off, 299 of 6,144 pixels differed at default settings. The largest difference per RGB channel was 1 in 65,535. The mean absolute difference was 0.016385 code values. Six other development settings also had a maximum difference of 1. |
| Photographs and RAW | Three sample JPEGs and a synthetic DNG differed by at most 1 code value in full resolution RGB16 across the two backends. The DNG checks covered camera white balance, 4,200 K with tint +8, and highlight headroom decoding. |
| Browser export | Chrome imported a 96 × 64 TIFF, developed and rotated it, then downloaded a 64 × 96 ProPhoto TIFF. Checks covered bit depth, embedded ICC profile, a populated canvas, and recovery after reload. Chrome and macOS WebKit 26.6 completed import, rotation, grading, download, and reload with a synthetic DNG. Both regular and temporary WebKit sessions read back originals and light table prints. HEIC checks covered writing, reading ICC and EXIF data, and reimport. |
| Colors outside the output gamut | Linux exported 12 samples as TIFF at 8 and 16 bits per channel. Every RGB value matched Mac Metal for ProPhoto, Adobe RGB, and Display P3. All sRGB values matched at 8 bits. Two channel values differed by 1 at 16 bits. |
| Wide gamut photograph | Chrome exported a 733 × 1100 TIFF with 16 bits per channel. Across 2,418,900 ProPhoto channel values, the maximum difference from Mac Metal fell from 10,639 to 1. In Adobe RGB, eight values differed by more than 1. The maximum fell from 13,739 to 21. |
| Canvas color space | Chrome WebGL previews of 64 Display P3 colors matched Mac Metal's RGB readings in sRGB and Adobe RGB modes. Selecting ProPhoto used the same P3 display range as the Mac app. |
| Lens profiles | Importing a test LCP for a generated 96 × 64 DNG changed 18,372 of 18,432 TIFF16 channel values. Repeating the export after a reload produced identical pixels. |

</details>

<details>
<summary>Compositions, masks, and print layouts</summary>

| Check | Recorded result |
| --- | --- |
| Independent half frame printing | Chrome combined two originals and downloaded TIFF16 files. In a vertical pair, raising the first print by one stop changed its RGB channels by 12,009.71 code values on average. Reframing only the first picture changed them by 5,488.86 on average. In both cases the second frame changed by 0. Switching to a horizontal pair changed dimensions from 62 × 97 to 97 × 62. Full resolution native tests with film edges and swapped frames matched the separately reprinted reference byte for byte. |
| Half frame metering | Moving a gradient and metering again changed the horizontal reading from −0.044803 to −0.956524 EV and the vertical reading from −0.728001 to −0.252246 EV. Reusing saved readings gave 0 EV drift in both orientations. |
| Double exposures with film edges | Chrome imported 1440 × 960 and 1152 × 768 TIFFs. All eight TIFF16 downloads matched the Swift plan and the dimensions shown by the web app. The 135 full image was 1206 × 1106, the preview 1130 × 1037, the rotated crop 643 × 701, the portrait 333 × 363, the turned 6 × 6 frame 667 × 658, and the rotated top layer 804 × 738. A 10 × 8 inch recipe produced 1204 × 838 at 121 PPI. A4 produced 1169 × 827 at 100 PPI. One crop plan differed by one pixel on the long decode edge. Both actual gates measured 888 × 595. This check covered dimensions, density, and usable image area. |
| Double exposures on the light table | Pixel dimensions matched Swift for a bare frame and five film edge arrangements. Calculated physical dimensions differed by less than 0.000001 mm. |
| Mac recipes and catalogs | The main and second variants exported as `IMG_042.jpg` and `IMG_042-2.jpg`, each with its own rating and exposure. A Mac recipe exported a 1440 × 960 photograph as a 1080 × 720 preview with the `_preview` suffix. An 8 × 10 inch layout at 120 PPI produced a 960 × 1200 JPEG with both resolution tags set to 120 PPI. |
| Decode curves and Mac masks | Swift and the web app serialized 5 × 129 curve samples identically. All 1,536 mask samples at 16 bits matched Mac Metal for linear and rotated radial gradients across two formats. |
| Scene masks and cropping | Chrome downloaded four ProPhoto TIFFs with different mask and crop combinations. A +2 EV gradient shifted the covered region by 18,185 code values on average and the uncovered region by 0. After a crop to 64 × 64, the mean difference in mask response at the same source coordinates was 0.54 code values. |
| Source crop, print crop, and film switch | Both crop stages produced 48 × 32 TIFF16 files from the 96 × 64 target. Disabling film simulation changed the pixels. Reenabling it reproduced the first render byte for byte. |
| Composite masks and watermarks | Brush strokes, radial subtraction, and Gaussian feathering differed from Mac Metal by at most 2 code values at 16 bits across two orientations. An opaque white watermark read RGB 255 in Chrome and the exported sRGB PNG. Removing a negative watermark restored the original native pixels. Move, scale, and rotate gestures could each be undone on both the negative and the print. The negative watermark outline moved immediately, and the pixels updated after development. |
| Contact sheet and nominal size | A landscape A4 sheet with a 2000 px short edge measured 2829 × 2000. The PNG recorded 9524 pixels per meter on both axes and pure white margins. A 12 MP recipe for an 8064 × 6048 source planned a 4032 × 3024 output. |
| Light table | A 36 × 24 mm photograph was moved, rotated 27°, and exported in a 2829 × 2000 PNG. Reloading preserved position, angle, album, rating, and color label. |

</details>

<details>
<summary>HDR files and displays</summary>

| Check | Recorded result |
| --- | --- |
| HDR metadata | Mac ImageIO inspected Linux JPEG and HEIF exports from negative and slide film. ISO and Apple metadata referenced the same gain map in each file. JPEG also included the Ultra HDR directory and gain parameters. |
| HDR preview | The original verifier read back 1440 × 960 previews for negative film, slide film, and the separate preview window. ISO and Adobe metadata agreed at two and four stops, with gamma 1. In Chrome 158 on the built-in display, macOS reported headroom rising from 1× to 16×. The canvas and preview switched to SDR on an external display and back to HDR on return. These were system headroom readings. The test did not measure physical luminance. |
| HDR prints | Mac ImageIO reported four stops and gamma 1 in both ISO and Adobe metadata for the four stop preview. The camera style export capped gain at three stops. Toggling the same external LUT in Chrome with HDR enabled produced identical compressed base image and gain map data in both JPEGs. Returning to SDR restored the pixels produced by the saved LUT. |

</details>

## Differences from the Mac app

**Rendering.** The Cloudflare container uses software Vulkan on Linux and LibRaw. The Mac app can use Metal and Apple's Core Image RAW decoder. RAW tone can differ even with film simulation off. Camera models, random grain, film edge fonts, and export encoders can introduce differences beyond those measured above. Color profile timestamps can also change file hashes.

**HDR.** Actual brightness depends on the browser, operating system, and display. A standalone WKWebView on the same Mac reported HDR capability and decoded the JPEG, but system headroom stayed at 1×. Safari was outside the scope of that test. The app checks display capability once per second during HDR previews because moving between screens can miss a change event.

Negative film exports use the session gain curve. Slide film exports use the ratio between two scans or the session curve after print adjustments. For HEIF files with an SDR base and a gain map, the app develops the base image and keeps the original in the library. PQ and HLG inputs in HEIF and AVIF support Rec.709, Display P3, and Rec.2020 primaries. A 3D lookup table sampled from the Mac decoder converts these inputs to linear ProPhoto RGB.

**Mac integrations.** The web app can edit saved subject and people masks. Creating new selections with Apple Vision, direct access to Apple Photos, and the command line and Model Context Protocol (MCP) interfaces over a local Unix socket remain Mac features. Sharing recipes and the light table open the system share sheet where supported. Other browsers download the generated files. The Photos recipe saves a file in the web app.

**Catalog updates.** Reopen a Capture One catalog to merge a new snapshot. Edits imported from SpektraLab stay in the browser snapshot. The original `.spkdb` and `.spksession` files remain on the local machine.

The [darkroom design board](designs/darkroom/project/) requires the design tool's runtime.

## Credits and licensing

SpektraWeb is based on [SpektraLab 2.4.3](https://github.com/JamesQiu2005/SpektraLab/tree/cb4a6ef8c8041dfd54b3993c35f37f46c991ca22). As of December 12, 2026, changes include the browser darkroom, library and export workflows, a Cloudflare Worker and container service, and Linux renderer patches. The upstream project manages the SpektraLab name and icon. Use your own name and icon when publishing a build for others. See the [upstream trademark notice](https://github.com/JamesQiu2005/SpektraLab/blob/cb4a6ef8c8041dfd54b3993c35f37f46c991ca22/README.md#trademark).

The SpektraLab engine derives from Andrea Volpato's [spektrafilm](https://github.com/andreavolpato/spektrafilm). The application and engine use [GPL-3.0-or-later](LICENSE.txt). Film and paper profiles and enlarger LUTs derived from spektrafilm use [CC BY-SA 4.0](license/SPEKTRAFILM_LICENSE.txt). See the [attribution notice](license/NOTICE.md), [third party licenses](license/), and [renderer source notes](native/README.md).
